import * as Y from 'yjs';
import { generateKeyBetween, generateNKeysBetween } from 'fractional-indexing';

/**
 * The rundown as a Yjs document.
 *
 *   meta  Y.Map    title, venue, date, plannedStart
 *   cues  Y.Map    cueId → Y.Map of fields below
 *
 * Cues live in a map, not a Y.Array, and carry a fractional `order` key.
 * Moving a cue in a Y.Array is a delete plus an insert, so two people moving
 * the same cue at once would leave two copies. With an order key a move is a
 * single field write, and concurrent moves resolve last-writer-wins to one
 * position. Equal keys (two people inserting into the same gap) tie-break on
 * the cue id, so every replica sorts the same way.
 *
 * Deletes are soft (`deletedAt`), so an edit racing a delete is not lost: the
 * cue goes to the trash with the edit in it and can be restored.
 */

export const CUE_KINDS = ['segment', 'cue', 'break', 'header'] as const;
export type CueKind = (typeof CUE_KINDS)[number];

/** Department tags, as stage managers write them in a calling script. */
export const DEPARTMENTS = ['', 'LX', 'SQ', 'VID', 'GFX', 'CAM', 'STAGE', 'FLY', 'TALENT'] as const;
export type Department = (typeof DEPARTMENTS)[number];

export type CueFields = {
  id: string;
  order: string;
  kind: CueKind;
  title: string;
  durationMs: number;
  dept: Department;
  /** Who is on stage or on mic. */
  talent: string;
  deletedAt: number | null;
};

export type Cue = CueFields & { script: Y.Text; notes: Y.Text; map: Y.Map<unknown> };

export type ShowMeta = { title: string; venue: string; date: string; plannedStart: string };

export const metaOf = (doc: Y.Doc) => doc.getMap<string>('meta');
export const cuesOf = (doc: Y.Doc) => doc.getMap<Y.Map<unknown>>('cues');

export const MAX_CUES = 2000;
export const MAX_TITLE = 160;

export function readMeta(doc: Y.Doc): ShowMeta {
  const m = metaOf(doc);
  return {
    title: m.get('title') ?? 'Untitled show',
    venue: m.get('venue') ?? '',
    date: m.get('date') ?? '',
    plannedStart: m.get('plannedStart') ?? '',
  };
}

export function readCue(map: Y.Map<unknown>): Cue {
  const kind = map.get('kind');
  const dept = map.get('dept');
  return {
    id: String(map.get('id') ?? ''),
    order: String(map.get('order') ?? 'a0'),
    kind: (CUE_KINDS as readonly unknown[]).includes(kind) ? (kind as CueKind) : 'cue',
    title: String(map.get('title') ?? ''),
    durationMs: Number(map.get('durationMs') ?? 0) || 0,
    dept: (DEPARTMENTS as readonly unknown[]).includes(dept) ? (dept as Department) : '',
    talent: String(map.get('talent') ?? ''),
    deletedAt: typeof map.get('deletedAt') === 'number' ? (map.get('deletedAt') as number) : null,
    script: map.get('script') as Y.Text,
    notes: map.get('notes') as Y.Text,
    map,
  };
}

export const compareCues = (a: Pick<CueFields, 'order' | 'id'>, b: Pick<CueFields, 'order' | 'id'>) =>
  a.order < b.order ? -1 : a.order > b.order ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;

/** Every live (not deleted) cue, in running order. */
export function listCues(doc: Y.Doc, { includeDeleted = false } = {}): Cue[] {
  const out: Cue[] = [];
  cuesOf(doc).forEach((map) => {
    const cue = readCue(map);
    if (!cue.id) return;
    if (!includeDeleted && cue.deletedAt !== null) return;
    out.push(cue);
  });
  return out.sort(compareCues);
}

/** Cues that can go live (headers are labels, not cues). */
export const runnableOrder = (doc: Y.Doc) => listCues(doc).filter((c) => c.kind !== 'header').map((c) => c.id);

export const plannedDuration = (doc: Y.Doc) => {
  const durations = new Map(listCues(doc).map((c) => [c.id, c.durationMs]));
  return (id: string) => durations.get(id) ?? 0;
};

export const newCueId = () => {
  const bytes = crypto.getRandomValues(new Uint8Array(9));
  return Array.from(bytes, (b) => b.toString(36).padStart(2, '0')).join('').slice(0, 12);
};

/** A key that sorts strictly between two neighbours, even when they share a key. */
function keyBetween(prev: string | null, next: string | null): string {
  if (prev !== null && next !== null && prev >= next) return generateKeyBetween(prev, null);
  return generateKeyBetween(prev, next);
}

export type NewCue = Partial<Omit<CueFields, 'id' | 'order' | 'deletedAt'>> & { script?: string; notes?: string };

/**
 * Insert a cue after `afterId` (or at the end). Returns its id.
 * Runs in one transaction so peers never see a half-built cue.
 */
