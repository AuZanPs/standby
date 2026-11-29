import { SELF } from 'cloudflare:test';
import * as Y from 'yjs';
import * as encoding from 'lib0/encoding';
import * as decoding from 'lib0/decoding';
import * as syncProtocol from 'y-protocols/sync';
import * as awarenessProtocol from 'y-protocols/awareness';
import { MSG_AWARENESS, MSG_SYNC, type ServerMessage } from '../src/shared/protocol';
import type { ClockCommand } from '../src/shared/clock';

const BASE = 'https://standby.test';

export async function api<T = unknown>(path: string, init: { method?: string; token?: string; body?: unknown } = {}) {
  const res = await SELF.fetch(`${BASE}${path}`, {
    method: init.method ?? (init.body ? 'POST' : 'GET'),
    headers: {
      ...(init.token ? { Authorization: `Bearer ${init.token}` } : {}),
      ...(init.body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: init.body ? JSON.stringify(init.body) : undefined,
  });
  return { status: res.status, json: (await res.json()) as T };
}

export async function newShow(title = 'Test show') {
  const ws = await api<{ workspaceId: string; token: string }>('/api/workspaces', { method: 'POST' });
  const show = await api<{ showId: string; ownerToken: string }>('/api/shows', { token: ws.json.token, body: { title } });
  return { workspaceId: ws.json.workspaceId, workspaceToken: ws.json.token, ...show.json };
}

export async function invite(showId: string, ownerToken: string, role: string) {
  const res = await api<{ token: string }>(`/api/shows/${showId}/invites`, { token: ownerToken, body: { role } });
  return res.json.token;
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * A device, speaking the same protocol as the browser client, driven from
 * inside the Workers runtime against the real Worker and Durable Object.
 */
export class Peer {
  doc = new Y.Doc();
  awareness = new awarenessProtocol.Awareness(this.doc);
  messages: ServerMessage[] = [];
  closed: { code: number } | null = null;
  synced = false;
  ws: WebSocket | null = null;

  constructor(
    readonly showId: string,
    readonly token: string,
    readonly name = 'Peer',
  ) {
    clearInterval((this.awareness as unknown as { _checkInterval: ReturnType<typeof setInterval> })._checkInterval);
    this.doc.on('update', (update: Uint8Array, origin: unknown) => {
      if (origin === this || !this.ws || this.closed) return;
      const e = encoding.createEncoder();
      encoding.writeVarUint(e, MSG_SYNC);
      syncProtocol.writeUpdate(e, update);
      this.ws.send(encoding.toUint8Array(e));
    });
  }

  async connect() {
    this.closed = null;
    this.synced = false;
    const res = await SELF.fetch(`${BASE}/api/shows/${this.showId}/ws?name=${encodeURIComponent(this.name)}`, {
      headers: { Upgrade: 'websocket', 'Sec-WebSocket-Protocol': `standby.v1, standby.v1.${this.token}` },
    });
    if (!res.webSocket) throw new Error(`upgrade failed: ${res.status}`);
    const ws = res.webSocket;
    this.ws = ws;
    ws.accept();
    // The runtime's client socket delivers Blobs; keep frames in order.
    let chain = Promise.resolve();
    ws.addEventListener('message', (event) => {
      const data = event.data as string | ArrayBuffer | Blob;
      chain = chain.then(async () => this.onMessage(data instanceof Blob ? await data.arrayBuffer() : data));
    });
    ws.addEventListener('close', (event) => {
      this.closed = { code: event.code };
    });
    const e = encoding.createEncoder();
    encoding.writeVarUint(e, MSG_SYNC);
    syncProtocol.writeSyncStep1(e, this.doc);
    ws.send(encoding.toUint8Array(e));
    return this;
  }

  private onMessage(data: string | ArrayBuffer) {
    if (typeof data === 'string') {
      if (data === 'pong') return;
      this.messages.push(JSON.parse(data) as ServerMessage);
      return;
    }
    const decoder = decoding.createDecoder(new Uint8Array(data));
    const type = decoding.readVarUint(decoder);
    if (type === MSG_SYNC) {
      const e = encoding.createEncoder();
      encoding.writeVarUint(e, MSG_SYNC);
      const kind = syncProtocol.readSyncMessage(decoder, e, this.doc, this);
      if (encoding.length(e) > 1) this.ws?.send(encoding.toUint8Array(e));
      if (kind === syncProtocol.messageYjsSyncStep2) this.synced = true;
    } else if (type === MSG_AWARENESS) {
      awarenessProtocol.applyAwarenessUpdate(this.awareness, decoding.readVarUint8Array(decoder), this);
    }
  }

  setPresence(state: Record<string, unknown>) {
    this.awareness.setLocalState(state);
    const e = encoding.createEncoder();
    encoding.writeVarUint(e, MSG_AWARENESS);
    encoding.writeVarUint8Array(e, awarenessProtocol.encodeAwarenessUpdate(this.awareness, [this.doc.clientID]));
    this.ws?.send(encoding.toUint8Array(e));
  }

  /** Drop the socket without a goodbye, as when wifi dies. */
  drop() {
    const ws = this.ws;
    this.ws = null;
    ws?.close(1000, 'gone');
  }

  clock(cmd: ClockCommand, ref = Math.random().toString(36).slice(2, 8)) {
    this.ws?.send(JSON.stringify({ t: 'clock', ref, cmd }));
    return ref;
  }

  send(raw: string | Uint8Array) {
    this.ws?.send(raw);
  }

  lastClock() {
    const msgs = this.messages.filter((m) => m.t === 'clock' || m.t === 'hello');
    const last = msgs.at(-1);
    return last?.t === 'clock' ? last.state : last?.t === 'hello' ? last.clock : null;
  }

  async until<T>(check: () => T | undefined | null | false, label = 'condition', timeoutMs = 3000): Promise<T> {
    const started = Date.now();
    for (;;) {
      const value = check();
      if (value) return value;
      if (Date.now() - started > timeoutMs) throw new Error(`timed out waiting for ${label}`);
      await wait(10);
    }
  }

  waitSynced() {
    return this.until(() => this.synced, 'sync');
  }

  waitMessage<K extends ServerMessage['t']>(t: K, where: (m: Extract<ServerMessage, { t: K }>) => boolean = () => true) {
    return this.until(
      () => this.messages.find((m): m is Extract<ServerMessage, { t: K }> => m.t === t && where(m as never)),
      `message ${t}`,
    );
  }
}

export const settle = (ms = 50) => wait(ms);
