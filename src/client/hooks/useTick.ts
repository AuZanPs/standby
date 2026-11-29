import { useSyncExternalStore } from 'react';

/**
 * One shared animation-frame loop for every countdown on the page. It
 * notifies at about ten frames a second, which is smooth for a seconds
 * display and cheap on an old stage laptop. The browser pauses it in
 * background tabs; time is always read fresh, so nothing drifts.
 */
const INTERVAL_MS = 100;
const listeners = new Set<() => void>();
let frame = 0;
let handle: number | null = null;
let last = 0;

function loop(time: number) {
  if (time - last >= INTERVAL_MS) {
    last = time;
    frame++;
    for (const listener of listeners) listener();
  }
  handle = requestAnimationFrame(loop);
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (handle === null) handle = requestAnimationFrame(loop);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && handle !== null) {
      cancelAnimationFrame(handle);
      handle = null;
    }
  };
}

/** Re-render about ten times a second. Returns a frame counter. */
export function useTick(enabled = true): number {
  return useSyncExternalStore(enabled ? subscribe : noopSubscribe, () => (enabled ? frame : 0));
}

const noopSubscribe = () => () => {};
