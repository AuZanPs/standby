import { useEffect, useState } from 'react';
import { PLAN_SPECS } from '../../shared/plans';
import { ApiError, getWorkspace, goToCheckout, startShow, type WorkspaceInfo } from '../api';
import * as storage from '../storage';
import { Link, navigate } from '../router';
import { SiteHeader } from './Marketing';
import { formatDate } from '../format';
import { useDocumentTitle } from '../hooks/useDocumentTitle';

type Load = { state: 'none' } | { state: 'loading' } | { state: 'ready'; ws: WorkspaceInfo } | { state: 'error'; message: string };

export function Dashboard() {
  useDocumentTitle('Your shows');
  const [load, setLoad] = useState<Load>(() => (storage.getWorkspace() ? { state: 'loading' } : { state: 'none' }));
  const [title, setTitle] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    const ws = storage.getWorkspace();
    if (!ws) return;
    const controller = new AbortController();
    getWorkspace(ws.token, controller.signal)
      .then((info) => setLoad({ state: 'ready', ws: info }))
      .catch((error: unknown) => {
        if (error instanceof DOMException && error.name === 'AbortError') return;
        setLoad({ state: 'error', message: error instanceof ApiError ? error.message : 'Could not load your workspace.' });
      });
    return () => controller.abort();
  }, []);

  const create = async () => {
    setBusy(true);
    setMessage(null);
    try {
      const { showId } = await startShow(title);
      navigate(`/s/${showId}`);
    } catch (error) {
      setBusy(false);
      setMessage(
        error instanceof ApiError && error.code === 'show_limit'
          ? 'You have used every show on your plan. Upgrade below for more.'
          : error instanceof ApiError
            ? error.message
            : 'Could not create the show.',
      );
    }
  };

  const upgrade = async (plan: 'pass' | 'studio') => {
    setMessage(null);
    try {
      await goToCheckout(plan);
    } catch (error) {
      setMessage(error instanceof ApiError ? error.message : 'Could not open checkout.');
    }
  };

  return (
    <>
      <SiteHeader />
      <main id="main" className="dash">
        <h1 className="t-title">Your shows</h1>
        <form
          className="card dash__new"
          onSubmit={(event) => {
            event.preventDefault();
            void create();
          }}
        >
          <label className="field__label" htmlFor="new-show">
            New show
          </label>
          <div className="input-row">
            <input id="new-show" className="input" placeholder="Spring gala" value={title} maxLength={160} onChange={(e) => setTitle(e.target.value)} />
            <button type="submit" className="btn btn--primary" disabled={busy}>
              {busy && <span className="spinner" aria-hidden="true" />}
              Create show
            </button>
          </div>
          {message && (
            <p className="field__error" role="alert">
              {message}
            </p>
          )}
        </form>

        {load.state === 'none' && (
          <div className="empty">
            <p className="empty__title">No shows on this browser yet</p>
            <p className="empty__body">Create a show above. Your workspace is kept in this browser, so come back here on the same device.</p>
          </div>
        )}
        {load.state === 'loading' && <div className="skeleton" style={{ height: 120 }} aria-busy="true" />}
        {load.state === 'error' && <p className="callout callout--error">{load.message}</p>}
        {load.state === 'ready' && (
          <>
            <section className="card">
              <p className="t-eyebrow">Plan</p>
              <h2 className="t-section">{PLAN_SPECS[load.ws.plan].name}</h2>
              <p className="t-small t-muted">
                {load.ws.limits.devices} devices · {load.ws.limits.editors} editors · {load.ws.limits.shows} shows
                {load.ws.planEndsAt && ` · ends ${formatDate(load.ws.planEndsAt)}`}
              </p>
              {load.ws.plan !== 'studio' && (
                <div className="input-row" style={{ marginTop: 'var(--s3)' }}>
                  {load.ws.plan === 'free' && (
                    <button type="button" className="btn btn--secondary" onClick={() => void upgrade('pass')}>
                      Buy a Show Pass
                    </button>
                  )}
                  <button type="button" className="btn btn--secondary" onClick={() => void upgrade('studio')}>
                    Upgrade to Studio
                  </button>
                </div>
              )}
            </section>
            {load.ws.shows.length === 0 ? (
              <div className="empty">
                <p className="empty__title">No shows yet</p>
              </div>
            ) : (
              <ul className="dash__shows" role="list">
                {load.ws.shows.map((show) => {
                  const hasToken = storage.getShowToken(show.id) !== null;
                  return (
                    <li key={show.id} className="tile dash__show">
                      <div>
                        <p className="t-label">{show.title}</p>
                        <p className="t-small t-faint">Created {formatDate(show.createdAt)}</p>
                      </div>
                      {hasToken ? (
                        <Link className="btn btn--secondary" href={`/s/${show.id}`}>
                          Open
                        </Link>
                      ) : (
                        <span className="t-small t-faint">Owner link not on this device</span>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </>
        )}
      </main>
    </>
  );
}
