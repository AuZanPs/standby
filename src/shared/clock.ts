/**
 * The show clock. It lives outside the CRDT on purpose: a rundown can merge,
 * but "which cue is live" cannot. Two callers pressing GO at the same moment
 * must advance the show once, not twice, so every command carries the
 * sequence number it was issued against and the Durable Object applies it
 * only if that number is still current (optimistic concurrency).
 *
 * Everything here is pure: the DO passes in the cue order and the time.
 */

export type ShowStatus = 'standby' | 'running' | 'held' | 'ended';

/** One cue that has gone live, with when it started and ended (server ms). */
export type CueRun = { cueId: string; startedAt: number; endedAt: number | null };

export type ShowState = {
  /** Bumped on every accepted command. Clients send it back as `expectSeq`. */
  seq: number;
  status: ShowStatus;
  /** The live cue, or the cue armed in standby. */
  cueId: string | null;
  /** When the live cue started, in server time. Null while in standby. */
  cueStartedAt: number | null;
  /** Time the live cue had already run before the current hold. */
  heldElapsed: number;
  /** When the current hold began, or null. */
  heldAt: number | null;
  /** When the first GO happened. */
  showStartedAt: number | null;
  /** The most recent cues that went live, oldest first. Bounded. */
  history: CueRun[];
  /** Display name of whoever moved the clock last. */
  lastBy: string | null;
};

export const HISTORY_LIMIT = 500;

export const initialShowState = (): ShowState => ({
  seq: 0,
  status: 'standby',
  cueId: null,
  cueStartedAt: null,
  heldElapsed: 0,
  heldAt: null,
  showStartedAt: null,
  history: [],
  lastBy: null,
});

export type ClockCommand =
  | { type: 'go'; expectSeq: number }
  | { type: 'back'; expectSeq: number }
  | { type: 'jump'; expectSeq: number; cueId: string }
  | { type: 'hold'; expectSeq: number }
  | { type: 'resume'; expectSeq: number }
  | { type: 'end'; expectSeq: number }
  | { type: 'reset'; expectSeq: number };

export type ClockCommandType = ClockCommand['type'];

export type ClockError =
  | 'stale' // someone else moved the clock first
  | 'empty' // no cues to run
  | 'unknown_cue'
  | 'not_running'
  | 'not_held'
  | 'ended'
  | 'at_start'
  | 'at_end';

export type ClockResult = { ok: true; state: ShowState } | { ok: false; error: ClockError; state: ShowState };

const fail = (state: ShowState, error: ClockError): ClockResult => ({ ok: false, error, state });

/** Close the live cue's run at `now`, accounting for a hold in progress. */
function closeRun(history: CueRun[], now: number): CueRun[] {
  const last = history.at(-1);
  if (!last || last.endedAt !== null) return history;
  return [...history.slice(0, -1), { ...last, endedAt: now }];
}

function openRun(history: CueRun[], cueId: string, now: number): CueRun[] {
  const next = [...history, { cueId, startedAt: now, endedAt: null }];
  return next.length > HISTORY_LIMIT ? next.slice(next.length - HISTORY_LIMIT) : next;
}

/** Make `cueId` live at `now`. */
function goLive(state: ShowState, cueId: string, now: number, by: string): ShowState {
  return {
    ...state,
    seq: state.seq + 1,
    status: 'running',
    cueId,
    cueStartedAt: now,
    heldElapsed: 0,
    heldAt: null,
    showStartedAt: state.showStartedAt ?? now,
    history: openRun(closeRun(state.history, now), cueId, now),
    lastBy: by,
  };
}

/**
 * Apply one clock command.
 * @param order the ids of the cues that can go live, in running order
 */
