import { useState } from 'react';
import type * as Y from 'yjs';
import { restoreCue, setMeta, type Cue, type ShowMeta } from '../../shared/rundown';
import { ROLE_LABEL } from '../../shared/roles';
import type { Presence } from '../hooks/usePresence';
import { formatDuration, parseTimeOfDay } from '../format';
import { Dialog } from './Dialog';
import { Avatar } from './Presence';
import { KindMark } from './KindMark';
import { Icon } from './Icon';

export function TrashDialog({
  open,
  onClose,
  trash,
  doc,
  origin,
}: {
  open: boolean;
  onClose: () => void;
  trash: Cue[];
  doc: Y.Doc;
  origin: object;
}) {
  return (
    <Dialog
      open={open}
      onClose={onClose}
      variant="sheet"
      title="Trash"
      description="Deleted cues stay here with everything in them, including edits someone made after the delete. Restore puts a cue back where it was."
    >
      {trash.length === 0 ? (
        <div className="empty">
          <p className="empty__title">Nothing in the trash</p>
          <p className="empty__body">Cues you delete land here, so a mistake during a show is one click to undo.</p>
        </div>
      ) : (
        <ul className="trash" role="list">
          {trash.map((cue) => (
            <li key={cue.id} className="trash__item">
              <KindMark kind={cue.kind} />
              <div className="trash__text">
                <p className="t-label">{cue.title || 'Untitled'}</p>
                <p className="t-small t-faint">
                  {cue.kind !== 'header' && <span className="t-mono">{formatDuration(cue.durationMs)} · </span>}
                  deleted {cue.deletedAt ? new Date(cue.deletedAt).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }) : ''}
                </p>
              </div>
              <button type="button" className="btn btn--secondary" onClick={() => restoreCue(doc, cue.id, origin)}>
                <Icon name="restore" /> Restore
              </button>
            </li>
          ))}
        </ul>
      )}
    </Dialog>
  );
}

export function PeopleDialog({
  open,
  onClose,
  people,
  onRename,
}: {
  open: boolean;
  onClose: () => void;
  people: Presence[];
  onRename: () => void;
}) {
  return (
    <Dialog open={open} onClose={onClose} title="On this show" description="Everyone with the show open right now. Viewer screens, like the stage timer, aren't listed.">
      <ul className="people" role="list">
        {people.map((p) => (
          <li key={p.clientId} className="people__item">
            <Avatar person={p} />
            <div style={{ flex: 1, minWidth: 0 }}>
              <p className="t-label">
                {p.name}
                {p.isSelf && <span className="t-faint"> (you)</span>}
              </p>
              <p className="t-small t-muted">{ROLE_LABEL[p.role]}</p>
            </div>
            {p.role === 'crew' && (
              <span className={`badge${p.ready ? ' badge--live' : ''}`}>{p.ready ? 'Standing by' : 'Not ready'}</span>
            )}
            {p.isSelf && (
              <button type="button" className="btn btn--ghost" onClick={onRename}>
                Rename
              </button>
            )}
          </li>
        ))}
      </ul>
    </Dialog>
  );
}

export function DetailsDialog({
  open,
  onClose,
  meta,
  doc,
  origin,
}: {
  open: boolean;
  onClose: () => void;
  meta: ShowMeta;
  doc: Y.Doc;
  origin: object;
}) {
  return (
    <Dialog open={open} onClose={onClose} title="Show details" description="These appear at the top of the rundown and on the show report.">
      {open && <DetailsForm meta={meta} doc={doc} origin={origin} onDone={onClose} />}
    </Dialog>
  );
}

function DetailsForm({ meta, doc, origin, onDone }: { meta: ShowMeta; doc: Y.Doc; origin: object; onDone: () => void }) {
  const [draft, setDraft] = useState(meta);
  const [startError, setStartError] = useState<string | null>(null);
  const set = (key: keyof ShowMeta) => (event: React.ChangeEvent<HTMLInputElement>) =>
    setDraft((d) => ({ ...d, [key]: event.target.value }));
  return (
    <form
      style={{ display: 'grid', gap: 'var(--s3)' }}
      onSubmit={(event) => {
        event.preventDefault();
        const start = draft.plannedStart.trim();
        if (start && parseTimeOfDay(start) === null) {
          setStartError('Use a time like 19:30 or 7:30 pm.');
          return;
        }
        setMeta(doc, { ...draft, title: draft.title.trim() || 'Untitled show', plannedStart: start }, origin);
        onDone();
      }}
    >
      <div className="field">
        <label className="field__label" htmlFor="meta-title">
          Show title
        </label>
        <input id="meta-title" className="input" value={draft.title} maxLength={160} onChange={set('title')} />
      </div>
      <div className="details-grid">
        <div className="field">
          <label className="field__label" htmlFor="meta-venue">
            Venue
          </label>
          <input id="meta-venue" className="input" value={draft.venue} maxLength={160} onChange={set('venue')} placeholder="Main hall" />
        </div>
        <div className="field">
          <label className="field__label" htmlFor="meta-date">
            Date
          </label>
          <input id="meta-date" className="input" type="date" value={draft.date} onChange={set('date')} />
        </div>
      </div>
      <div className="field">
        <label className="field__label" htmlFor="meta-start">
          Planned start
        </label>
        <input
          id="meta-start"
          className="input input--mono"
          value={draft.plannedStart}
          onChange={(e) => {
            setStartError(null);
            set('plannedStart')(e);
          }}
          placeholder="19:30"
          aria-invalid={startError ? true : undefined}
          aria-describedby="meta-start-hint"
        />
        <span id="meta-start-hint" className={startError ? 'field__error' : 'field__hint'}>
          {startError ?? 'Each cue’s planned start is worked out from this and the lengths above it.'}
        </span>
      </div>
      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 'var(--s2)' }}>
        <button type="submit" className="btn btn--primary">
          Save details
        </button>
      </div>
    </form>
  );
}
