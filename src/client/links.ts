import * as storage from './storage';

export type ShowView = 'timer' | 'crew' | 'report';

/** A show link. The token rides in the fragment, so it never reaches a server log. */
export function showLink(showId: string, token: string, view?: ShowView): string {
  const path = `/s/${encodeURIComponent(showId)}${view ? `/${view}` : ''}`;
  return `${window.location.origin}${path}#t=${encodeURIComponent(token)}`;
}

export const showPath = (showId: string, view?: ShowView) =>
  `/s/${encodeURIComponent(showId)}${view ? `/${view}` : ''}`;

/**
 * Pick up a token from `#t=` if the link carried one, store it, and strip
 * it from the address bar. Otherwise use the token this device already has.
 */
export function resolveShowToken(showId: string, view?: ShowView): string | null {
  const match = /(?:^#|&)t=([^&]+)/.exec(window.location.hash);
  if (match?.[1]) {
    let token: string;
    try {
      token = decodeURIComponent(match[1]);
    } catch {
      token = match[1];
    }
    storage.setShowToken(showId, token, view);
    const clean = window.location.pathname + window.location.search;
    window.history.replaceState(window.history.state, '', clean);
    return token;
  }
  return storage.getShowToken(showId, view);
}
