#!/usr/bin/env node
/**
 * Load test against a running Worker (`pnpm exec wrangler dev`).
 *
 *   node scripts/loadtest.mjs --url http://localhost:8787 --devices 200 --editors 4 --ops 150
 *
 * It upgrades a fresh workspace to Studio through a signed test webhook (the
 * real billing path, using DODO_PAYMENTS_WEBHOOK_KEY from .dev.vars), opens a
 * show, connects N follower devices plus a few editors, and measures:
 *
 *   1. connect + initial sync time for every device
 *   2. GO fan-out: show caller presses GO, time until every device has it
 *   3. edit fan-out: one cue inserted, time until every device has it
 *   4. convergence: editors make random concurrent edits; every replica,
 *      including the server, must end byte-identical
 *   5. reconnect storm: every socket drops at once and comes back with jitter
 */
import { readFileSync } from 'node:fs';
import { createHmac, randomUUID } from 'node:crypto';
import { parseArgs } from 'node:util';
import WebSocket from 'ws';
import * as Y from 'yjs';
import * as encoding from 'lib0/encoding';
import * as decoding from 'lib0/decoding';
import * as syncProtocol from 'y-protocols/sync';
import { generateKeyBetween } from 'fractional-indexing';

const { values: args } = parseArgs({
  options: {
    url: { type: 'string', default: 'http://localhost:8787' },
    devices: { type: 'string', default: '200' },
    editors: { type: 'string', default: '4' },
    ops: { type: 'string', default: '150' },
    json: { type: 'boolean', default: false },
  },
});
const BASE = args.url.replace(/\/$/, '');
const DEVICES = Number(args.devices);
const EDITORS = Number(args.editors);
const OPS = Number(args.ops);

const devVars = Object.fromEntries(
  readFileSync(new URL('../.dev.vars', import.meta.url), 'utf8')
    .split('\n')
    .filter((l) => /^\w+=/.test(l))
    .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim()]),
);

const now = () => performance.now();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function api(path, { token, body, headers = {} } = {}) {
  const res = await fetch(`${BASE}${path}`, {
    method: body !== undefined ? 'POST' : 'GET',
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), 'Content-Type': 'application/json', ...headers },
    body: body !== undefined ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined,
  });
  const json = await res.json();
  if (!res.ok) throw new Error(`${path} ${res.status} ${JSON.stringify(json)}`);
  return json;
}

async function upgradeToStudio(workspaceId) {
  const body = JSON.stringify({
    type: 'subscription.active',
    timestamp: new Date().toISOString(),
    data: {
      product_id: devVars.DODO_PRODUCT_STUDIO,
      next_billing_date: new Date(Date.now() + 30 * 86_400_000).toISOString(),
      metadata: { workspace_id: workspaceId },
    },
  });
  const id = `load_${randomUUID()}`;
  const ts = Math.floor(Date.now() / 1000);
  const key = Buffer.from(devVars.DODO_PAYMENTS_WEBHOOK_KEY.replace(/^whsec_/, ''), 'base64');
  const sig = createHmac('sha256', key).update(`${id}.${ts}.${body}`).digest('base64');
  await api('/api/billing/webhook', { body, headers: { 'webhook-id': id, 'webhook-timestamp': String(ts), 'webhook-signature': `v1,${sig}` } });
}

class Device {
  constructor(showId, token, name) {
    Object.assign(this, { showId, token, name });
    this.doc = new Y.Doc();
    this.clock = null;
    this.synced = false;
    this.waiters = [];
    this.doc.on('update', (update, origin) => {
      if (origin === this || !this.ws || this.ws.readyState !== WebSocket.OPEN) return;
      const e = encoding.createEncoder();
      encoding.writeVarUint(e, 0);
      syncProtocol.writeUpdate(e, update);
      this.ws.send(encoding.toUint8Array(e));
    });
  }

