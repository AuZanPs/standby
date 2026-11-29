import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { ShowConnection, ConnectionSnapshot } from '../sync/connection';
import { useConnectionState, useShowConnection } from '../hooks/useConnection';
import { colorFor, type LocalPresence } from '../hooks/usePresence';
import { resolveShowToken, type ShowView } from '../links';
import { hasPresence, isRole, type Role } from '../../shared/roles';
import * as storage from '../storage';
import { Link } from '../router';
import { Notice } from './Notice';
import { Dialog } from './Dialog';

export type ShowContext = {
  showId: string;
  token: string;
  connection: ShowConnection;
  snapshot: ConnectionSnapshot;
  /** Role from the server, or the last one this device saw while offline. */
  role: Role | null;
  name: string;
  setName: (name: string) => void;
};

type GateProps = {
  showId: string;
  view?: ShowView;
  /** Ask for a display name and join presence (not for the stage timer). */
  presence?: boolean;
  children: (ctx: ShowContext) => ReactNode;
};

export function ShowGate({ showId, view, presence = true, children }: GateProps) {
  const [token] = useState(() => resolveShowToken(showId, view));
  const connection = useShowConnection(showId, token);

  if (!token) {
    return (
      <Notice eyebrow="No link on this device" title="Ask the producer for a link">
        <p>
          Shows in Standby open from a link the producer shares. Each link carries its own role, so the person who
          sent it decides what you can see and change.
        </p>
        <p>Open the link they sent you on this device and the show will appear here.</p>
      </Notice>
    );
  }
  if (!connection) return <ShowLoading />;
  return (
    <Connected showId={showId} token={token} connection={connection} presence={presence}>
      {children}
    </Connected>
  );
}

function randomGuest() {
  return `Guest ${Math.floor(10 + Math.random() * 90)}`;
}

function Connected({
  showId,
  token,
  connection,
  presence,
  children,
}: {
  showId: string;
  token: string;
  connection: ShowConnection;
  presence: boolean;
  children: (ctx: ShowContext) => ReactNode;
}) {
  const snapshot = useConnectionState(connection);
  const [name, setNameState] = useState(() => storage.getName());
  const [fallbackName] = useState(randomGuest);
  const known = storage.getKnownRole(showId);
  const role: Role | null = snapshot.role ?? (isRole(known) ? known : null);

  useEffect(() => {
    if (snapshot.role) storage.setKnownRole(showId, snapshot.role);
  }, [showId, snapshot.role]);

  const displayName = name ?? fallbackName;
  const wantsPresence = presence && role !== null && hasPresence(role);

  // Join presence once the role is known; keep the name and role current.
  useEffect(() => {
    if (!wantsPresence || !role) return;
    const awareness = connection.awareness;
    const prev = awareness.getLocalState() as Partial<LocalPresence> | null;
    const next: LocalPresence = {
      user: { name: displayName, color: colorFor(displayName), role },
      cueId: prev?.cueId ?? null,
      ready: prev?.ready ?? false,
    };
    awareness.setLocalState(next);
  }, [connection, wantsPresence, role, displayName]);

  const setName = useCallback(
    (next: string) => {
      const clean = next.trim().slice(0, 40) || fallbackName;
      storage.setName(clean);
      setNameState(clean);
    },
    [fallbackName],
  );

  const ctx = useMemo<ShowContext>(
    () => ({ showId, token, connection, snapshot, role, name: displayName, setName }),
    [showId, token, connection, snapshot, role, displayName, setName],
  );

  if (snapshot.status === 'revoked') {
    return (
      <Notice
        eyebrow="Link revoked"
        title="This link was switched off"
        actions={
          <Link className="btn btn--secondary btn--pill" href="/">
            Go to Standby
          </Link>
        }
      >
        <p>The producer revoked the link this device used. Ask them for a new one; your rundown copy is still on this device.</p>
      </Notice>
    );
  }
  if (snapshot.status === 'full') {
    return (
      <Notice
        eyebrow="Show is full"
        title="Every seat on this show is taken"
        actions={
          <button type="button" className="btn btn--primary btn--pill" onClick={() => window.location.reload()}>
            Try again
          </button>
        }
      >
        <p>
          This show is at its device limit
          {snapshot.limits ? ` of ${snapshot.limits.devices} devices` : ''}. Close Standby on a device that no longer
          needs it, or ask the producer to upgrade the plan.
        </p>
      </Notice>
    );
  }
  if (snapshot.status === 'denied') {
    return (
      <Notice
        eyebrow="Link not valid"
        title="This link doesn't open a show"
        actions={
          <Link className="btn btn--secondary btn--pill" href="/">
            Go to Standby
          </Link>
        }
      >
        <p>The link may be incomplete, expired, or for a show that was deleted. Ask the producer to send it again.</p>
      </Notice>
    );
  }

  return (
    <>
      {children(ctx)}
      {wantsPresence && name === null && <NamePrompt initial={fallbackName} onSave={setName} />}
    </>
  );
}

export function NamePrompt({ initial, onSave, onClose }: { initial: string; onSave: (name: string) => void; onClose?: () => void }) {
  const [value, setValue] = useState(initial);
  return (
    <Dialog
      open
      required={!onClose}
      onClose={onClose ?? (() => onSave(initial))}
      title={onClose ? 'Change your name' : 'What should the crew call you?'}
      description="Your name shows next to the cue you're looking at and in the standing-by count. It stays on this device."
    >
      <form
        style={{ display: 'grid', gap: 'var(--s3)' }}
        onSubmit={(event) => {
          event.preventDefault();
          onSave(value);
          onClose?.();
        }}
      >
        <div className="field">
          <label className="field__label" htmlFor="display-name">
            Display name
          </label>
          <input
            id="display-name"
            className="input"
            value={value}
            maxLength={40}
            autoFocus
            autoComplete="nickname"
            onChange={(event) => setValue(event.target.value)}
          />
        </div>
        <div style={{ display: 'flex', gap: 'var(--s2)', justifyContent: 'flex-end' }}>
          {!onClose && (
            <button type="button" className="btn btn--ghost" onClick={() => onSave(initial)}>
              Use {initial}
            </button>
          )}
          <button type="submit" className="btn btn--primary">
            Save name
          </button>
        </div>
      </form>
    </Dialog>
  );
}

export function ShowLoading({ label = 'Opening the show' }: { label?: string }) {
  return (
    <main className="notice" id="main" aria-busy="true">
      <div className="notice__inner" style={{ justifyItems: 'center', textAlign: 'center' }}>
        <span className="spinner" aria-hidden="true" />
        <p className="t-small t-muted">{label}</p>
      </div>
    </main>
  );
}
