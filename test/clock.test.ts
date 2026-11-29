import { describe, expect, it } from 'vitest';
import { applyClock, cueElapsed, cueRemaining, initialShowState, isClockCommand, showDrift, type ShowState } from '../src/shared/clock';

const order = ['a', 'b', 'c'];
const by = 'Sam';

function run(commands: [string, number, string?][]) {
  let state: ShowState = initialShowState();
  for (const [type, now, cueId] of commands) {
    const result = applyClock(state, { type, expectSeq: state.seq, cueId } as never, order, now, by);
    if (!result.ok) throw new Error(`${type} failed: ${result.error}`);
    state = result.state;
  }
  return state;
}

describe('show clock', () => {
  it('fires the first cue from standby', () => {
    const state = run([['go', 1000]]);
    expect(state).toMatchObject({ status: 'running', cueId: 'a', cueStartedAt: 1000, showStartedAt: 1000, seq: 1 });
  });

  it('advances, then refuses to run past the last cue', () => {
    const state = run([['go', 0], ['go', 10], ['go', 20]]);
    expect(state.cueId).toBe('c');
    const past = applyClock(state, { type: 'go', expectSeq: state.seq }, order, 30, by);
    expect(past).toMatchObject({ ok: false, error: 'at_end' });
  });

  it('applies two GOs issued against the same state only once', () => {
    const live = run([['go', 0]]);
    const first = applyClock(live, { type: 'go', expectSeq: live.seq }, order, 100, 'Caller A');
    expect(first.ok).toBe(true);
    // The second caller pressed GO on the same screen state a moment later.
    const second = applyClock(first.state, { type: 'go', expectSeq: live.seq }, order, 101, 'Caller B');
    expect(second).toMatchObject({ ok: false, error: 'stale' });
    expect(second.state.cueId).toBe('b');
  });

  it('holds and resumes without losing elapsed time', () => {
    const held = run([['go', 0], ['hold', 4000]]);
    expect(held.status).toBe('held');
    expect(cueElapsed(held, 999_999)).toBe(4000);
    const resumed = run([['go', 0], ['hold', 4000], ['resume', 10_000]]);
    expect(cueElapsed(resumed, 13_000)).toBe(7000);
    expect(cueRemaining(resumed, 5000, 13_000)).toBe(-2000);
  });

  it('jump in standby only arms the cue; GO fires it', () => {
    const armed = run([['jump', 0, 'b']]);
    expect(armed).toMatchObject({ status: 'standby', cueId: 'b', cueStartedAt: null });
    const live = run([['jump', 0, 'b'], ['go', 5]]);
    expect(live).toMatchObject({ status: 'running', cueId: 'b' });
  });

  it('goes back one cue and records history', () => {
    const state = run([['go', 0], ['go', 1000], ['back', 1500]]);
    expect(state.cueId).toBe('a');
    expect(state.history.map((h) => [h.cueId, h.startedAt, h.endedAt])).toEqual([
      ['a', 0, 1000],
      ['b', 1000, 1500],
      ['a', 1500, null],
    ]);
  });

  it('computes drift from finished cues and an overrunning live cue', () => {
    const planned = (id: string) => ({ a: 1000, b: 1000, c: 1000 })[id] ?? 0;
    const state = run([['go', 0], ['go', 1500]]); // a ran 500 ms long
    expect(showDrift(state, planned, 2000)).toBe(500);
    expect(showDrift(state, planned, 3000)).toBe(1000); // b now 500 over too
  });

  it('ends and resets', () => {
    const ended = run([['go', 0], ['end', 100]]);
    expect(ended.status).toBe('ended');
    expect(applyClock(ended, { type: 'go', expectSeq: ended.seq }, order, 200, by)).toMatchObject({ ok: false, error: 'ended' });
    const reset = applyClock(ended, { type: 'reset', expectSeq: ended.seq }, order, 300, by);
    expect(reset.ok && reset.state).toMatchObject({ status: 'standby', cueId: null, history: [], seq: ended.seq + 1 });
  });

  it('validates commands from the wire', () => {
    expect(isClockCommand({ type: 'go', expectSeq: 3 })).toBe(true);
    expect(isClockCommand({ type: 'jump', expectSeq: 3, cueId: 'x' })).toBe(true);
    expect(isClockCommand({ type: 'jump', expectSeq: 3 })).toBe(false);
    expect(isClockCommand({ type: 'go', expectSeq: 1.5 })).toBe(false);
    expect(isClockCommand({ type: 'explode', expectSeq: 1 })).toBe(false);
    expect(isClockCommand(null)).toBe(false);
  });
});
