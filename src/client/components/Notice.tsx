import type { ReactNode } from 'react';
import { Wordmark } from './Wordmark';

/** A full-screen, calm message for states the app cannot work around. */
export function Notice({
  eyebrow,
  title,
  children,
  actions,
}: {
  eyebrow: string;
  title: string;
  children: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <main className="notice" id="main">
      <div className="notice__inner">
        <div style={{ marginBottom: 'var(--s5)' }}>
          <Wordmark />
        </div>
        <p className="t-eyebrow">{eyebrow}</p>
        <h1 className="t-display">{title}</h1>
        <div className="t-muted" style={{ display: 'grid', gap: 'var(--s2)' }}>
          {children}
        </div>
        {actions && <div className="notice__actions">{actions}</div>}
      </div>
    </main>
  );
}
