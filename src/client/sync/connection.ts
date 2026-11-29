import * as Y from 'yjs';
import * as encoding from 'lib0/encoding';
import * as decoding from 'lib0/decoding';
import * as syncProtocol from 'y-protocols/sync';
import * as awarenessProtocol from 'y-protocols/awareness';
import { IndexeddbPersistence } from 'y-indexeddb';
import {
  CLOSE,
  MSG_AWARENESS,
  MSG_SYNC,
  PROTOCOL_PREFIX,
  TERMINAL_CLOSE,
  tokenProtocol,
  type ClientMessage,
  type Limits,
  type ServerMessage,
} from '../../shared/protocol';
import { initialShowState, type ClockCommand, type ClockError, type ShowState } from '../../shared/clock';
import { canWriteDoc, type Role } from '../../shared/roles';
import { estimateOffset, type TimeSample } from '../../shared/timesync';
import type { Plan } from '../../shared/plans';

export type ConnectionStatus =
  | 'connecting' // first attempt
  | 'live' // connected and synced
  | 'syncing' // socket open, waiting for the server's state
  | 'offline' // browser reports no network; edits stay on this device
  | 'reconnecting' // lost the server, retrying with backoff
  | 'revoked' // link was revoked; stop
  | 'full' // show is at its device limit; stop
  | 'denied'; // bad or expired link; stop

export type ConnectionSnapshot = {
  status: ConnectionStatus;
  role: Role | null;
  name: string;
  plan: Plan;
  limits: Limits | null;
  clock: ShowState;
  /** Local edits made while not connected; they sync on reconnect. */
  pendingEdits: number;
  /** Server clock offset and its round trip, once measured. */
  offset: number;
  rtt: number | null;
  /** True once the local IndexedDB copy has loaded. */
  localReady: boolean;
  attempt: number;
  lastRejected: string | null;
};

export type ClockOutcome = { ok: true } | { ok: false; error: ClockError | 'forbidden' | 'offline' | 'timeout' };

type Listener = (snapshot: ConnectionSnapshot) => void;

const LIVENESS_MS = 10_000; // literal "ping" answered by the DO without waking it
const LIVENESS_TIMEOUT_MS = 8_000;
const TIMESYNC_MS = 60_000;
const BACKOFF_BASE_MS = 500;
const BACKOFF_MAX_MS = 20_000;
const CLOCK_TIMEOUT_MS = 5_000;

export type ConnectionOptions = {
  showId: string;
  token: string;
  /** Override for tests and the load test. Defaults to the page's origin. */
  url?: string;
  /** Persist to IndexedDB. Off in Node. */
  persist?: boolean;
  WebSocketImpl?: typeof WebSocket;
};

/**
 * One device's link to a show. Owns the Y.Doc, its awareness, the local
 * IndexedDB copy, the socket, the server clock, and reconnects on its own.
 */
export class ShowConnection {
  readonly doc = new Y.Doc();
  readonly awareness = new awarenessProtocol.Awareness(this.doc);
  private ws: WebSocket | null = null;
  private persistence: IndexeddbPersistence | null = null;
  private listeners = new Set<Listener>();
  private samples: TimeSample[] = [];
  private pendingClock = new Map<string, (outcome: ClockOutcome) => void>();
  private timers: ReturnType<typeof setTimeout>[] = [];
  private livenessTimer: ReturnType<typeof setInterval> | null = null;
  private livenessDeadline: ReturnType<typeof setTimeout> | null = null;
  private timesyncTimer: ReturnType<typeof setInterval> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private stopped = false;
  private synced = false;
  private snapshot: ConnectionSnapshot = {
    status: 'connecting',
    role: null,
    name: '',
    plan: 'free',
    limits: null,
    clock: initialShowState(),
    pendingEdits: 0,
    offset: 0,
    rtt: null,
    localReady: false,
    attempt: 0,
    lastRejected: null,
  };

