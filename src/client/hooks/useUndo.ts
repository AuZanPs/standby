import { useCallback, useEffect, useState } from 'react';
import * as Y from 'yjs';
import { cuesOf, metaOf } from '../../shared/rundown';

/**
 * Undo and redo for this device's own edits only. Every local write passes
 * `origin`, and the undo manager tracks nothing else, so undo never takes
 * back what a colleague typed.
 */
export type UndoControls = { canUndo: boolean; canRedo: boolean; undo: () => void; redo: () => void };

export function useUndo(doc: Y.Doc, origin: object): UndoControls {
  const [manager, setManager] = useState<Y.UndoManager | null>(null);
  const [state, setState] = useState({ canUndo: false, canRedo: false });
  useEffect(() => {
    const next = new Y.UndoManager([cuesOf(doc), metaOf(doc)], { trackedOrigins: new Set([origin]), captureTimeout: 600 });
    const sync = () => setState({ canUndo: next.canUndo(), canRedo: next.canRedo() });
    next.on('stack-item-added', sync);
    next.on('stack-item-popped', sync);
    next.on('stack-cleared', sync);
    setManager(next);
    sync();
    return () => {
      next.destroy();
      setManager(null);
    };
  }, [doc, origin]);
  const undo = useCallback(() => {
    manager?.undo();
  }, [manager]);
  const redo = useCallback(() => {
    manager?.redo();
  }, [manager]);
  return { ...state, undo, redo };
}