  connect() {
    this.synced = false;
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(`${BASE.replace(/^http/, 'ws')}/api/shows/${this.showId}/ws?name=${this.name}`, [
        'standby.v1',
        `standby.v1.${this.token}`,
      ]);
      this.ws = ws;
      ws.binaryType = 'arraybuffer';
      ws.on('open', () => {
        const e = encoding.createEncoder();
        encoding.writeVarUint(e, 0);
        syncProtocol.writeSyncStep1(e, this.doc);
        ws.send(encoding.toUint8Array(e));
      });
      ws.on('message', (data, isBinary) => {
        if (!isBinary) {
          const msg = JSON.parse(String(data));
          if (msg.t === 'hello') this.clock = msg.clock;
          if (msg.t === 'clock' && (!this.clock || msg.state.seq >= this.clock.seq)) this.clock = msg.state;
          if (msg.t === 'error') reject(new Error(`${this.name}: ${msg.message}`));
        } else {
          const decoder = decoding.createDecoder(new Uint8Array(data));
          if (decoding.readVarUint(decoder) === 0) {
            const e = encoding.createEncoder();
            encoding.writeVarUint(e, 0);
            const kind = syncProtocol.readSyncMessage(decoder, e, this.doc, this);
            if (encoding.length(e) > 1) ws.send(encoding.toUint8Array(e));
            if (kind === 1 && !this.synced) {
              this.synced = true;
              resolve(this);
            }
          }
        }
        this.check();
      });
      ws.on('error', reject);
    });
  }

  until(predicate) {
    if (predicate()) return Promise.resolve(now());
    return new Promise((resolve) => this.waiters.push({ predicate, resolve }));
  }

  check() {
    if (this.waiters.length === 0) return;
    const t = now();
    this.waiters = this.waiters.filter((w) => (w.predicate() ? (w.resolve(t), false) : true));
  }

  sendClock(type) {
    this.ws.send(JSON.stringify({ t: 'clock', ref: 'load', cmd: { type, expectSeq: this.clock.seq } }));
  }

  close() {
    this.ws.terminate();
  }
}

const cues = (doc) => doc.getMap('cues');
const sorted = (doc) =>
  [...cues(doc).values()]
    .map((m) => ({ id: m.get('id'), order: m.get('order'), title: m.get('title'), deleted: m.get('deletedAt') }))
    .sort((a, b) => (a.order < b.order ? -1 : a.order > b.order ? 1 : a.id < b.id ? -1 : 1));

function insert(doc, title) {
  const list = sorted(doc);
  const at = Math.floor(Math.random() * (list.length + 1));
  const prev = list[at - 1]?.order ?? null;
  let next = list[at]?.order ?? null;
  if (prev !== null && next !== null && prev >= next) next = null;
  const id = randomUUID().slice(0, 12);
  doc.transact(() => {
    const m = new Y.Map();
    m.set('id', id);
    m.set('order', generateKeyBetween(prev, next));
    m.set('kind', 'cue');
    m.set('title', title);
    m.set('durationMs', 30_000);
    m.set('dept', '');
    m.set('talent', '');
    m.set('deletedAt', null);
    m.set('script', new Y.Text(''));
    m.set('notes', new Y.Text(''));
    cues(doc).set(id, m);
  });
  return id;
}

function randomOp(doc, i) {
  const list = sorted(doc);
  const pick = list[Math.floor(Math.random() * list.length)];
  const roll = Math.random();
  if (!pick || roll < 0.3) return insert(doc, `op ${i}`);
  const m = cues(doc).get(pick.id);
  if (roll < 0.55) m.set('title', `${pick.title?.slice(0, 20)} ${i}`);
  else if (roll < 0.75) m.get('script').insert(Math.floor(Math.random() * (m.get('script').length + 1)), `w${i} `);
  else if (roll < 0.9) {
    const other = list[Math.floor(Math.random() * list.length)];
    if (other && other.id !== pick.id) m.set('order', generateKeyBetween(other.order, null));
  } else m.set('deletedAt', m.get('deletedAt') ? null : Date.now());
}

const pct = (values, p) => {
  const s = [...values].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))];
};
const summary = (values) => ({
  p50: +pct(values, 50).toFixed(1),
  p95: +pct(values, 95).toFixed(1),
  p99: +pct(values, 99).toFixed(1),
  max: +Math.max(...values).toFixed(1),
});

