import { useId, type DragEvent, type KeyboardEvent, type ReactNode } from 'react';
import { CUE_KINDS, DEPARTMENTS, type Cue, type CueFields, type CueKind, type Department } from '../../shared/rundown';
import { cueElapsed, type ShowState } from '../../shared/clock';
import { parseDuration } from '../../shared/timesync';
import { useTick } from '../hooks/useTick';
import type { Presence } from '../hooks/usePresence';
import type { CueRole } from '../model';
import { driftShort, formatDuration, formatTimeOfDay } from '../format';
import { InlineField } from './InlineField';
import { CollabTextarea } from './CollabTextarea';
import { DeptTag, KindMark, KIND_LABEL } from './KindMark';
import { PresenceDots } from './Presence';
import { Menu, type MenuEntry } from './Menu';
import { Icon } from './Icon';

export type RowActions = {
  update: (id: string, patch: Partial<Omit<CueFields, 'id' | 'order'>>) => void;
  insertAfter: (id: string | null, kind: CueKind, copyOf?: Cue) => void;
  move: (id: string, direction: -1 | 1) => void;
  remove: (id: string) => void;
  jump: (id: string) => void;
  focus: (id: string | null) => void;
};

export type DropPosition = 'before' | 'after';

type CueRowProps = {
  cue: Cue;
  role: CueRole;
  number: number | null;
  plannedStart: number;
  hasClockStart: boolean;
  lastRun: { startedAt: number; endedAt: number } | null;
  sectionMs: number;
  showActual: boolean;
  clock: ShowState;
  serverNow: () => number;
  editable: boolean;
  notesEditable: boolean;
  canCall: boolean;
  expanded: boolean;
  onToggle: () => void;
  people: Presence[];
  actions: RowActions;
  origin: object;
  isFirst: boolean;
  isLast: boolean;
  // Drag and drop
  dragArmed: boolean;
  dragging: boolean;
  drop: DropPosition | null;
  onArmDrag: (armed: boolean) => void;
  onDragStart: (event: DragEvent<HTMLLIElement>) => void;
  onDragOver: (event: DragEvent<HTMLLIElement>) => void;
  onDrop: (event: DragEvent<HTMLLIElement>) => void;
  onDragEnd: () => void;
};

const ROLE_BADGE: Record<Exclude<CueRole, null | 'done'>, { text: string; className: string }> = {
  live: { text: 'Live', className: 'badge badge--live' },
  held: { text: 'Hold', className: 'badge badge--live' },
  next: { text: 'Next', className: 'badge' },
  standby: { text: 'Standby', className: 'badge badge--ink' },
};

function LiveElapsed({ clock, planned, serverNow }: { clock: ShowState; planned: number; serverNow: () => number }) {
  useTick(clock.status === 'running');
  const elapsed = cueElapsed(clock, serverNow());
  const over = elapsed > planned;
  return (
    <span className={`t-mono${over ? ' t-error' : ''}`} title="Running time of the live cue">
      {formatDuration(elapsed)}
    </span>
  );
}