export function applyClock(
  state: ShowState,
  command: ClockCommand,
  order: readonly string[],
  now: number,
  by: string,
): ClockResult {
  if (command.expectSeq !== state.seq) return fail(state, 'stale');

  const index = state.cueId ? order.indexOf(state.cueId) : -1;

  switch (command.type) {
    case 'go': {
      if (state.status === 'ended') return fail(state, 'ended');
      if (order.length === 0) return fail(state, 'empty');
      // From standby, GO fires the armed cue (or the first one).
      if (state.status === 'standby') {
        const armed = state.cueId && index >= 0 ? state.cueId : order[0]!;
        return { ok: true, state: goLive(state, armed, now, by) };
      }
      // A live cue that was deleted: continue from the top of what is left.
      const nextIndex = index + 1;
      if (nextIndex >= order.length) return fail(state, 'at_end');
      return { ok: true, state: goLive(state, order[nextIndex]!, now, by) };
    }
    case 'back': {
      if (state.status === 'ended') return fail(state, 'ended');
      if (state.status === 'standby') return fail(state, 'not_running');
      if (index <= 0) return fail(state, 'at_start');
      return { ok: true, state: goLive(state, order[index - 1]!, now, by) };
    }
    case 'jump': {
      if (state.status === 'ended') return fail(state, 'ended');
      if (!order.includes(command.cueId)) return fail(state, 'unknown_cue');
      if (state.status === 'standby') {
        // In standby a jump only arms the cue; GO fires it.
        return { ok: true, state: { ...state, seq: state.seq + 1, cueId: command.cueId, lastBy: by } };
      }
      return { ok: true, state: goLive(state, command.cueId, now, by) };
    }
    case 'hold': {
      if (state.status !== 'running') return fail(state, 'not_running');
      return {
        ok: true,
        state: {
          ...state,
          seq: state.seq + 1,
          status: 'held',
          heldElapsed: state.heldElapsed + (now - (state.cueStartedAt ?? now)),
          heldAt: now,
          lastBy: by,
        },
      };
    }
    case 'resume': {
      if (state.status !== 'held') return fail(state, 'not_held');
      return {
        ok: true,
        state: { ...state, seq: state.seq + 1, status: 'running', cueStartedAt: now, heldAt: null, lastBy: by },
      };
    }
    case 'end': {
      if (state.status === 'ended') return fail(state, 'ended');
      if (state.status === 'standby') return fail(state, 'not_running');
      return {
        ok: true,
        state: {
          ...state,
          seq: state.seq + 1,
          status: 'ended',
          heldAt: null,
          history: closeRun(state.history, now),
          lastBy: by,
        },
      };
    }
    case 'reset':
      return { ok: true, state: { ...initialShowState(), seq: state.seq + 1, lastBy: by } };
  }
}

/** How long the live cue has run, in ms, at server time `now`. */
export function cueElapsed(state: ShowState, now: number): number {
  if (state.status === 'running') return state.heldElapsed + Math.max(0, now - (state.cueStartedAt ?? now));
  if (state.status === 'held') return state.heldElapsed;
  if (state.status === 'ended') {
    const last = state.history.at(-1);
    return last && last.endedAt !== null ? last.endedAt - last.startedAt : 0;
  }
  return 0;
}

/** Remaining time on the live cue; negative when it is running over. */
export function cueRemaining(state: ShowState, plannedMs: number, now: number): number {
  return plannedMs - cueElapsed(state, now);
}

/**
 * Over/under for the whole show: how far ahead (negative) or behind
 * (positive) the show is against the planned durations of every cue that has
 * finished, plus the live cue if it has already run over.
 */
export function showDrift(state: ShowState, planned: (cueId: string) => number, now: number): number {
  let drift = 0;
  for (const run of state.history) {
    if (run.endedAt === null) continue;
    drift += run.endedAt - run.startedAt - planned(run.cueId);
  }
  if (state.cueId && (state.status === 'running' || state.status === 'held')) {
    const over = cueElapsed(state, now) - planned(state.cueId);
    if (over > 0) drift += over;
  }
  return drift;
}

export const isClockCommand = (value: unknown): value is ClockCommand => {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  if (typeof v.expectSeq !== 'number' || !Number.isInteger(v.expectSeq)) return false;
  switch (v.type) {
    case 'go':
    case 'back':
    case 'hold':
    case 'resume':
    case 'end':
    case 'reset':
      return true;
    case 'jump':
      return typeof v.cueId === 'string' && v.cueId.length > 0 && v.cueId.length <= 64;
    default:
      return false;
  }
};
