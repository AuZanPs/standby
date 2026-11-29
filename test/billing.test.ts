import { SELF, env, evictDurableObject } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { verifyWebhook } from '../src/worker/billing';
import { CLOSE } from '../src/shared/protocol';
import { Peer, api, invite, newShow } from './peer';

const SECRET = 'whsec_d2ViaG9vay10ZXN0LXNlY3JldA==';

async function signed(body: string, id: string, ts = Math.floor(Date.now() / 1000)) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode('webhook-test-secret'), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${id}.${ts}.${body}`)));
  return { 'webhook-id': id, 'webhook-timestamp': String(ts), 'webhook-signature': `v1,${btoa(String.fromCharCode(...mac))}` };
}

async function deliver(event: unknown, id = crypto.randomUUID()) {
  const body = JSON.stringify(event);
  const res = await SELF.fetch('https://standby.test/api/billing/webhook', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(await signed(body, id)) },
    body,
  });
  return { status: res.status, json: (await res.json()) as { applied?: boolean; ignored?: boolean } };
}

const me = (token: string) => api<{ plan: string; planEndsAt: number | null; limits: { devices: number } }>('/api/workspaces/me', { token });

describe('billing', () => {
  it('verifies Standard Webhooks signatures and refuses replays outside the window', async () => {
    const body = '{"a":1}';
    const headers = await signed(body, 'msg_1');
    const h = { id: headers['webhook-id'], timestamp: headers['webhook-timestamp'], signature: headers['webhook-signature'] };
    expect(await verifyWebhook(SECRET, h, body)).toBe(true);
    expect(await verifyWebhook(SECRET, h, '{"a":2}')).toBe(false);
    expect(await verifyWebhook(SECRET, { ...h, signature: `v1,AAAA ${h.signature}` }, body)).toBe(true); // rotation
    expect(await verifyWebhook(SECRET, h, body, Date.now() + 10 * 60_000)).toBe(false);
  });

  it('rejects unsigned webhooks', async () => {
    const res = await SELF.fetch('https://standby.test/api/billing/webhook', { method: 'POST', body: '{}' });
    expect(res.status).toBe(401);
  });

  it('turns a Show Pass payment into a 30-day plan, once, and lifts show limits', async () => {
    const show = await newShow();
    const event = {
      type: 'payment.succeeded',
      timestamp: new Date().toISOString(),
      data: { payment_id: 'pay_1', product_cart: [{ product_id: 'pdt_pass', quantity: 1 }], metadata: { workspace_id: show.workspaceId } },
    };
    expect((await deliver(event, 'evt_pass')).json.applied).toBe(true);
    expect((await deliver(event, 'evt_pass')).json.applied).toBe(false); // retried delivery
    const info = await me(show.workspaceToken);
    expect(info.json.plan).toBe('pass');
    expect(info.json.planEndsAt! - Date.now()).toBeGreaterThan(29 * 86_400_000);

    // The show learned its new limit: a 7th device now gets in.
    await evictDurableObject(env.SHOW.get(env.SHOW.idFromName(show.showId)));
    const token = await invite(show.showId, show.ownerToken, 'viewer');
    const peers = await Promise.all(Array.from({ length: 7 }, (_, i) => new Peer(show.showId, token, `V${i}`).connect()));
    await Promise.all(peers.map((p) => p.waitSynced()));
    expect(peers.every((p) => p.closed?.code !== CLOSE.full)).toBe(true);
  });

  it('keeps a cancelled Studio subscription until the paid period ends; an older event never wins', async () => {
    const show = await newShow();
    const next = new Date(Date.now() + 20 * 86_400_000).toISOString();
    const base = { product_id: 'pdt_studio', next_billing_date: next, metadata: { workspace_id: show.workspaceId } };
    await deliver({ type: 'subscription.active', timestamp: new Date(Date.now() - 1000).toISOString(), data: base });
    expect((await me(show.workspaceToken)).json.plan).toBe('studio');
    await deliver({ type: 'subscription.cancelled', timestamp: new Date().toISOString(), data: base });
    expect((await me(show.workspaceToken)).json.plan).toBe('studio');
    // A late, older "expired" must not end it.
    await deliver({ type: 'subscription.expired', timestamp: new Date(Date.now() - 60_000).toISOString(), data: base });
    expect((await me(show.workspaceToken)).json.plan).toBe('studio');
    await deliver({ type: 'subscription.expired', timestamp: new Date(Date.now() + 1000).toISOString(), data: base });
    expect((await me(show.workspaceToken)).json.plan).toBe('free');
  });

  it('caps shows per plan', async () => {
    const show = await newShow();
    const second = await api('/api/shows', { token: show.workspaceToken, body: { title: 'Two' } });
    expect(second.status).toBe(201);
    const third = await api<{ error: string }>('/api/shows', { token: show.workspaceToken, body: { title: 'Three' } });
    expect(third.status).toBe(402);
    expect(third.json.error).toBe('show_limit');
  });

  it('ignores events for products it does not sell', async () => {
    const show = await newShow();
    const res = await deliver({
      type: 'payment.succeeded',
      timestamp: new Date().toISOString(),
      data: { product_cart: [{ product_id: 'pdt_other' }], metadata: { workspace_id: show.workspaceId } },
    });
    expect(res.json.ignored).toBe(true);
    expect((await me(show.workspaceToken)).json.plan).toBe('free');
  });
});