export function CueRow(props: CueRowProps) {
  const { cue, role, editable, notesEditable, canCall, expanded, actions, people } = props;
  const detailId = useId();
  const isHeader = cue.kind === 'header';
  const here = people.filter((p) => !p.isSelf && p.cueId === cue.id);
  const badge = role && role !== 'done' ? ROLE_BADGE[role] : null;

  const onKeyDown = (event: KeyboardEvent<HTMLLIElement>) => {
    if (!editable || !event.altKey) return;
    if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.preventDefault();
      actions.move(cue.id, event.key === 'ArrowUp' ? -1 : 1);
    }
  };

  const menu: MenuEntry[] = [];
  if (editable) {
    menu.push(
      { label: 'Add cue below', icon: 'plus', onSelect: () => actions.insertAfter(cue.id, 'cue') },
      { label: 'Add section below', icon: 'kindHeader', onSelect: () => actions.insertAfter(cue.id, 'header') },
      { label: 'Duplicate', icon: 'copy', onSelect: () => actions.insertAfter(cue.id, cue.kind, cue) },
      'separator',
      { label: 'Move up', icon: 'arrowUp', shortcut: 'Alt ↑', disabled: props.isFirst, onSelect: () => actions.move(cue.id, -1) },
      { label: 'Move down', icon: 'arrowDown', shortcut: 'Alt ↓', disabled: props.isLast, onSelect: () => actions.move(cue.id, 1) },
    );
  }
  if (canCall && !isHeader && props.clock.status !== 'ended') {
    if (menu.length) menu.push('separator');
    const standby = props.clock.status === 'standby';
    menu.push({
      label: standby ? 'Arm as first cue' : 'Go to this cue',
      icon: 'go',
      disabled: role === 'live' || role === 'standby',
      onSelect: () => actions.jump(cue.id),
    });
  }
  if (editable) {
    menu.push('separator', { label: 'Move to trash', icon: 'trash', danger: true, onSelect: () => actions.remove(cue.id) });
  }

  const classes = [
    'cue-row',
    isHeader ? 'cue-row--header' : '',
    role ? `is-${role}` : '',
    props.dragging ? 'is-dragging' : '',
    props.drop ? `is-drop-${props.drop}` : '',
    expanded ? 'is-expanded' : '',
  ]
    .filter(Boolean)
    .join(' ');

  const startText = props.hasClockStart
    ? formatTimeOfDay(props.plannedStart)
    : `+${formatDuration(props.plannedStart)}`;

  const handle = editable ? (
    <button
      type="button"
      className="cue-row__handle"
      aria-label={`Reorder ${cue.title || 'cue'}. Alt plus arrow keys move it.`}
      title="Drag to reorder"
      onPointerDown={() => props.onArmDrag(true)}
      onPointerUp={() => props.onArmDrag(false)}
      onKeyDown={(event) => {
        if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
          event.preventDefault();
          actions.move(cue.id, event.key === 'ArrowUp' ? -1 : 1);
        }
      }}
    >
      <Icon name="grip" size={16} />
    </button>
  ) : (
    <span className="cue-row__handle" aria-hidden="true" />
  );

  const actionsCell = (
    <div className="cue-row__actions">
      {!isHeader && (
        <button
          type="button"
          className="btn btn--ghost btn--icon cue-row__expand"
          aria-expanded={expanded}
          aria-controls={detailId}
          aria-label={expanded ? 'Hide script and notes' : 'Show script and notes'}
          title={expanded ? 'Hide script and notes' : 'Script and notes'}
          onClick={props.onToggle}
        >
          <Icon name="expand" />
        </button>
      )}
      {menu.length > 0 && <Menu label={`Actions for ${cue.title || KIND_LABEL[cue.kind].toLowerCase()}`} items={menu} />}
    </div>
  );

  const title = editable ? (
    <InlineField
      value={cue.title}
      label={isHeader ? 'Section name' : 'Cue title'}
      placeholder={isHeader ? 'Section name' : 'Untitled cue'}
      maxLength={160}
      className="inline-input--title"
      onCommit={(next) => actions.update(cue.id, { title: next.trim() })}
    />
  ) : (
    <span className="cue-row__text">{cue.title || <span className="t-faint">{isHeader ? 'Untitled section' : 'Untitled cue'}</span>}</span>
  );

  if (isHeader) {
    return (
      <li
        className={classes}
        data-cue-id={cue.id}
        draggable={props.dragArmed}
        onFocusCapture={() => actions.focus(cue.id)}
        onKeyDown={onKeyDown}
        onDragStart={props.onDragStart}
        onDragOver={props.onDragOver}
        onDrop={props.onDrop}
        onDragEnd={props.onDragEnd}
      >
        <div className="cue-row__main">
          {handle}
          <div className="cue-row__title">
            <span className="t-eyebrow">Section</span>
            {title}
          </div>
          <span className="cue-row__section-total t-mono" title="Planned length of this section">
            {formatDuration(props.sectionMs)}
          </span>
          <div className="cue-row__who">
            <PresenceDots people={here} />
          </div>
          {actionsCell}
        </div>
      </li>
    );
  }

  const planned = cue.durationMs;
  let actual: ReactNode = null;
  if (props.showActual) {
    if (role === 'live' || role === 'held') {
      actual = <LiveElapsed clock={props.clock} planned={planned} serverNow={props.serverNow} />;
    } else if (props.lastRun) {
      const ran = props.lastRun.endedAt - props.lastRun.startedAt;
      const drift = ran - planned;
      actual = (
        <span className="cue-row__actual-pair">
          <span className="t-mono">{formatDuration(ran)}</span>
          <span className={`t-mono cue-row__drift${drift >= 1000 ? ' t-error' : ''}`}>{driftShort(drift)}</span>
        </span>
      );
    } else {
      actual = <span className="t-faint" aria-label="Not run yet">—</span>;
    }
  }

  return (
    <li
      className={classes}
      data-cue-id={cue.id}
      draggable={props.dragArmed}
      onFocusCapture={() => actions.focus(cue.id)}
      onKeyDown={onKeyDown}
      onDragStart={props.onDragStart}
      onDragOver={props.onDragOver}
      onDrop={props.onDrop}
      onDragEnd={props.onDragEnd}
      aria-current={role === 'live' || role === 'held' ? 'step' : undefined}
    >
      <div className="cue-row__main">
        {handle}
        <span className="cue-row__num t-mono" aria-label={`Cue ${props.number ?? ''}`}>
          {String(props.number ?? '').padStart(2, '0')}
        </span>
        <div className="cue-row__kind">
          {editable ? (
            <label className="inline-select-wrap">
              <span className="visually-hidden">Kind</span>
              <KindMark kind={cue.kind} />
              <select
                className="inline-select inline-select--overlay"
                value={cue.kind}
                onChange={(event) => actions.update(cue.id, { kind: event.target.value as CueKind })}
              >
                {CUE_KINDS.map((k) => (
                  <option key={k} value={k}>
                    {KIND_LABEL[k]}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <KindMark kind={cue.kind} />
          )}
        </div>
        <div className="cue-row__title">
          {title}
          {badge && <span className={badge.className}>{badge.text}</span>}
        </div>
        <div className="cue-row__talent">
          {editable ? (
            <InlineField
              value={cue.talent}
              label="Talent"
              placeholder="Talent"
              maxLength={80}
              onCommit={(next) => actions.update(cue.id, { talent: next.trim().slice(0, 80) })}
            />
          ) : (
            <span className="cue-row__text t-muted">{cue.talent}</span>
          )}
        </div>
        <div className="cue-row__dept">
          {editable ? (
            <label className="inline-select-wrap">
              <span className="visually-hidden">Department</span>
              <select
                className="inline-select inline-select--dept"
                value={cue.dept}
                onChange={(event) => actions.update(cue.id, { dept: event.target.value as Department })}
              >
                {DEPARTMENTS.map((d) => (
                  <option key={d || 'none'} value={d}>
                    {d || '—'}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <DeptTag dept={cue.dept} />
          )}
        </div>
        <div className="cue-row__dur">
          {editable ? (
            <InlineField
              value={formatDuration(planned)}
              label="Planned duration"
              inputMode="text"
              className="inline-input--mono"
              onCommit={(next) => {
                const ms = parseDuration(next);
                if (ms === null) return false;
                actions.update(cue.id, { durationMs: ms });
              }}
            />
          ) : (
            <span className="t-mono">{formatDuration(planned)}</span>
          )}
        </div>
        <span className="cue-row__start t-mono t-muted" title="Planned start">
          {startText}
        </span>
        {props.showActual && <div className="cue-row__actual">{actual}</div>}
        <div className="cue-row__who">
          <PresenceDots people={here} />
        </div>
        {actionsCell}
      </div>
      {expanded && (
        <div className="cue-row__detail" id={detailId}>
          <CollabTextarea
            text={cue.script}
            origin={props.origin}
            label="Script"
            readOnly={!editable}
            placeholder="What's said or shown. Everyone with the link sees this."
          />
          <CollabTextarea
            text={cue.notes}
            origin={props.origin}
            label="Calling notes"
            readOnly={!notesEditable}
            placeholder="Standbys, warnings, reminders for the caller."
            hint={notesEditable && !editable ? 'Show callers can edit notes.' : undefined}
          />
        </div>
      )}
    </li>
  );
}
