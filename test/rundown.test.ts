import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import {
  deleteCue,
  insertCue,
  listCues,
  moveCue,
  restoreCue,
  runnableOrder,
  structuralProjection,
  updateCue,
} from '../src/shared/rundown';
import { estimateOffset, formatDuration, parseDuration } from '../src/shared/timesync';

/** Two replicas that exchange updates only when told to, like two laptops on bad wifi. */
function pair() {
  const a = new Y.Doc();
  const b = new Y.Doc();
  const sync = () => {
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a, Y.encodeStateVector(b)));
    Y.applyUpdate(a, Y.encodeStateAsUpdate(b, Y.encodeStateVector(a)));
  };
  return { a, b, sync };
}

const titles = (doc: Y.Doc) => listCues(doc).map((c) => c.title);

describe('rundown CRDT', () => {
  it('keeps one copy of a cue that two people move at once', () => {
    const { a, b, sync } = pair();
    const ids = ['One', 'Two', 'Three', 'Four'].map((title) => insertCue(a, { title }));
    sync();
    moveCue(a, ids[0]!, ids[3]!); // A drags One to the bottom
    moveCue(b, ids[0]!, ids[1]!); // B drags One below Two
    sync();
    expect(titles(a)).toEqual(titles(b));
    expect(titles(a).filter((t) => t === 'One')).toHaveLength(1);
    expect(titles(a)).toHaveLength(4);
  });

  it('orders concurrent inserts into the same gap identically everywhere', () => {
    const { a, b, sync } = pair();
    const first = insertCue(a, { title: 'First' });
    insertCue(a, { title: 'Last' });
    sync();
    insertCue(a, { title: 'From A' }, first);
    insertCue(b, { title: 'From B' }, first);
    sync();
    expect(titles(a)).toEqual(titles(b));
    expect(titles(a)[0]).toBe('First');
    expect(titles(a)[3]).toBe('Last');
  });

  it('can still move into a gap whose keys collided', () => {
    const { a, b, sync } = pair();
    const first = insertCue(a, { title: 'First' });
    sync();
    const x = insertCue(a, { title: 'X' }, first);
    const y = insertCue(b, { title: 'Y' }, first);
    sync();
    const z = insertCue(a, { title: 'Z' });
    moveCue(a, z, listCues(a)[1]!.id);
    expect(titles(a)[2]).toBe('Z');
    expect(new Set(listCues(a).map((c) => c.order)).size).toBe(4);
    expect([x, y].every((id) => listCues(a).some((c) => c.id === id))).toBe(true);
  });

  it('does not lose an edit that races a delete', () => {
    const { a, b, sync } = pair();
    const id = insertCue(a, { title: 'Keynote' });
    sync();
    deleteCue(a, id, 1);
    listCues(b)[0]!.script.insert(0, 'Welcome, everyone.');
    sync();
    expect(listCues(a)).toHaveLength(0);
    restoreCue(a, id);
    sync();
    expect(listCues(b)[0]!.script.toString()).toBe('Welcome, everyone.');
  });

  it('merges concurrent script typing character by character', () => {
    const { a, b, sync } = pair();
    insertCue(a, { title: 'Intro', script: 'Good evening.' });
    sync();
    listCues(a)[0]!.script.insert(0, 'Hello. ');
    const textB = listCues(b)[0]!.script;
    textB.insert(textB.length, ' Thanks for coming.');
    sync();
    expect(listCues(a)[0]!.script.toString()).toBe('Hello. Good evening. Thanks for coming.');
    expect(listCues(b)[0]!.script.toString()).toBe(listCues(a)[0]!.script.toString());
  });

  it('leaves headers out of the running order', () => {
    const doc = new Y.Doc();
    insertCue(doc, { kind: 'header', title: 'Act one' });
    const cue = insertCue(doc, { title: 'Lights' });
    expect(runnableOrder(doc)).toEqual([cue]);
  });

  it('projection ignores notes and sees everything else', () => {
    const doc = new Y.Doc();
    const id = insertCue(doc, { title: 'Lights' });
    const before = structuralProjection(doc);
    listCues(doc)[0]!.notes.insert(0, 'Wait for applause');
    expect(structuralProjection(doc)).toBe(before);
    updateCue(doc, id, { durationMs: 1 });
    expect(structuralProjection(doc)).not.toBe(before);
  });
});

describe('time', () => {
  it('prefers low-latency samples when estimating offset', () => {
    const estimate = estimateOffset([
      { clientSent: 0, serverTime: 1050, clientReceived: 100 }, // rtt 100, offset 1000
      { clientSent: 0, serverTime: 1900, clientReceived: 1800 }, // rtt 1800, a congested outlier
      { clientSent: 10, serverTime: 1020, clientReceived: 30 }, // rtt 20, offset 1000
      { clientSent: 50, serverTime: 1060, clientReceived: 70 }, // rtt 20, offset 1000
    ]);
    expect(estimate).toEqual({ offset: 1000, rtt: 20, samples: 4 });
  });

  it('formats and parses timecodes', () => {
    expect(formatDuration(65_000)).toBe('1:05');
    expect(formatDuration(3_723_000)).toBe('1:02:03');
    expect(formatDuration(-12_000)).toBe('-0:12');
    expect(formatDuration(12_000, { signed: true })).toBe('+0:12');
    expect(parseDuration('1:30')).toBe(90_000);
    expect(parseDuration('90')).toBe(90_000);
    expect(parseDuration('2m 30s')).toBe(150_000);
    expect(parseDuration('1h')).toBe(3_600_000);
    expect(parseDuration('1:75')).toBeNull();
    expect(parseDuration('soon')).toBeNull();
  });
});
