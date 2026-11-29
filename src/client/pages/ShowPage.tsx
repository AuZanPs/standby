import { useCallback, useMemo, useState } from 'react';
import type { ClockCommandType, ClockError } from '../../shared/clock';
import { canCall, canEditRundown, canManage, canWriteDoc, ROLE_LABEL } from '../../shared/roles';
import { setMeta } from '../../shared/rundown';
import { ShowGate, NamePrompt, type ShowContext } from '../components/ShowGate';
import { useRundown } from '../hooks/useRundown';
import { usePresence, type LocalPresence } from '../hooks/usePresence';
import { useUndo } from '../hooks/useUndo';
import { isTypingTarget, useKeydown } from '../hooks/useHotkeys';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { buildModel } from '../model';
import { formatDuration } from '../format';
import { showPath } from '../links';
import { Link } from '../router';
import { Wordmark } from '../components/Wordmark';
import { ConnectionPill } from '../components/ConnectionPill';
import { PresenceStack } from '../components/Presence';
import { ModeToggle } from '../components/ModeToggle';
import { InlineField } from '../components/InlineField';
import { Rundown } from '../components/Rundown';
import { LivePanel, CallControls } from '../components/LivePanel';
import { ShareDialog } from '../components/ShareDialog';
import { TrashDialog, PeopleDialog, DetailsDialog } from '../components/ShowDialogs';
import { Confirm } from '../components/Dialog';
import { Menu } from '../components/Menu';
import { useToast } from '../components/Toast';
import { Icon } from '../components/Icon';

const CLOCK_MESSAGES: Record<ClockError | 'forbidden' | 'offline' | 'timeout', string> = {
  stale: 'Someone else moved the show first — you’re up to date',
  offline: 'You’re offline. The clock needs a connection.',
  timeout: "The server didn't answer in time. Check the connection and try again.",
  forbidden: "Your link can't call the show.",
  at_end: "That's the last cue. End the show when you're ready.",
  at_start: 'Already at the first cue.',
  empty: 'Add a cue before you go.',
  ended: 'The show has ended. Reset to run it again.',
  not_running: 'The show isn’t running.',
  not_held: 'The show isn’t on hold.',
  unknown_cue: 'That cue is no longer in the rundown.',
};

export function ShowPage({ id }: { id: string }) {
  return <ShowGate showId={id}>{(ctx) => <Workspace ctx={ctx} />}</ShowGate>;
}

type Dialogs = 'share' | 'trash' | 'people' | 'details' | 'rename' | 'reset' | null;

