import { useCallback, useSyncExternalStore } from 'react';
import * as storage from '../storage';

const EVENT = 'standby:mode';

const current = (): storage.Mode => (document.documentElement.dataset.mode === 'dark' ? 'dark' : 'light');

function subscribe(onChange: () => void) {
  window.addEventListener(EVENT, onChange);
  return () => window.removeEventListener(EVENT, onChange);
}

export function applyMode(mode: storage.Mode) {
  document.documentElement.dataset.mode = mode;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', mode === 'dark' ? '#111316' : '#ffffff');
  window.dispatchEvent(new Event(EVENT));
}

export function useMode() {
  const mode = useSyncExternalStore(subscribe, current, () => 'light' as const);
  const toggle = useCallback(() => {
    const next = current() === 'dark' ? 'light' : 'dark';
    storage.setMode(next);
    applyMode(next);
  }, []);
  return { mode, toggle };
}
