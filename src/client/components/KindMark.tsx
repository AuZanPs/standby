import type { CueKind } from '../../shared/rundown';
import { Icon, type IconName } from './Icon';

export const KIND_LABEL: Record<CueKind, string> = {
  segment: 'Segment',
  cue: 'Cue',
  break: 'Break',
  header: 'Section',
};

export const KIND_SHORT: Record<CueKind, string> = {
  segment: 'SEG',
  cue: 'CUE',
  break: 'BRK',
  header: 'SEC',
};

const KIND_ICON: Record<CueKind, IconName> = {
  segment: 'kindSegment',
  cue: 'kindCue',
  break: 'kindBreak',
  header: 'kindHeader',
};

export function KindMark({ kind, withLabel = true }: { kind: CueKind; withLabel?: boolean }) {
  return (
    <span className={`kind kind--${kind}`} title={KIND_LABEL[kind]}>
      <Icon name={KIND_ICON[kind]} size={14} />
      {withLabel ? <span>{KIND_SHORT[kind]}</span> : <span className="visually-hidden">{KIND_LABEL[kind]}</span>}
    </span>
  );
}

export function DeptTag({ dept }: { dept: string }) {
  if (!dept) return <span className="t-faint" aria-label="No department">—</span>;
  return <span className="tag">{dept}</span>;
}
