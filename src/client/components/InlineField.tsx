import { useRef, useState, type InputHTMLAttributes } from 'react';

type InlineFieldProps = {
  value: string;
  /** Return false to reject the value; the field reverts and flags itself. */
  onCommit: (next: string) => boolean | void;
  label: string;
  className?: string;
  placeholder?: string;
  maxLength?: number;
  inputMode?: InputHTMLAttributes<HTMLInputElement>['inputMode'];
  onFocus?: () => void;
};

/**
 * A text field that edits in place and commits on Enter or blur, so a
 * half-typed title never reaches the rest of the crew. Escape reverts.
 */
export function InlineField({ value, onCommit, label, className = '', placeholder, maxLength, inputMode, onFocus }: InlineFieldProps) {
  const [draft, setDraft] = useState<string | null>(null);
  const [invalid, setInvalid] = useState(false);
  const draftRef = useRef<string | null>(null);

  const set = (next: string | null) => {
    draftRef.current = next;
    setDraft(next);
  };

  const commit = () => {
    const next = draftRef.current;
    set(null);
    if (next === null || next === value) return;
    if (onCommit(next) === false) {
      setInvalid(true);
      window.setTimeout(() => setInvalid(false), 1800);
    }
  };

  const shown = draft ?? value;

  return (
    <input
      className={`inline-input ${className}`}
      value={shown}
      aria-label={label}
      aria-invalid={invalid || undefined}
      placeholder={placeholder}
      maxLength={maxLength}
      inputMode={inputMode}
      spellCheck={false}
      autoComplete="off"
      onFocus={(event) => {
        set(value);
        onFocus?.();
        requestAnimationFrame(() => event.target.select());
      }}
      onChange={(event) => set(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          event.currentTarget.blur();
        } else if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          set(null);
          draftRef.current = null;
          requestAnimationFrame(() => (event.target as HTMLInputElement).blur());
        }
      }}
    />
  );
}
