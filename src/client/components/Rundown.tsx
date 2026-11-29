import { useCallback, useEffect, useRef, useState, type DragEvent } from 'react';
import type * as Y from 'yjs';
import { deleteCue, insertCue, moveCue, restoreCue, updateCue, type Cue, type CueKind } from '../../shared/rundown';
import type { ShowState } from '../../shared/clock';
import type { ConnectionStatus } from '../sync/connection';
import type { Presence } from '../hooks/usePresence';
import type { ShowModel } from '../model';
import { CueRow, type DropPosition, type RowActions } from './CueRow';
import { useToast } from './Toast';
import { Icon } from './Icon';

type RundownProps = {
  doc: Y.Doc;
  origin: object;
  cues: Cue[];
  model: ShowModel;
  clock: ShowState;
  serverNow: () => number;
  editable: boolean;
  notesEditable: boolean;
  canCall: boolean;
  people: Presence[];
  status: ConnectionStatus;
  localReady: boolean;
  onJump: (cueId: string) => void;
  onFocusCue: (cueId: string | null) => void;
};

export function Rundown(props: RundownProps) {
  const { doc, origin, cues, model, editable } = props;
  const toast = useToast();
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [armed, setArmed] = useState<string | null>(null);
  const [dragId, setDragId] = useState<string | null>(null);
  const [drop, setDrop] = useState<{ id: string; position: DropPosition } | null>(null);
  const focusAfterRender = useRef<string | null>(null);

  // After adding a cue, put the caret in its title.
  useEffect(() => {
    const id = focusAfterRender.current;
    if (!id) return;
    const input = document.querySelector<HTMLInputElement>(`[data-cue-id="${CSS.escape(id)}"] .cue-row__title input`);
    if (input) {
      focusAfterRender.current = null;
      input.focus();
    }
  });

  const toggle = useCallback((id: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const actions: RowActions = {
    update: (id, patch) => updateCue(doc, id, patch, origin),
    insertAfter: (afterId, kind: CueKind, copyOf) => {
      const id = insertCue(
        doc,
        copyOf
          ? {
              kind: copyOf.kind,
              title: copyOf.title ? `${copyOf.title} (copy)` : '',
              durationMs: copyOf.durationMs,
              dept: copyOf.dept,
              talent: copyOf.talent,
              script: copyOf.script?.toString() ?? '',
              notes: copyOf.notes?.toString() ?? '',
            }
          : { kind, title: '', durationMs: kind === 'header' ? 0 : 60_000 },
        afterId,
        origin,
      );
      focusAfterRender.current = id;
    },
    move: (id, direction) => {
      const index = cues.findIndex((c) => c.id === id);
      if (index < 0) return;
      if (direction === -1) {
        if (index === 0) return;
        moveCue(doc, id, index >= 2 ? cues[index - 2]!.id : null, origin);
      } else {
        const below = cues[index + 1];
        if (!below) return;
        moveCue(doc, id, below.id, origin);
      }
      // Keep keyboard focus on the moved row.
      requestAnimationFrame(() =>
        document.querySelector<HTMLElement>(`[data-cue-id="${CSS.escape(id)}"] .cue-row__handle`)?.focus(),
      );
    },
    remove: (id) => {
      const cue = cues.find((c) => c.id === id);
      deleteCue(doc, id, Date.now(), origin);
      toast.show(`“${cue?.title || 'Untitled'}” moved to trash`, {
        action: { label: 'Undo', onClick: () => restoreCue(doc, id, origin) },
      });
    },
    jump: props.onJump,
    focus: props.onFocusCue,
  };

  const reset = () => {
    setArmed(null);
    setDragId(null);
    setDrop(null);
  };

  const onDragStart = (id: string) => (event: DragEvent<HTMLLIElement>) => {
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', id);
    setDragId(id);
  };

  const onDragOver = (id: string) => (event: DragEvent<HTMLLIElement>) => {
    if (!dragId || dragId === id) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    const rect = event.currentTarget.getBoundingClientRect();
    const position: DropPosition = event.clientY < rect.top + rect.height / 2 ? 'before' : 'after';
    if (drop?.id !== id || drop.position !== position) setDrop({ id, position });
  };

  const onDrop = (id: string) => (event: DragEvent<HTMLLIElement>) => {
    event.preventDefault();
    const moving = dragId;
    const target = drop;
    reset();
    if (!moving || !target || moving === id) return;
    const rest = cues.filter((c) => c.id !== moving);
    const at = rest.findIndex((c) => c.id === target.id);
    if (at < 0) return;
    const afterId = target.position === 'after' ? target.id : (rest[at - 1]?.id ?? null);
    moveCue(doc, moving, afterId, origin);
  };

  if (cues.length === 0) {
    const waiting = !props.localReady || props.status === 'connecting' || props.status === 'syncing';
    if (waiting) {
      return (
        <div className="rundown-skeleton" aria-busy="true" aria-label="Loading the rundown">
          {Array.from({ length: 6 }, (_, i) => (
            <div key={i} className="skeleton" style={{ height: 44, opacity: 1 - i * 0.12 }} />
          ))}
        </div>
      );
    }
    if (props.status === 'offline' || props.status === 'reconnecting') {
      return (
        <div className="empty">
          <Icon name="wifiOff" size={24} />
          <p className="empty__title">No copy of this rundown on this device yet</p>
          <p className="empty__body">
            Connect once and Standby keeps a copy here. After that, the rundown opens even with no network.
          </p>
        </div>
      );
    }
    return (
      <div className="empty">
        <p className="empty__title">This rundown is empty</p>
        <p className="empty__body">
          {editable
            ? 'Add the first cue. Sections group cues; segments, cues and breaks each get a planned duration.'
            : "The producer hasn't added any cues yet. They'll appear here the moment they do."}
        </p>
        {editable && (
          <div style={{ display: 'flex', gap: 'var(--s2)', flexWrap: 'wrap', justifyContent: 'center' }}>
            <button type="button" className="btn btn--primary" onClick={() => actions.insertAfter(null, 'cue')}>
              <Icon name="plus" /> Add first cue
            </button>
            <button type="button" className="btn btn--secondary" onClick={() => actions.insertAfter(null, 'header')}>
              Add a section
            </button>
          </div>
        )}
      </div>
    );
  }

  const showActual = props.clock.showStartedAt !== null;

  return (
    <div className={`rundown${showActual ? ' rundown--actual' : ''}${editable ? ' rundown--editable' : ''}`}>
      <div className="rundown__head" aria-hidden="true">
        <span />
        <span>#</span>
        <span>Kind</span>
        <span>Title</span>
        <span>Talent</span>
        <span>Dept</span>
        <span>Length</span>
        <span>Start</span>
        {showActual && <span>Actual</span>}
        <span />
        <span />
      </div>
      <ol className="rundown__list" role="list" aria-label="Cues in running order" onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDrop(null);
      }}>
        {cues.map((cue, i) => (
          <CueRow
            key={cue.id}
            cue={cue}
            role={model.roleOf(cue.id)}
            number={model.numberOf(cue.id)}
            plannedStart={model.plannedStart(cue.id)}
            hasClockStart={model.hasClockStart}
            lastRun={model.lastRun(cue.id)}
            sectionMs={model.sectionMs(cue.id)}
            showActual={showActual}
            clock={props.clock}
            serverNow={props.serverNow}
            editable={editable}
            notesEditable={props.notesEditable}
            canCall={props.canCall}
            expanded={expanded.has(cue.id)}
            onToggle={() => toggle(cue.id)}
            people={props.people}
            actions={actions}
            origin={origin}
            isFirst={i === 0}
            isLast={i === cues.length - 1}
            dragArmed={armed === cue.id}
            dragging={dragId === cue.id}
            drop={drop?.id === cue.id ? drop.position : null}
            onArmDrag={(on) => setArmed(on ? cue.id : null)}
            onDragStart={onDragStart(cue.id)}
            onDragOver={onDragOver(cue.id)}
            onDrop={onDrop(cue.id)}
            onDragEnd={reset}
          />
        ))}
      </ol>
      {editable && (
        <div className="rundown__add">
          <button type="button" className="btn btn--ghost" onClick={() => actions.insertAfter(cues.at(-1)?.id ?? null, 'cue')}>
            <Icon name="plus" /> Add cue
          </button>
          <button type="button" className="btn btn--ghost" onClick={() => actions.insertAfter(cues.at(-1)?.id ?? null, 'header')}>
            <Icon name="kindHeader" /> Add section
          </button>
        </div>
      )}
    </div>
  );
}