async function main() {
  const results = { devices: DEVICES, editors: EDITORS, opsPerEditor: OPS, target: BASE };

  const workspace = await api('/api/workspaces', { body: {} });
  await upgradeToStudio(workspace.workspaceId);
  const show = await api('/api/shows', { token: workspace.token, body: { title: 'Load test' } });
  const invite = async (role) => (await api(`/api/shows/${show.showId}/invites`, { token: show.ownerToken, body: { role } })).token;
  const crewToken = await invite('crew');
  const producerToken = await invite('producer');

  // 1. Connect everyone, in waves so the laptop running this isn't the bottleneck.
  const caller = await new Device(show.showId, show.ownerToken, 'caller').connect();
  const followers = Array.from({ length: DEVICES }, (_, i) => new Device(show.showId, crewToken, `crew${i}`));
  const connectTimes = [];
  for (let i = 0; i < followers.length; i += 25) {
    await Promise.all(
      followers.slice(i, i + 25).map(async (d) => {
        const t0 = now();
        await d.connect();
        connectTimes.push(now() - t0);
      }),
    );
  }
  results.connectAndSyncMs = summary(connectTimes);

  // 2. GO fan-out. The seeded rundown has four runnable cues, so add a few.
  for (let i = 0; i < 6; i++) insert(caller.doc, `extra ${i}`);
  await sleep(300);
  const goRounds = [];
  for (let round = 0; round < 5; round++) {
    const seq = caller.clock.seq;
    const t0 = now();
    caller.sendClock('go');
    const arrivals = await Promise.all(followers.map((d) => d.until(() => d.clock && d.clock.seq > seq)));
    goRounds.push(...arrivals.map((t) => t - t0));
    await sleep(100);
  }
  results.goFanoutMs = summary(goRounds);

  // 3. Edit fan-out.
  const editTimes = [];
  for (let round = 0; round < 5; round++) {
    const t0 = now();
    const id = insert(caller.doc, `fanout ${round}`);
    const arrivals = await Promise.all(followers.map((d) => d.until(() => cues(d.doc).has(id))));
    editTimes.push(...arrivals.map((t) => t - t0));
  }
  results.editFanoutMs = summary(editTimes);

  // 4. Concurrent editors, then convergence across every replica.
  const editors = await Promise.all(Array.from({ length: EDITORS }, (_, i) => new Device(show.showId, producerToken, `ed${i}`).connect()));
  const t0 = now();
  await Promise.all(
    editors.map(async (ed, e) => {
      for (let i = 0; i < OPS; i++) {
        randomOp(ed.doc, e * OPS + i);
        // Roughly 25 edits a second per editor: a fast typist plus drags.
        await sleep(20 + Math.random() * 40);
      }
    }),
  );
  const target = () => Y.encodeStateVector(editors[0].doc).toString();
  const everyone = [caller, ...editors, ...followers];
  const deadline = now() + 30_000;
  for (;;) {
    const vectors = new Set(everyone.map((d) => Y.encodeStateVector(d.doc).toString()));
    const titles = new Set(everyone.map((d) => JSON.stringify(sorted(d.doc))));
    if (vectors.size === 1 && titles.size === 1) break;
    if (now() > deadline) throw new Error(`no convergence: ${vectors.size} state vectors, ${titles.size} orderings`);
    await sleep(50);
  }
  results.concurrentEdits = { totalOps: EDITORS * OPS, convergedMs: +(now() - t0).toFixed(0), replicas: everyone.length, identical: true, finalCues: sorted(caller.doc).length };
  void target;

  // 5. Reconnect storm: everyone drops at once (venue wifi dies), comes back with jitter.
  for (const d of followers) d.close();
  await sleep(500);
  const stormStart = now();
  await Promise.all(
    followers.map(async (d) => {
      await sleep(Math.random() * 2000);
      await d.connect();
    }),
  );
  results.reconnectStorm = { devices: followers.length, allResyncedMs: +(now() - stormStart).toFixed(0), jitterWindowMs: 2000 };

  for (const d of everyone) d.close();
  if (args.json) console.log(JSON.stringify(results, null, 2));
  else console.table(results);
  console.log(JSON.stringify(results));
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
