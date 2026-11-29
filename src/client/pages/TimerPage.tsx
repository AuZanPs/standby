import { useEffect, useMemo } from 'react';
import { cueRemaining } from '../../shared/clock';
import { ShowGate, type ShowContext } from '../components/ShowGate';
import { useRundown } from '../hooks/useRundown';
import { useTick } from '../hooks/useTick';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { buildModel } from '../model';
import { formatCountdown, formatDuration } from '../format';

export function TimerPage({ id }: { id: string }) {
  return (
    <ShowGate showId={id} view="timer" presence={false}>
      {(ctx) => <StageTimer ctx={ctx} />}
    </ShowGate>
  );
}

type WakeLockSentinelLike = { release: () => Promise<void> };
type WakeLockNavigator = Navigator & { wakeLock?: { request: (type: 'screen') => Promise<WakeLockSentinelLike> } };

/** Keep the screen awake while the timer is open, where the browser allows it. */
function useWakeLock() {
  useEffect(() => {
    const nav = navigator as WakeLockNavigator;
    if (!nav.wakeLock) return;
    let lock: WakeLockSentinelLike | null = null;
    let stopped = false;
    const acquire = async () => {
      try {
        if (document.visibilityState === 'visible' && !stopped) lock = await nav.wakeLock!.request('screen');
      } catch {
        lock = null;
      }
    };
    void acquire();
    document.addEventListener('visibilitychange', acquire);
    return () => {
      stopped = true;
      document.removeEventListener('visibilitychange', acquire);
      void lock?.release().catch(() => {});
    };
  }, []);
}

function StageTimer({ ctx }: { ctx: ShowContext }) {
  const { connection, snapshot } = ctx;
  const rundown = useRundown(connection.doc);
  const clock = snapshot.clock;
  const model = useMemo(() => buildModel(rundown.cues, clock, rundown.meta.plannedStart), [rundown, clock]);
  useDocumentTitle(`Timer · ${rundown.meta.title}`);
  useWakeLock();
  useTick(clock.status === 'running');

  const current = model.current;
  const active = clock.status === 'running' || clock.status === 'held';
  const remaining = active && current ? cueRemaining(clock, current.durationMs, connection.serverNow()) : null;
  const over = remaining !== null && remaining < 0;
  const big =
    remaining !== null ? formatCountdown(remaining) : clock.status === 'standby' && current ? formatDuration(current.durationMs) : '0:00';
  const label =
    clock.status === 'held' ? 'Hold' : clock.status === 'standby' ? 'Standby' : clock.status === 'ended' ? 'Show ended' : over ? 'Over' : '';

  const toggleFullscreen = () => {
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
    else void document.documentElement.requestFullscreen?.().catch(() => {});
  };

  return (
    <main
      className={`timer${over ? ' timer--over' : ''}${clock.status === 'held' ? ' timer--held' : ''}`}
      id="main"
      onClick={toggleFullscreen}
      title="Click for full screen"
    >
      <div className="timer__top">
        <span className="timer__show">{rundown.meta.title}</span>
        {snapshot.status !== 'live' && <span className="timer__conn">{snapshot.status === 'offline' ? 'Offline' : 'Reconnecting'}</span>}
      </div>
      <div className="timer__center">
        {label && <p className="timer__label">{label}</p>}
        <p className="timer__count" role="timer" aria-live="off">
          {big}
        </p>
        <p className="timer__title" aria-live="polite">
          {current ? current.title || 'Untitled cue' : 'Waiting for the rundown'}
        </p>
      </div>
      <div className="timer__bottom">
        {model.next && (
          <p>
            <span className="timer__next-label">Next</span> {model.next.title || 'Untitled cue'}{' '}
            <span className="timer__mono">{formatDuration(model.next.durationMs)}</span>
          </p>
        )}
      </div>
    </main>
  );
}
