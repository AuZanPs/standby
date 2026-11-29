import { useState, type ReactNode } from 'react';
import { startShow, ApiError } from '../api';
import { Link, navigate } from '../router';
import { Wordmark } from '../components/Wordmark';
import { ModeToggle } from '../components/ModeToggle';
import { Pricing } from '../components/Pricing';
import { useDocumentTitle } from '../hooks/useDocumentTitle';

export function SiteHeader() {
  return (
    <header className="site-header">
      <Wordmark />
      <nav className="site-header__nav" aria-label="Main">
        <Link href="/#how">How it works</Link>
        <Link href="/pricing">Pricing</Link>
        <Link href="/#faq">FAQ</Link>
      </nav>
      <div className="site-header__end">
        <Link className="btn btn--secondary btn--pill" href="/app">
          Open app
        </Link>
        <ModeToggle />
      </div>
    </header>
  );
}

export function SiteFooter() {
  return (
    <footer className="site-footer">
      <div className="site-footer__inner">
        <Wordmark />
        <nav className="site-footer__links" aria-label="Legal">
          <Link href="/pricing">Pricing</Link>
          <Link href="/terms">Terms</Link>
          <Link href="/privacy">Privacy</Link>
          <Link href="/refunds">Refunds</Link>
          <a href="mailto:hello@standby.show">hello@standby.show</a>
        </nav>
        <p className="t-small t-faint">© 2026 Standby</p>
      </div>
    </footer>
  );
}

function StartButton({ className }: { className: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <>
      <button
        type="button"
        className={className}
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          setError(null);
          try {
            const { showId } = await startShow('Untitled show');
            navigate(`/s/${showId}`);
          } catch (e) {
            setError(e instanceof ApiError ? e.message : 'Something went wrong. Try again.');
            setBusy(false);
          }
        }}
      >
        {busy && <span className="spinner" aria-hidden="true" />}
        Start a show — free
      </button>
      {error && (
        <p className="hero__error" role="alert">
          {error}
        </p>
      )}
    </>
  );
}

const FAQ: { q: string; a: string }[] = [
  {
    q: 'Does everyone need an account?',
    a: 'No. The producer shares a link for each role. Crew open it on any phone or laptop and pick a display name.',
  },
  {
    q: 'What happens when the venue wifi drops?',
    a: 'Each device keeps its own copy of the rundown. Edits made offline are saved on the device and merge when it reconnects. The clock keeps counting from the last state it saw.',
  },
  {
    q: 'What if two show callers press GO at once?',
    a: 'The show moves once. Every GO carries the state it was pressed against, and the server accepts only the first.',
  },
  {
    q: 'How does the Show Pass work?',
    a: 'It is a one-off payment that unlocks bigger limits for 30 days. There is no subscription to cancel.',
  },
  {
    q: 'Can I get a refund?',
    a: 'An unused Show Pass can be refunded within 14 days. Studio can be cancelled at any time. See the refund policy for details.',
  },
];

function Section({ id, eyebrow, title, children }: { id?: string; eyebrow: string; title: string; children: ReactNode }) {
  return (
    <section className="section" id={id} aria-labelledby={id ? `${id}-title` : undefined}>
      <p className="t-eyebrow">{eyebrow}</p>
      <h2 className="t-title section__title" id={id ? `${id}-title` : undefined}>
        {title}
      </h2>
      {children}
    </section>
  );
}

export function FaqList() {
  return (
    <div className="faq">
      {FAQ.map((item) => (
        <details key={item.q} className="faq__item">
          <summary>{item.q}</summary>
          <p className="t-muted">{item.a}</p>
        </details>
      ))}
    </div>
  );
}