  constructor(private readonly options: ConnectionOptions) {
    if (options.persist !== false && typeof indexedDB !== 'undefined') {
      this.persistence = new IndexeddbPersistence(`standby:${options.showId}`, this.doc);
      this.persistence.whenSynced.then(() => this.patch({ localReady: true }));
    } else {
      this.snapshot.localReady = true;
    }
    this.doc.on('update', this.onDocUpdate);
    this.awareness.on('update', this.onAwarenessUpdate);
    if (typeof window !== 'undefined') {
      window.addEventListener('online', this.onOnline);
      window.addEventListener('offline', this.onOffline);
      document.addEventListener('visibilitychange', this.onVisible);
      window.addEventListener('pagehide', this.onPageHide);
    }
    this.connect();
  }

  // ─── public ────────────────────────────────────────────────────────

  get state() {
    return this.snapshot;
  }

  subscribe(listener: Listener) {
    this.listeners.add(listener);
    listener(this.snapshot);
    return () => this.listeners.delete(listener);
  }

  /** Server time now, corrected for this device's clock offset. */
  serverNow = () => Date.now() + this.snapshot.offset;

  /**
   * Send a clock command. It carries the sequence number this device last
   * saw, so if someone else moved the clock first the server answers
   * `stale` and nothing happens twice.
   */
  command(cmd: Omit<ClockCommand, 'expectSeq'> & { cueId?: string }): Promise<ClockOutcome> {
    if (this.ws?.readyState !== WebSocket.OPEN || !this.synced) return Promise.resolve({ ok: false, error: 'offline' });
    const ref = Math.random().toString(36).slice(2, 10);
    const full = { ...cmd, expectSeq: this.snapshot.clock.seq } as ClockCommand;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pendingClock.delete(ref);
        resolve({ ok: false, error: 'timeout' });
      }, CLOCK_TIMEOUT_MS);
      this.pendingClock.set(ref, (outcome) => {
        clearTimeout(timer);
        resolve(outcome);
      });
      this.sendJson({ t: 'clock', ref, cmd: full });
    });
  }

  destroy() {
    this.stopped = true;
    this.clearTimers();
    awarenessProtocol.removeAwarenessStates(this.awareness, [this.doc.clientID], 'local');
    this.ws?.close(1000, 'bye');
    this.ws = null;
    this.doc.off('update', this.onDocUpdate);
    this.awareness.off('update', this.onAwarenessUpdate);
    if (typeof window !== 'undefined') {
      window.removeEventListener('online', this.onOnline);
      window.removeEventListener('offline', this.onOffline);
      document.removeEventListener('visibilitychange', this.onVisible);
      window.removeEventListener('pagehide', this.onPageHide);
    }
    this.persistence?.destroy();
    this.awareness.destroy();
    this.listeners.clear();
  }

  // ─── socket lifecycle ──────────────────────────────────────────────

  private url() {
    if (this.options.url) return this.options.url;
    const { protocol, host } = window.location;
    return `${protocol === 'https:' ? 'wss' : 'ws'}://${host}/api/shows/${encodeURIComponent(this.options.showId)}/ws`;
  }

  private connect() {
    if (this.stopped) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      this.patch({ status: 'offline' });
      return;
    }
    const Impl = this.options.WebSocketImpl ?? WebSocket;
    const ws = new Impl(this.url(), [PROTOCOL_PREFIX, tokenProtocol(this.options.token)]);
    ws.binaryType = 'arraybuffer';
    this.ws = ws;
    this.synced = false;
    this.patch({ status: this.snapshot.attempt === 0 ? 'connecting' : 'reconnecting' });

    ws.onopen = () => {
      this.patch({ status: 'syncing' });
      // Send our state vector; the server answers with what we lack and asks for what it lacks.
      const encoder = encoding.createEncoder();
      encoding.writeVarUint(encoder, MSG_SYNC);
      syncProtocol.writeSyncStep1(encoder, this.doc);
      this.sendBinary(encoding.toUint8Array(encoder));
      if (this.awareness.getLocalState() !== null) this.broadcastAwareness([this.doc.clientID]);
      this.startTimesync();
      this.startLiveness();
    };
    ws.onmessage = (event) => {
      if (typeof event.data === 'string') this.onText(event.data);
      else this.onBinary(new Uint8Array(event.data as ArrayBuffer));
    };
    ws.onclose = (event) => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.synced = false;
      this.stopSocketTimers();
      this.failPendingClock('offline');
      // Everyone else's presence is stale now; keep only ours.
      const others = [...this.awareness.getStates().keys()].filter((id) => id !== this.doc.clientID);
      awarenessProtocol.removeAwarenessStates(this.awareness, others, this);
      if (event.code === CLOSE.revoked) return this.patch({ status: 'revoked' });
      if (event.code === CLOSE.full) return this.patch({ status: 'full' });
      if (TERMINAL_CLOSE.includes(event.code)) return this.patch({ status: 'denied' });
      this.scheduleReconnect();
    };
    ws.onerror = () => {
      // onclose follows and decides what to do.
    };
  }

  private scheduleReconnect() {
    if (this.stopped) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      this.patch({ status: 'offline' });
      return;
    }
    const attempt = this.snapshot.attempt + 1;
    // Full jitter: a venue full of devices that lost wifi together must not
    // come back in lockstep and stampede the server.
    const ceiling = Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * 2 ** Math.min(attempt, 10));
    const delay = Math.round(Math.random() * ceiling);
    this.patch({ status: 'reconnecting', attempt });
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = setTimeout(() => this.connect(), delay);
  }

  /** Reconnect now (network came back, tab became visible). */
  reconnectNow = () => {
    if (this.stopped || this.ws) return;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.connect();
  };

  private onOnline = () => this.reconnectNow();
  private onOffline = () => {
    this.ws?.close(4000, 'offline');
    this.patch({ status: 'offline' });
  };
  private onVisible = () => {
    if (document.visibilityState === 'visible') this.reconnectNow();
  };
  private onPageHide = () => {
    awarenessProtocol.removeAwarenessStates(this.awareness, [this.doc.clientID], 'local');
  };

  // ─── incoming ──────────────────────────────────────────────────────

  private onBinary(data: Uint8Array) {
    if (data.byteLength === 4 && new TextDecoder().decode(data) === 'pong') return this.onLiveness();
    const decoder = decoding.createDecoder(data);
    const type = decoding.readVarUint(decoder);
    if (type === MSG_SYNC) {
      const encoder = encoding.createEncoder();
      encoding.writeVarUint(encoder, MSG_SYNC);
      const kind = syncProtocol.readSyncMessage(decoder, encoder, this.doc, this);
      if (encoding.length(encoder) > 1) this.sendBinary(encoding.toUint8Array(encoder));
      if (kind === syncProtocol.messageYjsSyncStep2 && !this.synced) {
        this.synced = true;
        this.patch({ status: 'live', attempt: 0, pendingEdits: 0 });
      }
    } else if (type === MSG_AWARENESS) {
      awarenessProtocol.applyAwarenessUpdate(this.awareness, decoding.readVarUint8Array(decoder), this);
    }
  }

  private onText(raw: string) {
    if (raw === 'pong') return this.onLiveness();
    let msg: ServerMessage;
    try {
      msg = JSON.parse(raw) as ServerMessage;
    } catch {
      return;
    }
    switch (msg.t) {
      case 'hello':
        this.patch({ role: msg.role, name: msg.name, plan: msg.plan, limits: msg.limits, clock: msg.clock });
        this.addSample({ clientSent: Date.now(), serverTime: msg.serverTime, clientReceived: Date.now() });
        return;
      case 'clock':
        // Never step backwards: a late broadcast of an older state is ignored.
        if (msg.state.seq >= this.snapshot.clock.seq) this.patch({ clock: msg.state });
        return;
      case 'clock_result': {
        const resolve = this.pendingClock.get(msg.ref);
        this.pendingClock.delete(msg.ref);
        resolve?.(msg.ok ? { ok: true } : { ok: false, error: msg.error });
        return;
      }
      case 'pong':
        this.addSample({ clientSent: msg.c, serverTime: msg.s, clientReceived: Date.now() });
        return;
      case 'rejected':
        this.patch({ lastRejected: msg.reason });
        return;
      case 'error':
        return;
    }
  }

  // ─── outgoing ──────────────────────────────────────────────────────

  private onDocUpdate = (update: Uint8Array, origin: unknown) => {
    if (origin === this) return; // came from the server
    if (this.snapshot.role && !canWriteDoc(this.snapshot.role)) return;
    if (this.ws?.readyState === WebSocket.OPEN && this.synced) {
      const encoder = encoding.createEncoder();
      encoding.writeVarUint(encoder, MSG_SYNC);
      syncProtocol.writeUpdate(encoder, update);
      this.sendBinary(encoding.toUint8Array(encoder));
    } else {
      // Stays in IndexedDB; sync step 1/2 on reconnect carries it up.
      this.patch({ pendingEdits: this.snapshot.pendingEdits + 1 });
    }
  };

  private onAwarenessUpdate = (
    { added, updated, removed }: { added: number[]; updated: number[]; removed: number[] },
    origin: unknown,
  ) => {
    if (origin === this) return;
    this.broadcastAwareness([...added, ...updated, ...removed]);
  };

  private broadcastAwareness(clients: number[]) {
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, MSG_AWARENESS);
    encoding.writeVarUint8Array(encoder, awarenessProtocol.encodeAwarenessUpdate(this.awareness, clients));
    this.sendBinary(encoding.toUint8Array(encoder));
  }

  private sendBinary(data: Uint8Array) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(data as Uint8Array<ArrayBuffer>);
  }

  private sendJson(msg: ClientMessage) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(msg));
  }

  // ─── time sync and liveness ────────────────────────────────────────

  private startTimesync() {
    // A burst on connect gives a good estimate quickly, then a slow drip.
    for (let i = 0; i < 6; i++) {
      this.timers.push(setTimeout(() => this.sendJson({ t: 'ping', c: Date.now() }), i * 180));
    }
    this.timesyncTimer = setInterval(() => this.sendJson({ t: 'ping', c: Date.now() }), TIMESYNC_MS);
  }

  private addSample(sample: TimeSample) {
    this.samples = [...this.samples, sample].slice(-24);
    const estimate = estimateOffset(this.samples);
    if (estimate) this.patch({ offset: estimate.offset, rtt: estimate.rtt });
  }

  private startLiveness() {
    this.livenessTimer = setInterval(() => {
      if (this.ws?.readyState !== WebSocket.OPEN) return;
      this.ws.send('ping');
      if (this.livenessDeadline) clearTimeout(this.livenessDeadline);
      // A socket that stops answering is dead even if the browser hasn't noticed.
      this.livenessDeadline = setTimeout(() => this.ws?.close(4000, 'liveness'), LIVENESS_TIMEOUT_MS);
    }, LIVENESS_MS);
  }

  private onLiveness() {
    if (this.livenessDeadline) clearTimeout(this.livenessDeadline);
    this.livenessDeadline = null;
  }

  private stopSocketTimers() {
    for (const t of this.timers) clearTimeout(t);
    this.timers = [];
    if (this.livenessTimer) clearInterval(this.livenessTimer);
    if (this.livenessDeadline) clearTimeout(this.livenessDeadline);
    if (this.timesyncTimer) clearInterval(this.timesyncTimer);
    this.livenessTimer = this.livenessDeadline = this.timesyncTimer = null;
  }

  private clearTimers() {
    this.stopSocketTimers();
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.failPendingClock('offline');
  }

  private failPendingClock(error: 'offline') {
    for (const resolve of this.pendingClock.values()) resolve({ ok: false, error });
    this.pendingClock.clear();
  }

  private patch(next: Partial<ConnectionSnapshot>) {
    this.snapshot = { ...this.snapshot, ...next };
    for (const listener of this.listeners) listener(this.snapshot);
  }
}