export function insertCue(doc: Y.Doc, input: NewCue = {}, afterId: string | null = null, origin?: unknown): string {
  const cues = listCues(doc);
  const at = afterId ? cues.findIndex((c) => c.id === afterId) : cues.length - 1;
  const prev = at >= 0 ? cues[at]!.order : null;
  const next = cues[at + 1]?.order ?? null;
  const id = newCueId();
  doc.transact(() => {
    const map = new Y.Map<unknown>();
    map.set('id', id);
    map.set('order', keyBetween(prev, next));
    map.set('kind', input.kind ?? 'cue');
    map.set('title', (input.title ?? '').slice(0, MAX_TITLE));
    map.set('durationMs', Math.max(0, Math.round(input.durationMs ?? 60_000)));
    map.set('dept', input.dept ?? '');
    map.set('talent', input.talent ?? '');
    map.set('deletedAt', null);
    map.set('script', new Y.Text(input.script ?? ''));
    map.set('notes', new Y.Text(input.notes ?? ''));
    cuesOf(doc).set(id, map);
  }, origin);
  return id;
}

/**
 * Move a cue so it sits after `afterId` (null: to the top). If the target gap
 * has collapsed (equal keys from concurrent inserts), the run of equal keys
 * is spread out first.
 */
export function moveCue(doc: Y.Doc, id: string, afterId: string | null, origin?: unknown) {
  const cues = listCues(doc).filter((c) => c.id !== id);
  const target = cuesOf(doc).get(id);
  if (!target) return;
  const at = afterId ? cues.findIndex((c) => c.id === afterId) : -1;
  if (afterId && at < 0) return;
  doc.transact(() => {
    let prev = at >= 0 ? cues[at]!.order : null;
    const next = cues[at + 1]?.order ?? null;
    if (prev !== null && next !== null && prev >= next) {
      // Respread the colliding run so a real gap exists.
      let start = at;
      while (start > 0 && cues[start - 1]!.order >= next) start--;
      let end = at + 1;
      while (end + 1 < cues.length && cues[end + 1]!.order <= prev) end++;
      const lower = start > 0 ? cues[start - 1]!.order : null;
      const upper = cues[end + 1]?.order ?? null;
      const keys = generateNKeysBetween(lower, upper && lower !== null && upper <= lower ? null : upper, end - start + 1);
      for (let i = start; i <= end; i++) cues[i]!.map.set('order', keys[i - start]!);
      prev = keys[at - start]!;
      target.set('order', generateKeyBetween(prev, keys[at + 1 - start] ?? upper));
      return;
    }
    target.set('order', keyBetween(prev, next));
  }, origin);
}

export function updateCue(doc: Y.Doc, id: string, patch: Partial<Omit<CueFields, 'id' | 'order'>>, origin?: unknown) {
  const map = cuesOf(doc).get(id);
  if (!map) return;
  doc.transact(() => {
    for (const [key, value] of Object.entries(patch)) {
      if (key === 'title' && typeof value === 'string') map.set(key, value.slice(0, MAX_TITLE));
      else if (key === 'durationMs' && typeof value === 'number') map.set(key, Math.max(0, Math.round(value)));
      else map.set(key, value);
    }
  }, origin);
}

export const deleteCue = (doc: Y.Doc, id: string, now = Date.now(), origin?: unknown) =>
  updateCue(doc, id, { deletedAt: now }, origin);

export const restoreCue = (doc: Y.Doc, id: string, origin?: unknown) => updateCue(doc, id, { deletedAt: null }, origin);

export function setMeta(doc: Y.Doc, patch: Partial<ShowMeta>, origin?: unknown) {
  doc.transact(() => {
    for (const [key, value] of Object.entries(patch)) {
      if (typeof value === 'string') metaOf(doc).set(key, value.slice(0, MAX_TITLE));
    }
  }, origin);
}

/**
 * Everything about the rundown except cue notes, as plain JSON. The DO
 * compares this before and after a show caller's update: callers may write
 * notes, so if anything else changed, the update is refused.
 */
export function structuralProjection(doc: Y.Doc): string {
  const cues: Record<string, unknown> = {};
  cuesOf(doc).forEach((map, key) => {
    const entry: Record<string, unknown> = {};
    map.forEach((value, field) => {
      if (field === 'notes') return;
      entry[field] = value instanceof Y.Text ? value.toString() : value;
    });
    cues[key] = entry;
  });
  return JSON.stringify({ meta: metaOf(doc).toJSON(), cues });
}

/** A starter rundown so a new show is never a blank page. */
export function seedRundown(doc: Y.Doc, title = 'Untitled show') {
  doc.transact(() => {
    setMeta(doc, { title, venue: '', date: '', plannedStart: '19:30' });
    const add = (input: NewCue) => insertCue(doc, input);
    add({ kind: 'header', title: 'Pre-show', durationMs: 0 });
    add({ kind: 'cue', title: 'House to half, walk-in music out', dept: 'LX', durationMs: 15_000 });
    add({ kind: 'segment', title: 'Welcome and housekeeping', talent: 'Host', durationMs: 180_000, script: 'Good evening and welcome.' });
    add({ kind: 'header', title: 'Act one', durationMs: 0 });
    add({ kind: 'segment', title: 'Opening keynote', talent: 'Speaker', dept: 'VID', durationMs: 1_200_000 });
    add({ kind: 'break', title: 'Interval', durationMs: 900_000 });
  });
}