export function LandingPage() {
  useDocumentTitle(null);
  return (
    <>
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <SiteHeader />
      <main id="main" className="site">
        <section className="hero on-ink">
          <p className="t-eyebrow hero__eyebrow">Run of show · realtime · offline-first</p>
          <h1 className="t-display hero__title">The show caller says go. Every screen in the building follows.</h1>
          <p className="hero__sub">
            Venue wifi drops. Standby doesn't: edits keep working on each device and merge the moment it reconnects.
          </p>
          <div className="hero__actions">
            <StartButton className="btn btn--pill btn--lg hero__primary" />
            <Link className="btn btn--pill btn--lg hero__secondary" href="/pricing">
              See pricing
            </Link>
          </div>
        </section>

        <Section id="how" eyebrow="How it works" title="Build it, call it, follow it.">
          <div className="steps">
            {[
              ['01', 'Build', 'Write the rundown with your team: sections, cues, talent, departments and planned lengths.'],
              ['02', 'Call', 'The show caller presses GO. One authoritative clock times every cue against the plan.'],
              ['03', 'Follow', 'Crew phones, the stage timer and the producer laptop all move together, in under a second.'],
            ].map(([n, title, body]) => (
              <div key={n} className="step">
                <span className="t-mono t-faint">{n}</span>
                <h3 className="t-section">{title}</h3>
                <p className="t-muted">{body}</p>
              </div>
            ))}
          </div>
        </Section>

        <Section eyebrow="Roles" title="One link per job.">
          <div className="steps steps--four">
            {[
              ['Producer', 'Edits the rundown and calls the show.'],
              ['Show caller', 'Presses GO, holds, goes back, writes calling notes.'],
              ['Crew', 'Sees what is live and next, filtered to their department, and marks standing by.'],
              ['Stage timer', 'A full-screen countdown for the confidence monitor.'],
            ].map(([title, body]) => (
              <div key={title} className="tile">
                <h3 className="t-label">{title}</h3>
                <p className="t-small t-muted">{body}</p>
              </div>
            ))}
          </div>
        </Section>

        <Section eyebrow="Built for bad wifi" title="Engineered for the room you actually work in.">
          <div className="steps">
            <div className="step">
              <h3 className="t-section">Merge on reconnect</h3>
              <p className="t-muted">The rundown is a shared document on every device. Offline edits merge without overwriting anyone.</p>
            </div>
            <div className="step">
              <h3 className="t-section">One authoritative clock</h3>
              <p className="t-muted">Every device measures its offset from the server, so countdowns agree to the tenth of a second.</p>
            </div>
            <div className="step">
              <h3 className="t-section">Double-GO protection</h3>
              <p className="t-muted">Two callers, one press each, one cue fired. The second GO is recognised as stale and ignored.</p>
              <pre className="artifact">
                GO expectSeq=41 → accepted, seq 42{'\n'}GO expectSeq=41 → stale, ignored
              </pre>
            </div>
          </div>
        </Section>

        <Section id="pricing" eyebrow="Pricing" title="Pay per event, or per month.">
          <Pricing />
        </Section>

        <Section id="faq" eyebrow="FAQ" title="Questions crews ask.">
          <FaqList />
        </Section>
      </main>
      <SiteFooter />
    </>
  );
}

export function PricingPage() {
  useDocumentTitle('Pricing');
  return (
    <>
      <SiteHeader />
      <main id="main" className="site">
        <Section eyebrow="Pricing" title="Pay per event, or per month.">
          <Pricing />
        </Section>
        <Section eyebrow="FAQ" title="Questions crews ask.">
          <FaqList />
        </Section>
      </main>
      <SiteFooter />
    </>
  );
}

const LEGAL: Record<'terms' | 'privacy' | 'refunds', { title: string; body: { h: string; p: string }[] }> = {
  terms: {
    title: 'Terms of service',
    body: [
      { h: 'The service', p: 'Standby is a realtime run-of-show tool for live events. By using it you agree to these terms.' },
      { h: 'Payments', p: 'Paid plans are sold through Dodo Payments, which acts as merchant of record and handles billing, taxes and receipts.' },
      { h: 'Subscriptions', p: 'Studio renews monthly. You can cancel at any time; access continues until the end of the paid period.' },
      { h: 'Acceptable use', p: 'Do not use Standby to break the law, to send spam, or to disrupt the service or other users.' },
      { h: 'Liability', p: 'Standby is provided as is. Keep a backup plan for any show where a missed cue would cause harm.' },
    ],
  },
  privacy: {
    title: 'Privacy policy',
    body: [
      { h: 'What we store', p: 'Rundowns, show clock history and the display names you choose. We do not need your email to run a show.' },
      { h: 'Where it lives', p: 'Show data is stored on Cloudflare. Each device also keeps a local copy in its browser so it works offline.' },
      { h: 'Payments', p: 'Card details are handled by Dodo Payments and never reach Standby.' },
      { h: 'Deletion', p: 'Ask us to delete a workspace and its rundown data is deleted within 30 days of the request.' },
    ],
  },
  refunds: {
    title: 'Refund policy',
    body: [
      { h: 'Show Pass', p: 'An unused Show Pass can be refunded in full within 14 days of purchase. A pass is used once a show has been called on it.' },
      { h: 'Studio', p: 'Cancel at any time and you will not be charged again. Partial months are not refunded unless the law requires it.' },
      { h: 'How to ask', p: 'Email us with the address you paid with and we will reply within two business days.' },
    ],
  },
};

export function LegalPage({ page }: { page: 'terms' | 'privacy' | 'refunds' }) {
  const doc = LEGAL[page];
  useDocumentTitle(doc.title);
  return (
    <>
      <SiteHeader />
      <main id="main" className="legal">
        <p className="t-eyebrow">Last updated 29 November 2026</p>
        <h1 className="t-display">{doc.title}</h1>
        {doc.body.map((s) => (
          <section key={s.h}>
            <h2 className="t-section">{s.h}</h2>
            <p>{s.p}</p>
          </section>
        ))}
        <section>
          <h2 className="t-section">Contact</h2>
          <p>
            Contact: <a href="mailto:hello@standby.show">hello@standby.show</a>
          </p>
        </section>
      </main>
      <SiteFooter />
    </>
  );
}
