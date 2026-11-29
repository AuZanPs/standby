import { DurableObject } from 'cloudflare:workers';
import * as Y from 'yjs';
import * as encoding from 'lib0/encoding';
import * as decoding from 'lib0/decoding';
import * as syncProtocol from 'y-protocols/sync';
import * as awarenessProtocol from 'y-protocols/awareness';
import { applyClock, initialShowState, isClockCommand, type ShowState } from '../shared/clock';
import { MAX_FRAME_BYTES, MSG_AWARENESS, MSG_SYNC, CLOSE, PROTOCOL_PREFIX, type ServerMessage } from '../shared/protocol';
import {
  canCall,
  canEditRundown,
  canWriteDoc,
  hasPresence,
  INVITE_ROLES,
  isRole,
  type InviteRole,
  type Role,
} from '../shared/roles';
import { listCues, plannedDuration, readMeta, runnableOrder, seedRundown, structuralProjection } from '../shared/rundown';
import { PLAN_SPECS, isPlan, type Plan } from '../shared/plans';
import type { Env } from './env';
import { b64url, fromB64url } from './token';

/**
 * One show = one Durable Object. It is the single writer for the show's
 * Yjs document and the only authority for its clock.
 *
 * Sockets use the WebSocket Hibernation API: between messages the object can
 * be evicted from memory while every socket stays open. Anything that must
 * survive that lives in SQLite (the document, the clock) or in each socket's
 * attachment (its role, name, and last presence), and the constructor
 * rebuilds the in-memory state from both.
 */

/** Fields kept on each socket across hibernation. Serialized; 2 KB max. */
type Attachment = {
  role: Role;
  name: string;
  /** Role-link version the socket was admitted with. */
  v: number;
  at: number;
  /** Awareness client ids this socket speaks for. */
  ids: number[];
  /** Its latest awareness update, base64url, so presence survives a wake. */
  aw: string | null;
};

const COMPACT_AFTER_UPDATES = 400;
const COMPACT_AFTER_BYTES = 768 * 1024;
/** SQLite rows are capped near 2 MB, so snapshots are stored in chunks. */
const SNAPSHOT_CHUNK = 1024 * 1024;
const ATTACHMENT_AW_MAX = 1400;
/** Token bucket per socket: sustained messages per second, and burst. */
const RATE_PER_S = 60;
const RATE_BURST = 300;

export type ShowInfo = {
  id: string;
  title: string;
  workspaceId: string;
  plan: Plan;
  createdAt: number;
  devices: number;
  versions: Record<InviteRole, number>;
};

export type ShowReport = {
  title: string;
  startedAt: number | null;
  endedAt: number | null;
  rows: {
    cueId: string;
    title: string;
    kind: string;
    plannedMs: number;
    actualMs: number | null;
    startedAt: number | null;
    driftMs: number | null;
  }[];
  totalPlannedMs: number;
  totalActualMs: number;
  driftMs: number;
};

export class ShowRoom extends DurableObject<Env> {
  private doc = new Y.Doc({ gc: true });
  private awareness = new awarenessProtocol.Awareness(this.doc);
  private clock: ShowState = initialShowState();
  private updatesSinceCompact = 0;
  private bytesSinceCompact = 0;
  private buckets = new WeakMap<WebSocket, { tokens: number; at: number }>();
  private sql: SqlStorage;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    // Awareness runs a 3 s interval to expire stale peers. An interval keeps
    // a Durable Object awake and billed, so it is stopped: the server
    // removes a peer's presence when its socket closes instead.
    clearInterval((this.awareness as unknown as { _checkInterval: ReturnType<typeof setInterval> })._checkInterval);
    this.awareness.setLocalState(null);

    // Answered by the runtime without waking this object.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));

    ctx.blockConcurrencyWhile(async () => {
      this.migrate();
      this.load();
      this.restorePresence();
    });

