/**
 * localStorage, wrapped. Private windows, blocked site data and embedded
 * previews can all make storage throw or come back empty, so every access
 * goes through here and the app keeps working without it.
 */

const KEYS = {
  workspace: 'standby.workspace',
  tokens: 'standby.tokens',
  name: 'standby.name',
  mode: 'standby.mode',
  dept: 'standby.dept',
  roles: 'standby.roles',
} as const;

function read(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string | null) {
  try {
    if (value === null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, value);
  } catch {
    // Storage unavailable: the value lives for this page only.
  }
}

function readJson<T>(key: string, guard: (value: unknown) => value is T): T | null {
  const raw = read(key);
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return guard(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

// ─── workspace ──────────────────────────────────────────────────────

export type StoredWorkspace = { id: string; token: string };

const isWorkspace = (v: unknown): v is StoredWorkspace =>
  !!v && typeof v === 'object' && typeof (v as StoredWorkspace).id === 'string' && typeof (v as StoredWorkspace).token === 'string';

export const getWorkspace = () => readJson(KEYS.workspace, isWorkspace);
export const setWorkspace = (ws: StoredWorkspace | null) => write(KEYS.workspace, ws ? JSON.stringify(ws) : null);

// ─── show tokens ────────────────────────────────────────────────────

type TokenMap = Record<string, string>;
const isTokenMap = (v: unknown): v is TokenMap =>
  !!v && typeof v === 'object' && !Array.isArray(v) && Object.values(v).every((t) => typeof t === 'string');

const readTokens = (): TokenMap => readJson(KEYS.tokens, isTokenMap) ?? {};

/**
 * A device can hold more than one link for the same show: the producer's
 * own link, and a stage-timer link opened on the same laptop to test it.
 * The main link is keyed by show id; links opened on a sub-view are also
 * kept under `id/view`, so opening a timer link never replaces an owner's
 * token.
 */
export function getShowToken(showId: string, view?: string): string | null {
  const tokens = readTokens();
  if (view) return tokens[`${showId}/${view}`] ?? tokens[showId] ?? null;
  return tokens[showId] ?? null;
}

export function setShowToken(showId: string, token: string, view?: string) {
  const tokens = readTokens();
  if (view) {
    tokens[`${showId}/${view}`] = token;
    if (!tokens[showId]) tokens[showId] = token;
  } else {
    tokens[showId] = token;
  }
  write(KEYS.tokens, JSON.stringify(tokens));
}

export function forgetShowToken(showId: string, view?: string) {
  const tokens = readTokens();
  delete tokens[view ? `${showId}/${view}` : showId];
  write(KEYS.tokens, JSON.stringify(tokens));
}

// ─── preferences ────────────────────────────────────────────────────

export const getName = () => read(KEYS.name)?.trim() || null;
export const setName = (name: string) => write(KEYS.name, name.trim().slice(0, 40));

export type Mode = 'light' | 'dark';
export const getMode = (): Mode | null => {
  const m = read(KEYS.mode);
  return m === 'light' || m === 'dark' ? m : null;
};
export const setMode = (mode: Mode) => write(KEYS.mode, mode);

export const getDept = () => read(KEYS.dept) ?? '';
export const setDept = (dept: string) => write(KEYS.dept, dept);

// ─── last known role per show, so an offline reload can still edit ──

export function getKnownRole(showId: string): string | null {
  return readJson(KEYS.roles, isTokenMap)?.[showId] ?? null;
}

export function setKnownRole(showId: string, role: string) {
  const roles = readJson(KEYS.roles, isTokenMap) ?? {};
  if (roles[showId] === role) return;
  roles[showId] = role;
  write(KEYS.roles, JSON.stringify(roles));
}
