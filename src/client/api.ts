import type { Role, InviteRole } from '../shared/roles';
import type { Plan } from '../shared/plans';
import type { CueKind } from '../shared/rundown';
import * as storage from './storage';

/** A failed request, with the HTTP status and the server's error code if it sent one. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
  /** The request never reached the server. */
  get isNetwork() {
    return this.status === 0;
  }
}

type RequestOptions = { method?: 'GET' | 'POST'; token?: string | null; body?: unknown; signal?: AbortSignal };

async function request<T>(path: string, { method = 'GET', token, body, signal }: RequestOptions = {}): Promise<T> {
  const headers: Record<string, string> = { accept: 'application/json' };
  if (token) headers.authorization = `Bearer ${token}`;
  if (body !== undefined) headers['content-type'] = 'application/json';
  let response: Response;
  try {
    response = await fetch(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal });
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error;
    throw new ApiError(0, 'network', 'Could not reach Standby. Check your connection and try again.');
  }
  let data: unknown = null;
  const text = await response.text();
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }
  if (!response.ok) {
    const code =
      data && typeof data === 'object' && typeof (data as { error?: unknown }).error === 'string'
        ? (data as { error: string }).error
        : `http_${response.status}`;
    throw new ApiError(response.status, code, describe(response.status, code));
  }
  return data as T;
}

function describe(status: number, code: string): string {
  if (code === 'show_limit') return 'Your plan has reached its show limit.';
  if (code === 'billing_not_configured') return "Checkout isn't set up on this deployment yet.";
  if (status === 401) return 'This link is no longer valid.';
  if (status === 403) return "This link doesn't have access to that.";
  if (status === 404) return "We couldn't find that show.";
  if (status === 429) return 'Too many requests. Wait a moment and try again.';
  if (status >= 500) return 'Standby had a problem on its side. Try again in a moment.';
  return 'Something went wrong. Try again.';
}

// ─── types ──────────────────────────────────────────────────────────

export type WorkspaceInfo = {
  id: string;
  plan: Plan;
  planEndsAt: number | null;
  limits: { devices: number; editors: number; shows: number };
  shows: { id: string; title: string; createdAt: number }[];
};

export type ShowInfo = { id: string; title: string; role: Role; workspaceId: string };

export type ReportRow = {
  cueId: string;
  title: string;
  kind: CueKind;
  plannedMs: number;
  actualMs: number | null;
  startedAt: number | null;
  driftMs: number | null;
};

export type ShowReport = {
  title: string;
  startedAt: number | null;
  endedAt: number | null;
  rows: ReportRow[];
  totalPlannedMs: number;
  totalActualMs: number;
  driftMs: number;
};

// ─── endpoints ──────────────────────────────────────────────────────

export const createWorkspace = () => request<{ workspaceId: string; token: string }>('/api/workspaces', { method: 'POST' });

export const getWorkspace = (token: string, signal?: AbortSignal) =>
  request<WorkspaceInfo>('/api/workspaces/me', { token, signal });

export const createShow = (workspaceToken: string, title: string) =>
  request<{ showId: string; ownerToken: string }>('/api/shows', { method: 'POST', token: workspaceToken, body: { title } });

export const getShow = (showId: string, token: string, signal?: AbortSignal) =>
  request<ShowInfo>(`/api/shows/${encodeURIComponent(showId)}`, { token, signal });

export const createInvite = (showId: string, ownerToken: string, role: InviteRole) =>
  request<{ role: InviteRole; token: string }>(`/api/shows/${encodeURIComponent(showId)}/invites`, {
    method: 'POST',
    token: ownerToken,
    body: { role },
  });

export const revokeInvites = (showId: string, ownerToken: string, role: InviteRole) =>
  request<{ role: InviteRole; version: number }>(
    `/api/shows/${encodeURIComponent(showId)}/invites/${encodeURIComponent(role)}/revoke`,
    { method: 'POST', token: ownerToken },
  );

export const getReport = (showId: string, token: string, signal?: AbortSignal) =>
  request<ShowReport>(`/api/shows/${encodeURIComponent(showId)}/report`, { token, signal });

export const startCheckout = (workspaceToken: string, plan: Exclude<Plan, 'free'>) =>
  request<{ url: string }>('/api/billing/checkout', { method: 'POST', token: workspaceToken, body: { plan } });

// ─── flows ──────────────────────────────────────────────────────────

/** The workspace this browser owns, created the first time it is needed. */
export async function ensureWorkspace(): Promise<storage.StoredWorkspace> {
  const existing = storage.getWorkspace();
  if (existing) return existing;
  const created = await createWorkspace();
  const ws = { id: created.workspaceId, token: created.token };
  storage.setWorkspace(ws);
  return ws;
}

/** Create a show in this browser's workspace and keep its owner link. */
export async function startShow(title: string): Promise<{ showId: string; token: string }> {
  const ws = await ensureWorkspace();
  const { showId, ownerToken } = await createShow(ws.token, title.trim() || 'Untitled show');
  storage.setShowToken(showId, ownerToken);
  return { showId, token: ownerToken };
}

/** Send the browser to checkout for a plan. Resolves only if it could not. */
export async function goToCheckout(plan: Exclude<Plan, 'free'>): Promise<void> {
  const ws = await ensureWorkspace();
  const { url } = await startCheckout(ws.token, plan);
  const target = new URL(url, window.location.href);
  if (target.protocol !== 'https:' && target.origin !== window.location.origin) {
    throw new ApiError(0, 'bad_checkout_url', 'Checkout returned an address we could not open.');
  }
  window.location.assign(target.toString());
}
