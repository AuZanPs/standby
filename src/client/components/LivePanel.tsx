import { cueElapsed, cueRemaining, showDrift, type ClockCommandType, type ShowState } from '../../shared/clock';
import { useTick } from '../hooks/useTick';
import type { Presence } from '../hooks/usePresence';
import type { ShowModel } from '../model';
import { driftText, formatCountdown, formatDuration } from '../format';
import { DeptTag, KindMark } from './KindMark';
import { Icon } from './Icon';

const STATUS_LABEL: Record<ShowState['status'], string> = {
  standby: 'Standby',
  running: 'Running',
  held: 'Hold',
  ended: 'Ended',
};

type LivePanelProps = {
  clock: ShowState;
  model: ShowModel;
  planned: (cueId: string) => number;
  serverNow: () => number;
  canCall: boolean;
  connected: boolean;
  pending: ClockCommandType | null;
  onCommand: (type: ClockCommandType) => void;
  onReset: () => void;
  people: Presence[];
  /** Crew-side standing-by toggle, when this device can't call. */
  standingBy?: { ready: boolean; onToggle: () => void } | null;
};

export function LivePanel(props: LivePanelProps) {
  const { clock, model, serverNow } = props;
  const active = clock.status === 'running' || clock.status === 'held';
  // A held clock is frozen; only a running one needs to tick.
  useTick(clock.status === 'running');
  const now = serverNow();
  const current = model.current;
  const plannedMs = current?.durationMs ?? 0;

  let big = '—';
  let over = false;
  let caption = '';
  let progress = 0;
  if (active && current) {
    const remaining = cueRemaining(clock, plannedMs, now);
    over = remaining < 0;
    big = formatCountdown(remaining);
    caption = over ? `${formatDuration(-remaining)} over` : `of ${formatDuration(plannedMs)}`;
    progress = plannedMs > 0 ? Math.min(1, cueElapsed(clock, now) / plannedMs) : 1;
  } else if (clock.status === 'standby') {
    big = current ? formatDuration(plannedMs) : '0:00';
    caption = current ? 'planned' : 'Nothing to run yet';
  } else if (clock.status === 'ended') {
    const last = clock.history.at(-1);
    const runtime = clock.showStartedAt && last?.endedAt ? last.endedAt - clock.showStartedAt : 0;
    big = formatDuration(runtime);
    caption = 'total running time';
  }

  const drift = clock.showStartedAt ? driftText(showDrift(clock, props.planned, now)) : null;
  const crew = props.people.filter((p) => p.role === 'crew');
  const ready = crew.filter((p) => p.ready).length;
  const statusText =
    clock.status === 'running' ? 'Live' : clock.status === 'held' ? 'Hold' : STATUS_LABEL[clock.status];

  return (
    <section className={`live live--${clock.status}${over ? ' live--over' : ''}`} aria-label="Live show">
      <div className="live__status">
        <span className={`live__state${clock.status === 'running' ? ' live__state--on' : ''}`}>
          <span className={`dot${clock.status === 'running' ? ' dot--live' : clock.status === 'held' ? ' dot--live dot--pulse' : ''}`} aria-hidden="true" />
          {statusText}
        </span>
        {drift && (
          <span className={`live__drift live__drift--${drift.tone}`} title="Whole show against plan">
            {drift.text}
          </span>
        )}
      </div>

      <div className="live__now" aria-live="polite" aria-atomic="true">
        <p className="t-eyebrow">
          {clock.status === 'standby' ? 'Standing by on' : clock.status === 'ended' ? 'Last cue' : 'Now'}
          {current && model.numberOf(current.id) !== null && (
            <span className="live__num"> · {String(model.numberOf(current.id)).padStart(2, '0')}</span>
          )}
        </p>
        <h2 className="live__title">{current ? current.title || 'Untitled cue' : 'No cues yet'}</h2>
        {current && (
          <div className="live__meta">
            <KindMark kind={current.kind} />
            {current.dept && <DeptTag dept={current.dept} />}
            {current.talent && <span className="t-small t-muted">{current.talent}</span>}
          </div>
        )}
      </div>

      <div className="live__clock">
        <span className={`live__count${over ? ' is-over' : ''}`} role="timer" aria-label={over ? `${caption}` : `${big} remaining`}>
          {big}
        </span>
        <span className={`live__caption${over ? ' t-error' : ''}`}>{caption}</span>
        <div className="live__bar" aria-hidden="true">
          <span style={{ transform: `scaleX(${progress})` }} />
        </div>
      </div>

      <div className="live__next">
        <p className="t-eyebrow">Next</p>
        {model.next ? (
          <p className="live__next-title">
            <span>{model.next.title || 'Untitled cue'}</span>
            <span className="t-mono t-muted">{formatDuration(model.next.durationMs)}</span>
          </p>
        ) : (
          <p className="t-small t-faint">{clock.status === 'ended' ? 'The show is over.' : 'End of rundown'}</p>
        )}
      </div>

      {props.canCall ? (
        <>
          <CallControls {...props} />
          <p className="live__ready t-small t-muted">
            {crew.length === 0
              ? 'No crew connected yet'
              : `${ready} of ${crew.length} crew standing by`}
            {clock.lastBy && <span className="t-faint"> · last call by {clock.lastBy}</span>}
          </p>
        </>
      ) : props.standingBy ? (
        <div className="live__standby">
          <button
            type="button"
            className="switch"
            aria-pressed={props.standingBy.ready}
            onClick={props.standingBy.onToggle}
          >
            <span className="switch__track" aria-hidden="true" />
            {props.standingBy.ready ? 'Standing by' : 'Tap when standing by'}
          </button>
          <p className="t-small t-faint">The show caller sees how many of the crew are ready.</p>
        </div>
      ) : null}
    </section>
  );
}

