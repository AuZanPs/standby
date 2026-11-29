import { useEffect, useId, useRef } from 'react';
import type * as Y from 'yjs';

type Props = {
  text: Y.Text | undefined;
  origin: object;
  label: string;
  readOnly?: boolean;
  placeholder?: string;
  hint?: string;
  onFocus?: () => void;
};

/** Map a caret position through a Y.Text change, in old-document coordinates. */
function mapIndex(index: number, delta: Y.YTextEvent['delta']): number {
  let oldPos = 0;
  let shift = 0;
  for (const op of delta) {
    if (oldPos >= index) break;
    if (op.retain !== undefined) {
      oldPos += op.retain;
    } else if (op.insert !== undefined) {
      shift += typeof op.insert === 'string' ? op.insert.length : 1;
    } else if (op.delete !== undefined) {
      shift -= Math.min(op.delete, index - oldPos);
      oldPos += op.delete;
    }
  }
  return Math.max(0, index + shift);
}

/**
 * A textarea bound to a shared Y.Text. Local typing is applied as the
 * smallest insert and delete, so two people typing in the same script
 * merge character by character; remote edits move the caret with the text.
 */
export function CollabTextarea({ text, origin, label, readOnly, placeholder, hint, onFocus }: Props) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const id = useId();

  useEffect(() => {
    const el = ref.current;
    if (!el || !text) return;
    el.value = text.toString();
    const observer = (event: Y.YTextEvent, transaction: Y.Transaction) => {
      if (transaction.origin === origin && transaction.local) return;
      const focused = document.activeElement === el;
      const start = el.selectionStart;
      const end = el.selectionEnd;
      el.value = text.toString();
      if (focused) {
        el.setSelectionRange(mapIndex(start, event.delta), mapIndex(end, event.delta));
      }
    };
    text.observe(observer);
    return () => text.unobserve(observer);
  }, [text, origin]);

  const onInput = () => {
    const el = ref.current;
    if (!el || !text || readOnly) return;
    const next = el.value;
    const prev = text.toString();
    if (next === prev) return;
    let start = 0;
    while (start < prev.length && start < next.length && prev[start] === next[start]) start++;
    let endPrev = prev.length;
    let endNext = next.length;
    while (endPrev > start && endNext > start && prev[endPrev - 1] === next[endNext - 1]) {
      endPrev--;
      endNext--;
    }
    const doc = text.doc;
    const apply = () => {
      if (endPrev > start) text.delete(start, endPrev - start);
      if (endNext > start) text.insert(start, next.slice(start, endNext));
    };
    if (doc) doc.transact(apply, origin);
    else apply();
  };

  return (
    <div className="field">
      <label className="field__label" htmlFor={id}>
        {label}
      </label>
      <textarea
        ref={ref}
        id={id}
        className="textarea"
        readOnly={readOnly || !text}
        placeholder={readOnly ? 'Nothing here yet.' : placeholder}
        onInput={onInput}
        onFocus={onFocus}
        rows={3}
      />
      {hint && <span className="field__hint">{hint}</span>}
    </div>
  );
}