    this.doc.on('update', this.onDocUpdate);
    this.awareness.on('update', this.onAwarenessUpdate);
  }

  // ─── storage ───────────────────────────────────────────────────────

  private migrate() {
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS doc_snapshot (idx INTEGER PRIMARY KEY, data BLOB NOT NULL);
      CREATE TABLE IF NOT EXISTS doc_updates (id INTEGER PRIMARY KEY AUTOINCREMENT, data BLOB NOT NULL);
    `);
  }

  private get<T>(key: string): T | null {
    const row = this.sql.exec<{ value: string }>('SELECT value FROM kv WHERE key = ?', key).toArray()[0];
    return row ? (JSON.parse(row.value) as T) : null;
  }

  private put(key: string, value: unknown) {
    this.sql.exec('INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, JSON.stringify(value));
  }

  private load() {
    const chunks = this.sql.exec<{ data: ArrayBuffer }>('SELECT data FROM doc_snapshot ORDER BY idx').toArray();
    const updates = [];
    if (chunks.length > 0) updates.push(concat(chunks.map((c) => new Uint8Array(c.data))));
    for (const row of this.sql.exec<{ data: ArrayBuffer }>('SELECT data FROM doc_updates ORDER BY id')) {
      updates.push(new Uint8Array(row.data));
    }
    // Loaded with origin 'load' so the update handler does not write it back.
    if (updates.length > 0) Y.applyUpdate(this.doc, Y.mergeUpdates(updates), 'load');
    const count = this.sql.exec<{ n: number; b: number }>('SELECT COUNT(*) AS n, COALESCE(SUM(LENGTH(data)), 0) AS b FROM doc_updates').one();
    this.updatesSinceCompact = count.n;
    this.bytesSinceCompact = count.b;
    this.clock = this.get<ShowState>('clock') ?? initialShowState();
  }

  /**
   * Fold the update log into one snapshot. The document is the merge of
   * every update, so the snapshot replaces the log exactly; it is written in
   * one transaction so a crash leaves either the old or the new state.
   */
  compact() {
    const snapshot = Y.encodeStateAsUpdate(this.doc);
    this.ctx.storage.transactionSync(() => {
      this.sql.exec('DELETE FROM doc_snapshot');
      for (let i = 0; i * SNAPSHOT_CHUNK < snapshot.byteLength; i++) {
        this.sql.exec('INSERT INTO doc_snapshot (idx, data) VALUES (?, ?)', i, snapshot.slice(i * SNAPSHOT_CHUNK, (i + 1) * SNAPSHOT_CHUNK));
      }
      this.sql.exec('DELETE FROM doc_updates');
    });
    this.updatesSinceCompact = 0;
    this.bytesSinceCompact = 0;
    return snapshot.byteLength;
  }

  private onDocUpdate = (update: Uint8Array, origin: unknown) => {
    if (origin === 'load') return;
    this.sql.exec('INSERT INTO doc_updates (data) VALUES (?)', update);
    this.updatesSinceCompact++;
    this.bytesSinceCompact += update.byteLength;
    if (this.updatesSinceCompact >= COMPACT_AFTER_UPDATES || this.bytesSinceCompact >= COMPACT_AFTER_BYTES) this.compact();

    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, MSG_SYNC);
    syncProtocol.writeUpdate(encoder, update);
    this.broadcast(encoding.toUint8Array(encoder), origin instanceof WebSocket ? origin : null);
  };

  // ─── RPC from the Worker and the Workspace ─────────────────────────

  async init(input: { id: string; workspaceId: string; title: string; plan: Plan }) {
    if (this.get('id')) return this.info();
    this.ctx.storage.transactionSync(() => {
      this.put('id', input.id);
      this.put('workspaceId', input.workspaceId);
      this.put('createdAt', Date.now());
      this.put('plan', input.plan);
      this.put('versions', Object.fromEntries(INVITE_ROLES.map((r) => [r, 1])));
    });
    seedRundown(this.doc, input.title);
    this.compact();
    return this.info();
  }

  async info(): Promise<ShowInfo | null> {
    const id = this.get<string>('id');
    if (!id) return null;
    return {
      id,
      title: readMeta(this.doc).title,
      workspaceId: this.get<string>('workspaceId') ?? '',
      plan: this.plan(),
      createdAt: this.get<number>('createdAt') ?? 0,
      devices: this.ctx.getWebSockets().length,
      versions: this.versions(),
    };
  }

  /** The version new links of `role` are minted at. */
  async roleVersion(role: InviteRole) {
    return this.versions()[role];
  }

  /** Kill every existing link of `role` and disconnect its devices. */
  async revoke(role: InviteRole) {
    const versions = this.versions();
    versions[role] += 1;
    this.put('versions', versions);
    for (const ws of this.ctx.getWebSockets(role)) {
      this.send(ws, { t: 'error', code: 'revoked', message: 'This link was revoked by the show owner.' });
      ws.close(CLOSE.revoked, 'revoked');
      this.dropPresence(ws);
    }
    return versions[role];
  }

  /** Called by the Workspace when its plan changes. */
  async setPlan(plan: Plan) {
    if (isPlan(plan)) this.put('plan', plan);
  }

  async report(): Promise<ShowReport> {
    const cues = listCues(this.doc).filter((c) => c.kind !== 'header');
    const planned = plannedDuration(this.doc);
    const actual = new Map<string, { ms: number; startedAt: number }>();
    for (const run of this.clock.history) {
      if (run.endedAt === null) continue;
      const prev = actual.get(run.cueId);
      // A cue that went live twice (a "back") counts its total time on air.
      actual.set(run.cueId, { ms: (prev?.ms ?? 0) + run.endedAt - run.startedAt, startedAt: prev?.startedAt ?? run.startedAt });
    }
    const rows = cues.map((cue) => {
      const a = actual.get(cue.id);
      return {
        cueId: cue.id,
        title: cue.title,
        kind: cue.kind,
        plannedMs: planned(cue.id),
        actualMs: a?.ms ?? null,
        startedAt: a?.startedAt ?? null,
        driftMs: a ? a.ms - planned(cue.id) : null,
      };
    });
    const ran = rows.filter((r) => r.actualMs !== null);
    const totalPlannedMs = rows.reduce((s, r) => s + r.plannedMs, 0);
    const totalActualMs = ran.reduce((s, r) => s + (r.actualMs ?? 0), 0);
    return {
      title: readMeta(this.doc).title,
      startedAt: this.clock.showStartedAt,
      endedAt: this.clock.status === 'ended' ? (this.clock.history.at(-1)?.endedAt ?? null) : null,
      rows,
      totalPlannedMs,
      totalActualMs,
      driftMs: ran.reduce((s, r) => s + (r.driftMs ?? 0), 0),
    };
  }

  /** For tests and the load test: the document's full state. */
  async encodedState() {
    return Y.encodeStateAsUpdate(this.doc);
  }

  async clockState() {
    return this.clock;
  }

  private versions(): Record<InviteRole, number> {
    return this.get<Record<InviteRole, number>>('versions') ?? { producer: 1, caller: 1, crew: 1, viewer: 1 };
  }

  private plan(): Plan {
    const plan = this.get<string>('plan');
    return isPlan(plan) ? plan : 'free';
  }

  // ─── connections ───────────────────────────────────────────────────

  /**
   * The Worker has already verified the token's signature and forwards the
   * claims in headers it sets itself (this object is not reachable from the
   * internet). Here: link version, plan limits, then accept.
   */
  override async fetch(request: Request): Promise<Response> {
    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') return new Response('Expected WebSocket', { status: 426 });
    if (!this.get('id')) return new Response('Show not found', { status: 404 });

    const role = request.headers.get('X-Standby-Role');
    const version = Number(request.headers.get('X-Standby-Version'));
    const name = (request.headers.get('X-Standby-Name') ?? '').slice(0, 40);
    if (!isRole(role)) return new Response('Forbidden', { status: 403 });

    const pair = new WebSocketPair();
    const [client, server] = [pair[0], pair[1]];
    const headers = { 'Sec-WebSocket-Protocol': PROTOCOL_PREFIX };

    // Revoked links and full shows are told why over the socket, then
    // closed with a code the client treats as final.
    const refuse = (code: number, message: ServerMessage) => {
      server.accept();
      server.send(JSON.stringify(message));
      server.close(code, message.t === 'error' ? message.code : 'refused');
      return new Response(null, { status: 101, webSocket: client, headers });
    };

    if (role !== 'owner' && version !== this.versions()[role]) {
      return refuse(CLOSE.revoked, { t: 'error', code: 'revoked', message: 'This link was revoked by the show owner.' });
    }
    const limits = PLAN_SPECS[this.plan()];
    const sockets = this.ctx.getWebSockets();
    // The owner can always get in, so a full show can still be managed.
    if (role !== 'owner') {
      if (sockets.length >= limits.devices) {
        return refuse(CLOSE.full, { t: 'error', code: 'full', message: `This show is at its limit of ${limits.devices} devices.` });
      }
      if (canEditRundown(role) && sockets.filter((ws) => canEditRundown(this.attachment(ws).role)).length >= limits.editors) {
        return refuse(CLOSE.full, { t: 'error', code: 'full', message: `This show is at its limit of ${limits.editors} editors.` });
      }
    }

    const attachment: Attachment = { role, name, v: version, at: Date.now(), ids: [], aw: null };
    this.ctx.acceptWebSocket(server, [role]);
    server.serializeAttachment(attachment);

    this.send(server, {
      t: 'hello',
      role,
      name,
      showId: this.get<string>('id') ?? '',
      plan: this.plan(),
      limits: { devices: limits.devices, editors: limits.editors },
      clock: this.clock,
      serverTime: Date.now(),
    });
    // Server's state vector, so the client sends anything it made offline.
    const step1 = encoding.createEncoder();
    encoding.writeVarUint(step1, MSG_SYNC);
    syncProtocol.writeSyncStep1(step1, this.doc);
    server.send(encoding.toUint8Array(step1));
    // Everyone already here.
    const present = [...this.awareness.getStates().keys()];
    if (present.length > 0) {
      const aw = encoding.createEncoder();
      encoding.writeVarUint(aw, MSG_AWARENESS);
      encoding.writeVarUint8Array(aw, awarenessProtocol.encodeAwarenessUpdate(this.awareness, present));
      server.send(encoding.toUint8Array(aw));
    }
    return new Response(null, { status: 101, webSocket: client, headers });
  }

  override async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer) {
    if (!this.allow(ws)) {
      this.send(ws, { t: 'rejected', reason: 'rate_limited' });
      // A dropped Yjs update would leave that device silently diverged, so
      // instead the socket is closed: the client reconnects with backoff and
      // sync step 1/2 carries everything it still has over again.
      if (typeof message !== 'string') ws.close(CLOSE.policy, 'rate limited');
      return;
    }
    const size = typeof message === 'string' ? message.length : message.byteLength;
    if (size > MAX_FRAME_BYTES) {
      this.send(ws, { t: 'rejected', reason: 'too_large' });
      ws.close(CLOSE.policy, 'frame too large');
      return;
    }
    const att = this.attachment(ws);
    if (typeof message === 'string') return this.onText(ws, att, message);
    try {
      this.onBinary(ws, att, new Uint8Array(message));
    } catch {
      this.send(ws, { t: 'error', code: 'bad_message', message: 'Could not read that message.' });
    }
  }

  override async webSocketClose(ws: WebSocket, code: number) {
    this.dropPresence(ws);
    try {
      ws.close(code === 1005 || code === 1006 ? 1000 : code, 'closed');
    } catch {
      // already closed
    }
    if (this.ctx.getWebSockets().length === 0 && this.updatesSinceCompact > 0) this.compact();
  }

  override async webSocketError(ws: WebSocket) {
    this.dropPresence(ws);
  }

  private onText(ws: WebSocket, att: Attachment, raw: string) {
    let msg: unknown;
    try {
      msg = JSON.parse(raw);
    } catch {
      return this.send(ws, { t: 'error', code: 'bad_message', message: 'Not JSON.' });
    }
    const m = msg as { t?: string; c?: unknown; ref?: unknown; cmd?: unknown };
    if (m.t === 'ping' && typeof m.c === 'number') return this.send(ws, { t: 'pong', c: m.c, s: Date.now() });
    if (m.t === 'clock' && typeof m.ref === 'string') {
      const ref = m.ref.slice(0, 16);
      if (!canCall(att.role)) return this.send(ws, { t: 'clock_result', ref, ok: false, error: 'forbidden' });
      if (!isClockCommand(m.cmd)) return this.send(ws, { t: 'error', code: 'bad_message', message: 'Unknown clock command.' });
      // Single-threaded per object: this read-check-write cannot interleave
      // with another socket's GO, so a double GO advances the show once.
      const result = applyClock(this.clock, m.cmd, runnableOrder(this.doc), Date.now(), att.name || att.role);
      if (!result.ok) {
        this.send(ws, { t: 'clock_result', ref, ok: false, error: result.error });
        // The sender is behind; give it the current state.
        if (result.error === 'stale') this.send(ws, { t: 'clock', state: this.clock, serverTime: Date.now() });
        return;
      }
      this.clock = result.state;
      this.put('clock', this.clock);
      this.send(ws, { t: 'clock_result', ref, ok: true });
      const payload = JSON.stringify({ t: 'clock', state: this.clock, serverTime: Date.now() } satisfies ServerMessage);
      for (const peer of this.ctx.getWebSockets()) safeSend(peer, payload);
      return;
    }
    this.send(ws, { t: 'error', code: 'bad_message', message: 'Unknown message.' });
  }

  private onBinary(ws: WebSocket, att: Attachment, data: Uint8Array) {
    const decoder = decoding.createDecoder(data);
    const type = decoding.readVarUint(decoder);

    if (type === MSG_SYNC) {
      const subtype = decoding.readVarUint(decoder);
      if (subtype === syncProtocol.messageYjsSyncStep1) {
        const encoder = encoding.createEncoder();
        encoding.writeVarUint(encoder, MSG_SYNC);
        syncProtocol.writeSyncStep2(encoder, this.doc, decoding.readVarUint8Array(decoder));
        ws.send(encoding.toUint8Array(encoder));
        return;
      }
      if (subtype !== syncProtocol.messageYjsSyncStep2 && subtype !== syncProtocol.messageYjsUpdate) return;
      const update = decoding.readVarUint8Array(decoder);
      if (!canWriteDoc(att.role)) {
        // A read-only device answering our step 1 has nothing we need; only
        // a real edit attempt is worth telling it about.
        if (subtype === syncProtocol.messageYjsUpdate) this.send(ws, { t: 'rejected', reason: 'read_only' });
        return;
      }
      if (!canEditRundown(att.role) && !this.withinCallerScope(update)) {
        this.send(ws, { t: 'rejected', reason: 'scope' });
        return;
      }
      Y.applyUpdate(this.doc, update, ws);
      return;
    }

    if (type === MSG_AWARENESS) {
      if (!hasPresence(att.role)) return;
      const update = decoding.readVarUint8Array(decoder);
      awarenessProtocol.applyAwarenessUpdate(this.awareness, update, ws);
      // Re-read: the update handler above just recorded this socket's ids.
      const current = this.attachment(ws);
      // Keep it on the socket so presence survives hibernation.
      current.aw = update.byteLength <= ATTACHMENT_AW_MAX ? b64url(update) : null;
      ws.serializeAttachment(current);
    }
  }

  /**
   * A show caller may write cue notes and nothing else. The update is tried
   * on a scratch copy; if anything outside notes changed, it is refused
   * before it touches the real document or anyone else's screen.
   */
  private withinCallerScope(update: Uint8Array) {
    const scratch = new Y.Doc();
    Y.applyUpdate(scratch, Y.encodeStateAsUpdate(this.doc));
    const before = structuralProjection(scratch);
    Y.applyUpdate(scratch, update);
    const ok = structuralProjection(scratch) === before;
    scratch.destroy();
    return ok;
  }

  // ─── presence ──────────────────────────────────────────────────────

  private onAwarenessUpdate = (
    { added, updated, removed }: { added: number[]; updated: number[]; removed: number[] },
    origin: unknown,
  ) => {
    const changed = [...added, ...updated, ...removed];
    if (origin instanceof WebSocket) {
      const att = this.attachment(origin);
      const ids = new Set(att.ids);
      for (const id of added) ids.add(id);
      for (const id of removed) ids.delete(id);
      att.ids = [...ids];
      origin.serializeAttachment(att);
    }
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, MSG_AWARENESS);
    encoding.writeVarUint8Array(encoder, awarenessProtocol.encodeAwarenessUpdate(this.awareness, changed));
    this.broadcast(encoding.toUint8Array(encoder), origin instanceof WebSocket ? origin : null);
  };

  /** After a wake, rebuild presence from what each socket last said. */
  private restorePresence() {
    for (const ws of this.ctx.getWebSockets()) {
      const att = this.attachment(ws);
      if (!att.aw) continue;
      try {
        awarenessProtocol.applyAwarenessUpdate(this.awareness, fromB64url(att.aw), 'restore');
      } catch {
        // a stale or truncated entry is just dropped
      }
    }
  }

  private dropPresence(ws: WebSocket) {
    const att = this.attachment(ws);
    if (att.ids.length === 0) return;
    awarenessProtocol.removeAwarenessStates(this.awareness, att.ids, 'close');
    att.ids = [];
    att.aw = null;
    try {
      ws.serializeAttachment(att);
    } catch {
      // socket already gone
    }
  }

  // ─── helpers ───────────────────────────────────────────────────────

  private attachment(ws: WebSocket): Attachment {
    return (ws.deserializeAttachment() as Attachment | null) ?? { role: 'viewer', name: '', v: 0, at: 0, ids: [], aw: null };
  }

  private allow(ws: WebSocket) {
    const now = Date.now();
    const bucket = this.buckets.get(ws) ?? { tokens: RATE_BURST, at: now };
    bucket.tokens = Math.min(RATE_BURST, bucket.tokens + ((now - bucket.at) / 1000) * RATE_PER_S);
    bucket.at = now;
    const ok = bucket.tokens >= 1;
    if (ok) bucket.tokens -= 1;
    this.buckets.set(ws, bucket);
    return ok;
  }

  private send(ws: WebSocket, msg: ServerMessage) {
    safeSend(ws, JSON.stringify(msg));
  }

  private broadcast(data: Uint8Array, except: WebSocket | null) {
    for (const ws of this.ctx.getWebSockets()) if (ws !== except) safeSend(ws, data);
  }
}

function safeSend(ws: WebSocket, data: string | Uint8Array) {
  try {
    ws.send(data);
  } catch {
    // The peer went away between getWebSockets() and send(); its close handler cleans up.
  }
}

function concat(parts: Uint8Array[]) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.byteLength, 0));
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.byteLength;
  }
  return out;
}