function Workspace({ ctx }: { ctx: ShowContext }) {
  const { connection, snapshot, role, showId } = ctx;
  const doc = connection.doc;
  const origin = useMemo(() => ({ device: 'local' }), [connection]);
  const rundown = useRundown(doc);
  const people = usePresence(connection.awareness);
  const undo = useUndo(doc, origin);
  const toast = useToast();
  const [dialog, setDialog] = useState<Dialogs>(null);
  const [pending, setPending] = useState<ClockCommandType | null>(null);
  const clock = snapshot.clock;
  const model = useMemo(() => buildModel(rundown.cues, clock, rundown.meta.plannedStart), [rundown, clock]);
  useDocumentTitle(rundown.meta.title);

  const editable = role !== null && canEditRundown(role);
  const notesEditable = role !== null && canWriteDoc(role);
  const caller = role !== null && canCall(role);
  const owner = role !== null && canManage(role);
  const connected = snapshot.status === 'live';
  const me = people.find((p) => p.isSelf);

  const send = useCallback(
    async (type: ClockCommandType, cueId?: string) => {
      if (pending) return;
      setPending(type);
      const outcome = await connection.command(cueId ? { type, cueId } : { type });
      setPending(null);
      if (!outcome.ok) toast.show(CLOCK_MESSAGES[outcome.error], outcome.error === 'stale' ? 'info' : 'error');
    },
    [connection, pending, toast],
  );

  useKeydown((event) => {
    if (isTypingTarget(event.target)) return;
    const mod = event.metaKey || event.ctrlKey;
    if (editable && mod && event.key.toLowerCase() === 'z') {
      event.preventDefault();
      if (event.shiftKey) undo.redo();
      else undo.undo();
      return;
    }
    if (caller && event.code === 'Space' && !event.repeat && !mod && !event.altKey) {
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === 'BUTTON' || target.tagName === 'A')) return;
      if (document.querySelector('dialog[open]')) return;
      event.preventDefault();
      void send('go');
    }
  });

  const setLocal = (patch: Partial<LocalPresence>) => {
    const prev = connection.awareness.getLocalState();
    if (prev) connection.awareness.setLocalState({ ...prev, ...patch });
  };

  const subtitle = [rundown.meta.venue, rundown.meta.date, rundown.meta.plannedStart && `Start ${rundown.meta.plannedStart}`]
    .filter(Boolean)
    .join(' · ');

  return (
    <div className="show">
      <header className="topbar">
        <Wordmark href={owner ? '/app' : '/'} />
        <div className="topbar__title">
          {editable ? (
            <InlineField
              value={rundown.meta.title}
              label="Show title"
              maxLength={160}
              className="inline-input--show-title"
              onCommit={(next) => setMeta(doc, { title: next.trim() || 'Untitled show' }, origin)}
            />
          ) : (
            <h1 className="topbar__name">{rundown.meta.title}</h1>
          )}
          {subtitle && <p className="topbar__sub t-small t-faint">{subtitle}</p>}
        </div>
        <div className="topbar__end">
          <ConnectionPill snapshot={snapshot} />
          {people.length > 0 && <PresenceStack people={people} onClick={() => setDialog('people')} />}
          {role && <span className="badge">{ROLE_LABEL[role]}</span>}
          {owner && (
            <button type="button" className="btn btn--primary" onClick={() => setDialog('share')}>
              <Icon name="share" /> Share
            </button>
          )}
          <Menu
            label="Views"
            trigger={<Icon name="layers" />}
            items={[
              { label: 'Stage timer', icon: 'monitor', onSelect: () => window.open(showPath(showId, 'timer'), '_blank', 'noopener') },
              { label: 'Crew view', icon: 'phone', onSelect: () => window.open(showPath(showId, 'crew'), '_blank', 'noopener') },
              ...(role && role !== 'viewer'
                ? [{ label: 'Show report', icon: 'report' as const, onSelect: () => window.open(showPath(showId, 'report'), '_blank', 'noopener') }]
                : []),
            ]}
          />
          <ModeToggle />
        </div>
      </header>

      <main className="show__main" id="main">
        <section className="show__rundown" aria-label="Rundown">
          <div className="toolbar">
            <div>
              <h2 className="t-section">Rundown</h2>
              <p className="t-small t-muted">
                {model.order.length} {model.order.length === 1 ? 'cue' : 'cues'} ·{' '}
                <span className="t-mono">{formatDuration(model.totalMs)}</span> planned
                {!notesEditable && ' · view only'}
              </p>
            </div>
            {editable && (
              <div className="toolbar__actions">
                <button type="button" className="btn btn--ghost btn--icon" onClick={undo.undo} disabled={!undo.canUndo} aria-label="Undo" title="Undo (Ctrl+Z)">
                  <Icon name="undo" />
                </button>
                <button type="button" className="btn btn--ghost btn--icon" onClick={undo.redo} disabled={!undo.canRedo} aria-label="Redo" title="Redo (Shift+Ctrl+Z)">
                  <Icon name="redo" />
                </button>
                <button type="button" className="btn btn--ghost" onClick={() => setDialog('trash')}>
                  <Icon name="trash" /> Trash{rundown.trash.length > 0 && <span className="t-mono"> {rundown.trash.length}</span>}
                </button>
                <button type="button" className="btn btn--secondary" onClick={() => setDialog('details')}>
                  <Icon name="edit" /> Details
                </button>
              </div>
            )}
          </div>
          <Rundown
            doc={doc}
            origin={origin}
            cues={rundown.cues}
            model={model}
            clock={clock}
            serverNow={connection.serverNow}
            editable={editable}
            notesEditable={notesEditable}
            canCall={caller}
            people={people}
            status={snapshot.status}
            localReady={snapshot.localReady}
            onJump={(cueId) => void send('jump', cueId)}
            onFocusCue={(cueId) => setLocal({ cueId })}
          />
        </section>
        <aside className="show__live">
          <LivePanel
            clock={clock}
            model={model}
            planned={rundown.planned}
            serverNow={connection.serverNow}
            canCall={caller}
            connected={connected}
            pending={pending}
            onCommand={(type) => void send(type)}
            onReset={() => setDialog('reset')}
            people={people}
            standingBy={me && !caller ? { ready: me.ready, onToggle: () => setLocal({ ready: !me.ready }) } : null}
          />
        </aside>
      </main>

      {caller && (
        <div className="callbar">
          <CallControls
            clock={clock}
            model={model}
            connected={connected}
            pending={pending}
            onCommand={(type) => void send(type)}
            onReset={() => setDialog('reset')}
            compact
          />
        </div>
      )}

      {owner && <ShareDialog open={dialog === 'share'} onClose={() => setDialog(null)} showId={showId} ownerToken={ctx.token} />}
      {editable && (
        <>
          <TrashDialog open={dialog === 'trash'} onClose={() => setDialog(null)} trash={rundown.trash} doc={doc} origin={origin} />
          <DetailsDialog open={dialog === 'details'} onClose={() => setDialog(null)} meta={rundown.meta} doc={doc} origin={origin} />
        </>
      )}
      <PeopleDialog open={dialog === 'people'} onClose={() => setDialog(null)} people={people} onRename={() => setDialog('rename')} />
      {dialog === 'rename' && <NamePrompt initial={ctx.name} onSave={ctx.setName} onClose={() => setDialog(null)} />}
      <Confirm
        open={dialog === 'reset'}
        title="Reset the show?"
        body="The clock goes back to standby on the first cue and the run history is cleared for everyone. The rundown itself is not changed."
        confirmLabel="Reset show"
        onCancel={() => setDialog(null)}
        onConfirm={() => {
          setDialog(null);
          void send('reset');
        }}
      />
      <p className="visually-hidden">
        <Link href="/">Standby home</Link>
      </p>
    </div>
  );
}
