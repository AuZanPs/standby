import type { ConnectionSnapshot } from '../sync/connection';

function describe(s: ConnectionSnapshot): { label: string; detail?: string; tip: string; tone: 'live' | 'wait' | 'offline' } {
  const rtt = s.rtt === null ? 'measuring round trip' : `round trip ${s.rtt} ms`;
  switch (s.status) {
    case 'live':
      return { label: 'Live', tone: 'live', tip: `Connected, ${rtt}` };
    case 'syncing':
      return { label: 'Syncing', tone: 'wait', tip: 'Connected, catching up on changes' };
    case 'connecting':
      return { label: 'Connecting', tone: 'wait', tip: s.localReady ? 'Showing the copy saved on this device' : 'Opening the show' };
    case 'reconnecting':
      return {
        label: 'Reconnecting',
        detail: s.attempt > 1 ? `attempt ${s.attempt}` : undefined,
        tone: 'wait',
        tip: 'Lost the server. Edits keep working on this device and merge when it reconnects.',
      };
    case 'offline':
      return {
        label: 'Offline',
        detail:
          s.pendingEdits > 0
            ? `${s.pendingEdits} ${s.pendingEdits === 1 ? 'change' : 'changes'} saved on this device`
            : 'edits stay on this device',
        tone: 'offline',
        tip: 'No network. Everything you change merges the moment this device reconnects.',
      };
    case 'revoked':
      return { label: 'Link revoked', tone: 'offline', tip: 'The producer revoked this link' };
    case 'full':
      return { label: 'Show full', tone: 'offline', tip: 'This show is at its device limit' };
    case 'denied':
      return { label: 'No access', tone: 'offline', tip: 'This link is not valid' };
  }
}

export function ConnectionPill({ snapshot, compact = false }: { snapshot: ConnectionSnapshot; compact?: boolean }) {
  const d = describe(snapshot);
  return (
    <span className={`conn has-tip conn--${d.tone}`} tabIndex={0} aria-label={`Connection: ${d.label}. ${d.tip}`}>
      <span
        className={`dot${d.tone === 'live' ? ' dot--live' : d.tone === 'wait' ? ' dot--pulse' : ''}`}
        aria-hidden="true"
      />
      <span aria-hidden="true">{d.label}</span>
      {d.detail && !compact && (
        <span className="conn__detail" aria-hidden="true">
          · {d.detail}
        </span>
      )}
      <span className="tip" aria-hidden="true">
        {d.tip}
      </span>
    </span>
  );
}
