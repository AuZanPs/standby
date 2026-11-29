import { env, evictDurableObject, runInDurableObject } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { insertCue, listCues, moveCue, readMeta, setMeta, updateCue } from '../src/shared/rundown';
import { CLOSE } from '../src/shared/protocol';
import type { ShowRoom } from '../src/worker/show-room';
import { Peer, api, invite, newShow, settle } from './peer';

const stub = (id: string) => env.SHOW.get(env.SHOW.idFromName(id));
const serverDoc = async (id: string) => {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, await stub(id).encodedState());
  return doc;
};

describe('show room', () => {
  it('syncs a seeded rundown and converges two editors', async () => {
    const show = await newShow('Gala');
    const a = await new Peer(show.showId, show.ownerToken, 'Ana').connect();
    const producer = await invite(show.showId, show.ownerToken, 'producer');
    const b = await new Peer(show.showId, producer, 'Ben').connect();
    await Promise.all([a.waitSynced(), b.waitSynced()]);
    expect(readMeta(a.doc).title).toBe('Gala');
    expect(listCues(a.doc).length).toBeGreaterThan(3);

    const id = insertCue(a.doc, { title: 'Band walk-on' });
    updateCue(b.doc, listCues(b.doc)[1]!.id, { title: 'Doors' });
    await b.until(() => listCues(b.doc).some((c) => c.id === id), 'insert to reach B');
    await a.until(() => listCues(a.doc).some((c) => c.title === 'Doors'), 'edit to reach A');
    const server = await serverDoc(show.showId);
    expect(Y.encodeStateVector(server)).toEqual(Y.encodeStateVector(a.doc));
    expect(listCues(server).map((c) => c.title)).toEqual(listCues(b.doc).map((c) => c.title));
  });

  it('refuses edits from read-only roles and keeps them off other screens', async () => {
    const show = await newShow();
    const owner = await new Peer(show.showId, show.ownerToken).connect();
    const crew = await new Peer(show.showId, await invite(show.showId, show.ownerToken, 'crew')).connect();
    await Promise.all([owner.waitSynced(), crew.waitSynced()]);
    insertCue(crew.doc, { title: 'Sneaky cue' });
    await crew.waitMessage('rejected', (m) => m.reason === 'read_only');
    await settle();
    expect(listCues(owner.doc).some((c) => c.title === 'Sneaky cue')).toBe(false);
    expect(listCues(await serverDoc(show.showId)).some((c) => c.title === 'Sneaky cue')).toBe(false);
  });

  it('lets a show caller write notes but not restructure the rundown', async () => {
    const show = await newShow();
    const owner = await new Peer(show.showId, show.ownerToken).connect();
    const caller = await new Peer(show.showId, await invite(show.showId, show.ownerToken, 'caller')).connect();
    await Promise.all([owner.waitSynced(), caller.waitSynced()]);

    listCues(caller.doc)[1]!.notes.insert(0, 'Standby on applause');
    await owner.until(() => listCues(owner.doc)[1]!.notes.toString() === 'Standby on applause', 'note to arrive');

    updateCue(caller.doc, listCues(caller.doc)[1]!.id, { durationMs: 1 });
    await caller.waitMessage('rejected', (m) => m.reason === 'scope');
    await settle();
    expect(listCues(owner.doc)[1]!.durationMs).not.toBe(1);
  });

  it('advances once when two callers press GO on the same state', async () => {
    const show = await newShow();
    const c1 = await new Peer(show.showId, show.ownerToken, 'Caller 1').connect();
    const c2 = await new Peer(show.showId, await invite(show.showId, show.ownerToken, 'caller'), 'Caller 2').connect();
    await Promise.all([c1.waitSynced(), c2.waitSynced()]);
    const seq = c1.lastClock()!.seq;
    const r1 = c1.clock({ type: 'go', expectSeq: seq });
    const r2 = c2.clock({ type: 'go', expectSeq: seq });
    const [a, b] = await Promise.all([
      c1.waitMessage('clock_result', (m) => m.ref === r1),
      c2.waitMessage('clock_result', (m) => m.ref === r2),
    ]);
    expect([a.ok, b.ok].sort()).toEqual([false, true]);
    const loser = a.ok ? b : a;
    expect(!loser.ok && loser.error).toBe('stale');
    const state = await stub(show.showId).clockState();
    expect(state.seq).toBe(seq + 1);
    expect(state.history).toHaveLength(1);
    // Both screens end up on the same live cue.
    await c1.until(() => c1.lastClock()?.seq === seq + 1, 'c1 clock');
    await c2.until(() => c2.lastClock()?.seq === seq + 1, 'c2 clock');
    expect(c1.lastClock()!.cueId).toBe(c2.lastClock()!.cueId);
  });

  it('forbids clock commands from crew', async () => {
    const show = await newShow();
    const crew = await new Peer(show.showId, await invite(show.showId, show.ownerToken, 'crew')).connect();
    await crew.waitSynced();
    const ref = crew.clock({ type: 'go', expectSeq: 0 });
    const result = await crew.waitMessage('clock_result', (m) => m.ref === ref);
    expect(result).toMatchObject({ ok: false, error: 'forbidden' });
  });

  it('merges edits a device made while offline when it reconnects', async () => {
    const show = await newShow();
    const owner = await new Peer(show.showId, show.ownerToken, 'Desk').connect();
    const laptop = await new Peer(show.showId, await invite(show.showId, show.ownerToken, 'producer'), 'Laptop').connect();
    await Promise.all([owner.waitSynced(), laptop.waitSynced()]);

    laptop.drop();
    await settle();
    // Both sides keep working while apart.
    const offlineId = insertCue(laptop.doc, { title: 'Written in the basement' });
    moveCue(laptop.doc, offlineId, null);
    setMeta(owner.doc, { venue: 'Main hall' });

    await laptop.connect();
    await laptop.waitSynced();
    await owner.until(() => listCues(owner.doc)[0]?.id === offlineId, 'offline cue to arrive at the top');
    await laptop.until(() => readMeta(laptop.doc).venue === 'Main hall', 'online edit to reach the laptop');
    expect(listCues(owner.doc).map((c) => c.id)).toEqual(listCues(laptop.doc).map((c) => c.id));
  });

  it('survives eviction: document, clock and open sockets come back', async () => {
    const show = await newShow('After hours');
    const owner = await new Peer(show.showId, show.ownerToken, 'Ana').connect();
    await owner.waitSynced();
    insertCue(owner.doc, { title: 'Survives' });
    owner.clock({ type: 'go', expectSeq: owner.lastClock()!.seq });
    await owner.until(() => owner.lastClock()?.status === 'running', 'running');
    await settle();

    await evictDurableObject(stub(show.showId));

    const doc = await serverDoc(show.showId);
    expect(listCues(doc).some((c) => c.title === 'Survives')).toBe(true);
    expect((await stub(show.showId).clockState()).status).toBe('running');
    // The hibernated socket still works after the wake.
    insertCue(owner.doc, { title: 'After wake' });
    await owner.until(async () => false, 'noop', 50).catch(() => undefined);
    await settle(100);
    expect(listCues(await serverDoc(show.showId)).some((c) => c.title === 'After wake')).toBe(true);
  });

  it('folds the update log into a snapshot without changing the document', async () => {
    const show = await newShow();
    const owner = await new Peer(show.showId, show.ownerToken).connect();
    await owner.waitSynced();
    for (let i = 0; i < 30; i++) insertCue(owner.doc, { title: `Cue ${i}` });
    await settle(100);
    const before = await stub(show.showId).encodedState();
    const result = await runInDurableObject(stub(show.showId), (room: ShowRoom, state) => {
      const pending = state.storage.sql.exec<{ n: number }>('SELECT COUNT(*) AS n FROM doc_updates').one().n;
      room.compact();
      const after = state.storage.sql.exec<{ n: number }>('SELECT COUNT(*) AS n FROM doc_updates').one().n;
      return { pending, after };
    });
    expect(result.pending).toBeGreaterThanOrEqual(30);
    expect(result.after).toBe(0);
    await evictDurableObject(stub(show.showId));
    const doc = new Y.Doc();
    Y.applyUpdate(doc, before);
    expect(listCues(await serverDoc(show.showId)).map((c) => c.title)).toEqual(listCues(doc).map((c) => c.title));
  });

  it('relays presence and clears it when a device leaves', async () => {
    const show = await newShow();
    const a = await new Peer(show.showId, show.ownerToken, 'Ana').connect();
    const b = await new Peer(show.showId, await invite(show.showId, show.ownerToken, 'crew'), 'Ben').connect();
    await Promise.all([a.waitSynced(), b.waitSynced()]);
    b.setPresence({ user: { name: 'Ben' }, ready: true });
    await a.until(() => a.awareness.getStates().get(b.doc.clientID)?.ready === true, 'presence');
    b.drop();
    await a.until(() => !a.awareness.getStates().has(b.doc.clientID), 'presence removed');
  });

  it('revoking a role disconnects its devices and kills its links', async () => {
    const show = await newShow();
    const crewToken = await invite(show.showId, show.ownerToken, 'crew');
    const crew = await new Peer(show.showId, crewToken).connect();
    await crew.waitSynced();
    const res = await api<{ version: number }>(`/api/shows/${show.showId}/invites/crew/revoke`, { method: 'POST', token: show.ownerToken });
    expect(res.json.version).toBe(2);
    await crew.until(() => crew.closed?.code === CLOSE.revoked, 'revoked close');
    const again = await new Peer(show.showId, crewToken).connect();
    await again.until(() => again.closed?.code === CLOSE.revoked, 'refused');
    expect((await api(`/api/shows/${show.showId}`, { token: crewToken })).status).toBe(401);
    // A fresh link works.
    const fresh = await new Peer(show.showId, await invite(show.showId, show.ownerToken, 'crew')).connect();
    await fresh.waitSynced();
  });

  it('enforces the plan device limit but always lets the owner in', async () => {
    const show = await newShow();
    const token = await invite(show.showId, show.ownerToken, 'viewer');
    const peers = [];
    for (let i = 0; i < 6; i++) peers.push(await new Peer(show.showId, token, `V${i}`).connect());
    await Promise.all(peers.map((p) => p.waitSynced()));
    const extra = await new Peer(show.showId, token).connect();
    await extra.until(() => extra.closed?.code === CLOSE.full, 'full');
    const owner = await new Peer(show.showId, show.ownerToken).connect();
    await owner.waitSynced();
  });

  it('rejects bad tokens and tokens for another show', async () => {
    const a = await newShow();
    const b = await newShow();
    expect((await api(`/api/shows/${a.showId}`, { token: 'nope.nope' })).status).toBe(401);
    expect((await api(`/api/shows/${a.showId}`, { token: b.ownerToken })).status).toBe(401);
    const tampered = a.ownerToken.replace(/.$/, (ch) => (ch === 'A' ? 'B' : 'A'));
    expect((await api(`/api/shows/${a.showId}`, { token: tampered })).status).toBe(401);
  });

  it('answers time sync pings with server time', async () => {
    const show = await newShow();
    const p = await new Peer(show.showId, show.ownerToken).connect();
    await p.waitSynced();
    const before = Date.now();
    p.send(JSON.stringify({ t: 'ping', c: 42 }));
    const pong = await p.waitMessage('pong');
    expect(pong.c).toBe(42);
    expect(pong.s).toBeGreaterThanOrEqual(before - 1000);
  });

  it('produces a show report of planned against actual', async () => {
    const show = await newShow();
    const owner = await new Peer(show.showId, show.ownerToken).connect();
    await owner.waitSynced();
    let seq = owner.lastClock()!.seq;
    for (const type of ['go', 'go', 'end'] as const) {
      owner.clock({ type, expectSeq: seq });
      await owner.until(() => owner.lastClock()!.seq === seq + 1, type);
      seq += 1;
    }
    const report = await api<{ rows: { actualMs: number | null }[]; endedAt: number | null }>(`/api/shows/${show.showId}/report`, {
      token: show.ownerToken,
    });
    expect(report.status).toBe(200);
    expect(report.json.rows.filter((r) => r.actualMs !== null)).toHaveLength(2);
    expect(report.json.endedAt).not.toBeNull();
  });
});
