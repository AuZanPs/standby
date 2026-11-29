/**
 * Dodo Payments over fetch (no SDK in Workers). Dodo is the merchant of
 * record, so it handles tax and invoices; this Worker only opens hosted
 * checkouts and turns verified webhooks into entitlements.
 *
 * Test mode unless DODO_PAYMENTS_ENVIRONMENT is `live_mode`.
 */
import type { Env } from './env';
import type { Entitlement } from './workspace';

const TOLERANCE_S = 5 * 60;

export const billingReady = (env: Env) =>
  Boolean(env.DODO_PAYMENTS_API_KEY && env.DODO_PAYMENTS_WEBHOOK_KEY && env.DODO_PRODUCT_PASS && env.DODO_PRODUCT_STUDIO);

const apiBase = (env: Env) =>
  env.DODO_PAYMENTS_ENVIRONMENT === 'live_mode' ? 'https://live.dodopayments.com' : 'https://test.dodopayments.com';

export async function createCheckout(env: Env, input: { plan: 'pass' | 'studio'; workspaceId: string }) {
  const productId = input.plan === 'pass' ? env.DODO_PRODUCT_PASS : env.DODO_PRODUCT_STUDIO;
  const res = await fetch(`${apiBase(env)}/checkouts`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${env.DODO_PAYMENTS_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      product_cart: [{ product_id: productId, quantity: 1 }],
      return_url: `${env.APP_URL}/app?checkout=done`,
      metadata: { workspace_id: input.workspaceId, plan: input.plan },
    }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`dodo_${res.status}`);
  return (await res.json()) as { session_id: string; checkout_url: string };
}

/**
 * Standard Webhooks: `webhook-signature` holds space-separated `v1,<base64>`
 * values, each HMAC-SHA256 of `${id}.${timestamp}.${body}` keyed with the
 * base64 part of the `whsec_` secret. Several appear while a secret rotates.
 */
export async function verifyWebhook(
  secret: string,
  headers: { id: string | null; timestamp: string | null; signature: string | null },
  body: string,
  now = Date.now(),
) {
  const { id, timestamp, signature } = headers;
  if (!id || !timestamp || !signature) return false;
  const seconds = Number(timestamp);
  if (!Number.isInteger(seconds) || Math.abs(now / 1000 - seconds) > TOLERANCE_S) return false;
  let keyBytes: Uint8Array<ArrayBuffer>;
  try {
    keyBytes = Uint8Array.from(atob(secret.replace(/^whsec_/, '')), (c) => c.charCodeAt(0));
  } catch {
    return false;
  }
  if (keyBytes.length === 0) return false;
  const key = await crypto.subtle.importKey('raw', keyBytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
  const data = new TextEncoder().encode(`${id}.${timestamp}.${body}`);
  for (const part of signature.split(' ')) {
    const [version, value] = part.split(',');
    if (version !== 'v1' || !value) continue;
    let mac: Uint8Array<ArrayBuffer>;
    try {
      mac = Uint8Array.from(atob(value), (c) => c.charCodeAt(0));
    } catch {
      continue;
    }
    if (await crypto.subtle.verify('HMAC', key, mac, data)) return true;
  }
  return false;
}

type DodoEvent = { type: string; timestamp: string; data: Record<string, unknown> };

/**
 * Map a Dodo event to the workspace it belongs to and the entitlement it
 * grants. Events this product does not act on map to null.
 */
export function entitlementFrom(env: Env, event: DodoEvent): { workspaceId: string; entitlement: Entitlement; at: number } | null {
  const data = event.data ?? {};
  const metadata = (data.metadata ?? {}) as Record<string, unknown>;
  const workspaceId = typeof metadata.workspace_id === 'string' ? metadata.workspace_id : null;
  const at = Date.parse(event.timestamp);
  if (!workspaceId || Number.isNaN(at)) return null;

  if (event.type === 'payment.succeeded') {
    const cart = (data.product_cart ?? []) as { product_id?: string }[];
    // Subscription payments are handled by subscription events.
    if (data.subscription_id) return null;
    if (!cart.some((item) => item.product_id === env.DODO_PRODUCT_PASS)) return null;
    return { workspaceId, at, entitlement: { kind: 'pass', paidAt: at } };
  }
  if (event.type === 'subscription.active' || event.type === 'subscription.renewed' || event.type === 'subscription.updated') {
    if (data.product_id !== env.DODO_PRODUCT_STUDIO) return null;
    const next = Date.parse(String(data.next_billing_date ?? ''));
    if (Number.isNaN(next)) return null;
    return {
      workspaceId,
      at,
      entitlement: { kind: 'studio', periodEndsAt: next, cancelled: data.cancel_at_next_billing_date === true },
    };
  }
  if (event.type === 'subscription.cancelled' || event.type === 'subscription.expired' || event.type === 'subscription.failed') {
    if (data.product_id !== env.DODO_PRODUCT_STUDIO) return null;
    const next = Date.parse(String(data.next_billing_date ?? ''));
    // Cancelled keeps access to the end of the paid period; expired or failed ends it.
    if (event.type === 'subscription.cancelled' && !Number.isNaN(next)) {
      return { workspaceId, at, entitlement: { kind: 'studio', periodEndsAt: next, cancelled: true } };
    }
    return { workspaceId, at, entitlement: { kind: 'studio_ended' } };
  }
  return null;
}