type ControlProps = Pick<
  LivePanelProps,
  'clock' | 'model' | 'connected' | 'pending' | 'onCommand' | 'onReset'
> & { compact?: boolean };

/** GO, back, hold and end. Also rendered as the sticky bar on phones. */
export function CallControls({ clock, model, connected, pending, onCommand, onReset, compact }: ControlProps) {
  const busy = pending !== null;
  const atEnd = clock.status !== 'standby' && !model.next;
  const canGo = connected && !busy && clock.status !== 'ended' && model.order.length > 0 && !atEnd;
  const goLabel = clock.status === 'standby' ? 'GO' : atEnd ? 'Last cue' : 'GO';
  const held = clock.status === 'held';

  return (
    <div className={`calls${compact ? ' calls--compact' : ''}`}>
      <button
        type="button"
        className={`go${canGo ? ' go--armed' : ''}`}
        onClick={() => onCommand('go')}
        disabled={!canGo}
        aria-keyshortcuts="Space"
        aria-label={
          canGo
            ? `GO: ${clock.status === 'standby' ? 'start the show with' : 'fire'} ${model.current && clock.status === 'standby' ? model.current.title || 'the first cue' : model.next?.title || 'the next cue'}`
            : connected
              ? goLabel
              : 'GO unavailable while offline'
        }
      >
        {pending === 'go' ? <span className="spinner" aria-hidden="true" /> : <span className="go__label">{goLabel}</span>}
        {!compact && (
          <span className="go__hint">
            {!connected ? 'Needs a connection' : atEnd ? 'End the show when ready' : <><kbd className="kbd">Space</kbd></>}
          </span>
        )}
      </button>
      <div className="calls__row">
        <button
          type="button"
          className="btn btn--secondary"
          onClick={() => onCommand('back')}
          disabled={!connected || busy || clock.status === 'standby' || clock.status === 'ended' || model.currentIndex <= 0}
        >
          <Icon name="back" /> Back
        </button>
        <button
          type="button"
          className="btn btn--secondary"
          onClick={() => onCommand(held ? 'resume' : 'hold')}
          disabled={!connected || busy || (clock.status !== 'running' && !held)}
        >
          <Icon name={held ? 'go' : 'pause'} /> {held ? 'Resume' : 'Hold'}
        </button>
        {!compact && (
          <button
            type="button"
            className="btn btn--secondary"
            onClick={() => onCommand('end')}
            disabled={!connected || busy || clock.status === 'standby' || clock.status === 'ended'}
          >
            <Icon name="stop" /> End
          </button>
        )}
      </div>
      {!compact && (
        <button
          type="button"
          className="btn btn--ghost calls__reset"
          onClick={onReset}
          disabled={!connected || busy || (clock.status === 'standby' && clock.history.length === 0)}
        >
          <Icon name="reset" /> Reset show
        </button>
      )}
    </div>
  );
}
