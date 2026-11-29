import { useSyncExternalStore, type AnchorHTMLAttributes, type MouseEvent } from 'react';

export type Route =
  | { name: 'landing' }
  | { name: 'pricing' }
  | { name: 'terms' }
  | { name: 'privacy' }
  | { name: 'refunds' }
  | { name: 'dashboard' }
  | { name: 'show'; id: string }
  | { name: 'timer'; id: string }
  | { name: 'crew'; id: string }
  | { name: 'report'; id: string }
  | { name: 'notFound' };

const STATIC: Record<string, Route> = {
  '/': { name: 'landing' },
  '/pricing': { name: 'pricing' },
  '/terms': { name: 'terms' },
  '/privacy': { name: 'privacy' },
  '/refunds': { name: 'refunds' },
  '/app': { name: 'dashboard' },
};

export function matchRoute(pathname: string): Route {
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
  const fixed = STATIC[path];
  if (fixed) return fixed;
  const show = /^\/s\/([A-Za-z0-9_-]{1,64})(?:\/(timer|crew|report))?$/.exec(path);
  if (show?.[1]) {
    const id = show[1];
    switch (show[2]) {
      case 'timer':
        return { name: 'timer', id };
      case 'crew':
        return { name: 'crew', id };
      case 'report':
        return { name: 'report', id };
      default:
        return { name: 'show', id };
    }
  }
  return { name: 'notFound' };
}

const NAVIGATE_EVENT = 'standby:navigate';

function subscribe(onChange: () => void) {
  window.addEventListener('popstate', onChange);
  window.addEventListener(NAVIGATE_EVENT, onChange);
  return () => {
    window.removeEventListener('popstate', onChange);
    window.removeEventListener(NAVIGATE_EVENT, onChange);
  };
}

const getPath = () => window.location.pathname;

export function usePathname() {
  return useSyncExternalStore(subscribe, getPath, () => '/');
}

export function navigate(to: string, { replace = false }: { replace?: boolean } = {}) {
  const url = new URL(to, window.location.href);
  const samePath = url.pathname === window.location.pathname && url.search === window.location.search;
  if (replace) window.history.replaceState(null, '', url);
  else window.history.pushState(null, '', url);
  window.dispatchEvent(new Event(NAVIGATE_EVENT));
  if (url.hash && url.hash.length > 1 && !url.hash.startsWith('#t=')) {
    requestAnimationFrame(() => document.getElementById(url.hash.slice(1))?.scrollIntoView());
  } else if (!samePath) {
    window.scrollTo(0, 0);
  }
}

type LinkProps = AnchorHTMLAttributes<HTMLAnchorElement> & { href: string };

/** An anchor that navigates in-app for same-origin links and plain clicks. */
export function Link({ href, onClick, target, ...rest }: LinkProps) {
  const handle = (event: MouseEvent<HTMLAnchorElement>) => {
    onClick?.(event);
    if (event.defaultPrevented) return;
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    if (target && target !== '_self') return;
    const url = new URL(href, window.location.href);
    if (url.origin !== window.location.origin) return;
    if (url.pathname.startsWith('/api/')) return;
    event.preventDefault();
    navigate(url.pathname + url.search + url.hash);
  };
  return <a href={href} target={target} onClick={handle} {...rest} />;
}
