import { useEffect, useState } from 'react';
import type { Awareness } from 'y-protocols/awareness';
import { isRole, type Role } from '../../shared/roles';

export type PresenceUser = { name: string; color: string; role: Role };
export type LocalPresence = { user: PresenceUser; cueId: string | null; ready: boolean };

export type Presence = {
  clientId: number;
  isSelf: boolean;
  name: string;
  color: string;
  role: Role;
  cueId: string | null;
  ready: boolean;
};

/** Muted, desaturated colours; each passes 4.5:1 against white initials. */
export const PRESENCE_COLORS = ['#4e5d7d', '#5a6e4f', '#82593f', '#6b5a85', '#3f716d', '#7a6a3c', '#85546a', '#56636f'] as const;

export function colorFor(seed: string): string {
  let hash = 0;
  for (let i = 0; i < seed.length; i++) hash = (hash * 31 + seed.charCodeAt(i)) | 0;
  return PRESENCE_COLORS[Math.abs(hash) % PRESENCE_COLORS.length]!;
}

function parse(clientId: number, raw: unknown, self: number): Presence | null {
  if (!raw || typeof raw !== 'object') return null;
  const state = raw as { user?: unknown; cueId?: unknown; ready?: unknown };
  const user = state.user as { name?: unknown; color?: unknown; role?: unknown } | undefined;
  if (!user || typeof user.name !== 'string') return null;
  const color = typeof user.color === 'string' && /^#[0-9a-f]{6}$/i.test(user.color) ? user.color : colorFor(user.name);
  return {
    clientId,
    isSelf: clientId === self,
    name: user.name.slice(0, 40) || 'Guest',
    color,
    role: isRole(user.role) ? user.role : 'crew',
    cueId: typeof state.cueId === 'string' ? state.cueId : null,
    ready: state.ready === true,
  };
}

function read(awareness: Awareness): Presence[] {
  const out: Presence[] = [];
  awareness.getStates().forEach((raw, clientId) => {
    const p = parse(clientId, raw, awareness.clientID);
    if (p) out.push(p);
  });
  return out.sort((a, b) => (a.isSelf === b.isSelf ? a.name.localeCompare(b.name) : a.isSelf ? -1 : 1));
}

/** Everyone on the show right now, this device first. */
export function usePresence(awareness: Awareness | null): Presence[] {
  const [list, setList] = useState<Presence[]>(() => (awareness ? read(awareness) : []));
  useEffect(() => {
    if (!awareness) return;
    const update = () => setList(read(awareness));
    awareness.on('change', update);
    update();
    return () => awareness.off('change', update);
  }, [awareness]);
  return list;
}

export const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]!.toUpperCase())
    .join('') || '?';
