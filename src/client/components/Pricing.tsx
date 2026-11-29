import { useState } from 'react';
import { PLANS, PLAN_SPECS, type Plan } from '../../shared/plans';
import { ApiError, goToCheckout, startShow } from '../api';
import { navigate } from '../router';
import { formatPrice } from '../format';
import { Icon } from './Icon';

export function Pricing() {
  const [busy, setBusy] = useState<Plan | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const choose = async (plan: Plan) => {
    setBusy(plan);
    setMessage(null);
    try {
      if (plan === 'free') {
        const { showId } = await startShow('Untitled show');
        navigate(`/s/${showId}`);
      } else {
        await goToCheckout(plan);
      }
    } catch (error) {
      setMessage(
        error instanceof ApiError && error.code === 'billing_not_configured'
          ? "Checkout isn't set up on this deployment yet."
          : error instanceof ApiError
            ? error.message
            : 'Something went wrong. Try again.',
      );
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="pricing">
      <div className="pricing__grid">
        {PLANS.map((plan) => {
          const spec = PLAN_SPECS[plan];
          const featured = plan === 'pass';
          return (
            <article key={plan} className={`price${featured ? ' price--featured' : ''}`}>
              <p className="t-eyebrow">{spec.name}</p>
              <p className="price__amount">
                <span className="price__value">{formatPrice(spec.priceCents)}</span>
                <span className="t-small t-muted">{spec.cadence}</span>
              </p>
              <p className="t-small t-muted">{spec.blurb}</p>
              <ul className="price__features" role="list">
                {spec.features.map((f) => (
                  <li key={f}>
                    <Icon name="check" size={16} /> {f}
                  </li>
                ))}
              </ul>
              <button
                type="button"
                className={`btn btn--pill btn--block ${featured ? 'btn--primary' : 'btn--secondary'}`}
                onClick={() => void choose(plan)}
                disabled={busy !== null}
              >
                {busy === plan && <span className="spinner" aria-hidden="true" />}
                {plan === 'free' ? 'Start a show — free' : plan === 'pass' ? 'Buy a Show Pass' : 'Start Studio'}
              </button>
            </article>
          );
        })}
      </div>
      {message && (
        <p className="callout" role="status">
          {message}
        </p>
      )}
      <p className="t-small t-faint pricing__note">
        Prices in US dollars. Payments are handled by Dodo Payments as merchant of record, so local taxes are included at checkout.
      </p>
    </div>
  );
}
