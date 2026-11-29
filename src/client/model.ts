import type { ShowState } from '../shared/clock';
import type { Cue } from '../shared/rundown';
import { parseTimeOfDay } from './format';

export type CueRole = 'live' | 'held' | 'next' | 'standby' | 'done' | null;

export type ShowModel = {
  /** Runnable cues in order. */
  order: Cue[];
  /** The live cue, the cue armed in standby, or the last cue after the end. */
  current: Cue | null;
  next: Cue | null;
  /** Per cue: how it relates to the clock. */
  roleOf: (cueId: string) => CueRole;
  /** 1-based number of runnable cues; headers get none. */
  numberOf: (cueId: string) => number | null;
  /** Planned start, in ms after midnight if a start time is set, else ms from the top. */
  plannedStart: (cueId: string) => number;
  hasClockStart: boolean;
  /** Most recent finished run of a cue. */
  lastRun: (cueId: string) => { startedAt: number; endedAt: number } | null;
  /** Total planned runtime of runnable cues. */
  totalMs: number;
  /** Planned runtime of each header's section. */
  sectionMs: (headerId: string) => number;
  /** Position of the current cue in `order`, or -1. */
  currentIndex: number;
};

export function buildModel(cues: Cue[], clock: ShowState, plannedStartText: string): ShowModel {
  const order = cues.filter((c) => c.kind !== 'header');
  const ids = order.map((c) => c.id);
  const index = new Map(ids.map((id, i) => [id, i]));
  const byId = new Map(cues.map((c) => [c.id, c]));

  let currentId: string | null = null;
  let nextId: string | null = null;
  if (clock.status === 'standby') {
    currentId = clock.cueId && index.has(clock.cueId) ? clock.cueId : (ids[0] ?? null);
    const i = currentId ? (index.get(currentId) ?? -1) : -1;
    nextId = ids[i + 1] ?? null;
  } else if (clock.status === 'ended') {
    currentId = clock.cueId && byId.has(clock.cueId) ? clock.cueId : null;
  } else {
    currentId = clock.cueId;
    const i = currentId !== null ? (index.get(currentId) ?? -1) : -1;
    nextId = i >= 0 ? (ids[i + 1] ?? null) : (ids[0] ?? null);
  }

  const runs = new Map<string, { startedAt: number; endedAt: number }>();
  for (const run of clock.history) {
    if (run.endedAt !== null) runs.set(run.cueId, { startedAt: run.startedAt, endedAt: run.endedAt });
  }

  const currentIndex = currentId !== null ? (index.get(currentId) ?? -1) : -1;

  const base = parseTimeOfDay(plannedStartText);
  const starts = new Map<string, number>();
  const sections = new Map<string, number>();
  let cursor = base ?? 0;
  let header: string | null = null;
  for (const cue of cues) {
    starts.set(cue.id, cursor);
    if (cue.kind === 'header') {
      header = cue.id;
      sections.set(cue.id, 0);
      continue;
    }
    cursor += cue.durationMs;
    if (header) sections.set(header, (sections.get(header) ?? 0) + cue.durationMs);
  }

  const numbers = new Map(ids.map((id, i) => [id, i + 1]));

  const roleOf = (cueId: string): CueRole => {
    if (cueId === currentId) {
      if (clock.status === 'running') return 'live';
      if (clock.status === 'held') return 'held';
      if (clock.status === 'standby') return 'standby';
      return 'done';
    }
    if (cueId === nextId && (clock.status === 'running' || clock.status === 'held')) return 'next';
    if (clock.status !== 'standby' && runs.has(cueId)) {
      const i = index.get(cueId);
      if (clock.status === 'ended' || (i !== undefined && i < currentIndex)) return 'done';
    }
    return null;
  };

  return {
    order,
    current: currentId ? (byId.get(currentId) ?? null) : null,
    next: nextId ? (byId.get(nextId) ?? null) : null,
    roleOf,
    numberOf: (id) => numbers.get(id) ?? null,
    plannedStart: (id) => starts.get(id) ?? 0,
    hasClockStart: base !== null,
    lastRun: (id) => runs.get(id) ?? null,
    totalMs: order.reduce((sum, c) => sum + c.durationMs, 0),
    sectionMs: (id) => sections.get(id) ?? 0,
    currentIndex,
  };
}
