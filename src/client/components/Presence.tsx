import { initials, type Presence } from '../hooks/usePresence';
import { ROLE_LABEL } from '../../shared/roles';

export function Avatar({ person, size }: { person: Pick<Presence, 'name' | 'color' | 'ready'>; size?: number }) {
  return (
    <span
      className={`avatar${person.ready ? ' avatar--ready' : ''}`}
      style={{ background: person.color, ...(size ? { width: size, height: size } : {}) }}
      aria-hidden="true"
    >
      {initials(person.name)}
    </span>
  );
}

/** The stack of faces in the top bar. Clicking it opens the people list. */
export function PresenceStack({ people, onClick }: { people: Presence[]; onClick?: () => void }) {
  const shown = people.slice(0, 4);
  const extra = people.length - shown.length;
  const label = `${people.length} ${people.length === 1 ? 'person' : 'people'} on this show: ${people
    .map((p) => `${p.name}${p.isSelf ? ' (you)' : ''}, ${ROLE_LABEL[p.role]}`)
    .join('; ')}`;
  return (
    <button type="button" className="avatars" onClick={onClick} aria-label={label} title={label}>
      <span className="avatars__stack">
        {shown.map((p) => (
          <Avatar key={p.clientId} person={p} />
        ))}
        {extra > 0 && <span className="avatar avatar--more">+{extra}</span>}
      </span>
      <span className="avatars__count">{people.length}</span>
    </button>
  );
}

/** Small dots on a rundown row for everyone else looking at it. */
export function PresenceDots({ people }: { people: Presence[] }) {
  if (people.length === 0) return null;
  return (
    <span className="presence-dots" aria-label={`Here: ${people.map((p) => p.name).join(', ')}`} role="img">
      {people.slice(0, 3).map((p) => (
        <span key={p.clientId} className="presence-dots__dot" style={{ background: p.color }} title={p.name} />
      ))}
      {people.length > 3 && <span className="presence-dots__more">+{people.length - 3}</span>}
    </span>
  );
}
