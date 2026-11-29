import { useEffect, useMemo, useState } from 'react';
import type * as Y from 'yjs';
import { listCues, readMeta, type Cue, type ShowMeta } from '../../shared/rundown';

export type RundownView = {
  /** Live cues in running order. */
  cues: Cue[];
  /** Soft-deleted cues, most recently deleted first. */
  trash: Cue[];
  meta: ShowMeta;
  /** Planned duration by cue id. */
  planned: (cueId: string) => number;
  version: number;
};

/** Re-read the rundown whenever the document changes. */
export function useRundown(doc: Y.Doc): RundownView {
  const [version, setVersion] = useState(0);
  useEffect(() => {
    const bump = () => setVersion((v) => v + 1);
    doc.on('update', bump);
    bump();
    return () => doc.off('update', bump);
  }, [doc]);

  return useMemo(() => {
    const all = listCues(doc, { includeDeleted: true });
    const cues = all.filter((c) => c.deletedAt === null);
    const trash = all.filter((c) => c.deletedAt !== null).sort((a, b) => (b.deletedAt ?? 0) - (a.deletedAt ?? 0));
    const durations = new Map(all.map((c) => [c.id, c.durationMs]));
    return { cues, trash, meta: readMeta(doc), planned: (id: string) => durations.get(id) ?? 0, version };
  }, [doc, version]);
}
