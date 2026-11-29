import { Hono } from 'hono';
import type { Context } from 'hono';
import { PROTOCOL_PREFIX } from '../shared/protocol';
import { canManage, isInviteRole } from '../shared/roles';
import { MAX_TITLE } from '../shared/rundown';
import { billingReady, createCheckout, entitlementFrom, verifyWebhook } from './billing';
import type { Env } from './env';
import { b64url, bearer, sign, verifyShow, verifyWorkspace } from './token';

export { ShowRoom } from './show-room';
export { Workspace } from './workspace';

const app = new Hono<{ Bindings: Env }>();

const newId = () => b64url(crypto.getRandomValues(new Uint8Array(12)));
const showStub = (env: Env, id: string) => env.SHOW.get(env.SHOW.idFromName(id));
const workspaceStub = (env: Env, id: string) => env.WORKSPACE.get(env.WORKSPACE.idFromName(id));
const cleanTitle = (value: unknown) =>
  (typeof value === 'string' ? value : '').replace(/\s+/g, ' ').trim().slice(0, MAX_TITLE) || 'Untitled show';

type Ctx = Context<{ Bindings: Env }>;
const fail = (c: Ctx, status: 400 | 401 | 402 | 403 | 404 | 409 | 426 | 503, error: string) => c.json({ error }, status);

async function body(c: Ctx): Promise<Record<string, unknown>> {
  try {
    const value = await c.req.json();
    return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

app.use('/api/*', async (c, next) => {
  await next();
  c.header('Cache-Control', 'no-store');
  c.header('X-Content-Type-Options', 'nosniff');
  c.header('Referrer-Policy', 'no-referrer');
});

app.get('/api/health', (c) => c.json({ ok: true }));

// ─── workspaces ──────────────────────────────────────────────────────

app.post('/api/workspaces', async (c) => {
  const id = newId();
  await workspaceStub(c.env, id).create(id);
  return c.json({ workspaceId: id, token: await sign(c.env.SIGNING_SECRET, { k: 'ws', w: id, iat: Date.now() }) }, 201);
});

app.get('/api/workspaces/me', async (c) => {
  const claims = await verifyWorkspace(c.env.SIGNING_SECRET, bearer(c.req.header('Authorization')));
  if (!claims) return fail(c, 401, 'unauthorized');
  const stub = workspaceStub(c.env, claims.w);
  if (!(await stub.exists())) return fail(c, 404, 'not_found');
  return c.json(await stub.info());
});

// ─── shows ───────────────────────────────────────────────────────────

app.post('/api/shows', async (c) => {
  const claims = await verifyWorkspace(c.env.SIGNING_SECRET, bearer(c.req.header('Authorization')));
  if (!claims) return fail(c, 401, 'unauthorized');
  const workspace = workspaceStub(c.env, claims.w);
  if (!(await workspace.exists())) return fail(c, 404, 'not_found');
  const title = cleanTitle((await body(c)).title);
  const showId = newId();
  const slot = await workspace.addShow(showId, title);
  if (!slot.ok) return fail(c, 402, slot.error);
  await showStub(c.env, showId).init({ id: showId, workspaceId: claims.w, title, plan: slot.plan });
  const ownerToken = await sign(c.env.SIGNING_SECRET, { k: 'show', s: showId, r: 'owner', v: 0, iat: Date.now() });
  return c.json({ showId, ownerToken }, 201);
});

/** Resolve a show token, checking it still matches the show's link version. */
async function authShow(c: Ctx) {
  const id = c.req.param('id') ?? '';
  const claims = await verifyShow(c.env.SIGNING_SECRET, bearer(c.req.header('Authorization')), id);
  if (!claims) return null;
  const stub = showStub(c.env, id);
  const info = await stub.info();
  if (!info) return null;
  if (claims.r !== 'owner' && info.versions[claims.r] !== claims.v) return null;
  return { claims, stub, info };
}

app.get('/api/shows/:id', async (c) => {
  const auth = await authShow(c);
  if (!auth) return fail(c, 401, 'unauthorized');
  return c.json({ id: auth.info.id, title: auth.info.title, role: auth.claims.r, workspaceId: auth.info.workspaceId });
});

app.post('/api/shows/:id/invites', async (c) => {
  const auth = await authShow(c);
  if (!auth) return fail(c, 401, 'unauthorized');
  if (!canManage(auth.claims.r)) return fail(c, 403, 'forbidden');
  const role = (await body(c)).role;
  if (!isInviteRole(role)) return fail(c, 400, 'bad_role');
  const v = await auth.stub.roleVersion(role);
  const token = await sign(c.env.SIGNING_SECRET, { k: 'show', s: auth.info.id, r: role, v, iat: Date.now() });
  return c.json({ role, token }, 201);
});

app.post('/api/shows/:id/invites/:role/revoke', async (c) => {
  const auth = await authShow(c);
  if (!auth) return fail(c, 401, 'unauthorized');
  if (!canManage(auth.claims.r)) return fail(c, 403, 'forbidden');
  const role = c.req.param('role');
  if (!isInviteRole(role)) return fail(c, 400, 'bad_role');
  return c.json({ role, version: await auth.stub.revoke(role) });
});

app.get('/api/shows/:id/report', async (c) => {
  const auth = await authShow(c);
  if (!auth) return fail(c, 401, 'unauthorized');
  if (auth.claims.r === 'viewer') return fail(c, 403, 'forbidden');
  return c.json(await auth.stub.report());
});

/**
 * WebSocket upgrade. The token arrives as a subprotocol
 * (`standby.v1.<token>`) so it never appears in a URL or an access log. The
 * Worker checks the signature, then hands verified claims to the show's
 * Durable Object in headers only it can set.
 */
app.get('/api/shows/:id/ws', async (c) => {
  if (c.req.header('Upgrade')?.toLowerCase() !== 'websocket') return fail(c, 426, 'expected_websocket');
  const id = c.req.param('id');
  const offered = (c.req.header('Sec-WebSocket-Protocol') ?? '').split(',').map((p) => p.trim());
  const token = offered.find((p) => p.startsWith(`${PROTOCOL_PREFIX}.`))?.slice(PROTOCOL_PREFIX.length + 1);
  const claims = await verifyShow(c.env.SIGNING_SECRET, token, id);
  if (!claims) return fail(c, 401, 'unauthorized');
  const name = (c.req.query('name') ?? '').replace(/[^\p{L}\p{N} .'_-]/gu, '').trim().slice(0, 40);
  const headers = new Headers(c.req.raw.headers);
  headers.set('X-Standby-Role', claims.r);
  headers.set('X-Standby-Version', String(claims.v));
  headers.set('X-Standby-Name', name);
  return showStub(c.env, id).fetch(new Request(c.req.raw.url, { headers }));
});

// ─── billing ─────────────────────────────────────────────────────────

app.post('/api/billing/checkout', async (c) => {
  const claims = await verifyWorkspace(c.env.SIGNING_SECRET, bearer(c.req.header('Authorization')));
  if (!claims) return fail(c, 401, 'unauthorized');
  if (!billingReady(c.env)) return fail(c, 503, 'billing_not_configured');
  const plan = (await body(c)).plan;
  if (plan !== 'pass' && plan !== 'studio') return fail(c, 400, 'bad_plan');
  const session = await createCheckout(c.env, { plan, workspaceId: claims.w });
  return c.json({ url: session.checkout_url });
});

app.post('/api/billing/webhook', async (c) => {
  if (!billingReady(c.env)) return fail(c, 503, 'billing_not_configured');
  const raw = await c.req.text();
  const headers = {
    id: c.req.header('webhook-id') ?? null,
    timestamp: c.req.header('webhook-timestamp') ?? null,
    signature: c.req.header('webhook-signature') ?? null,
  };
  if (!(await verifyWebhook(c.env.DODO_PAYMENTS_WEBHOOK_KEY!, headers, raw))) return fail(c, 401, 'bad_signature');
  let event: { type: string; timestamp: string; data: Record<string, unknown> };
  try {
    event = JSON.parse(raw);
  } catch {
    return fail(c, 400, 'bad_body');
  }
  const mapped = entitlementFrom(c.env, event);
  // Acknowledge events we don't act on, so Dodo stops retrying them.
  if (!mapped) return c.json({ ok: true, ignored: true });
  const workspace = workspaceStub(c.env, mapped.workspaceId);
  if (!(await workspace.exists())) return c.json({ ok: true, ignored: true });
  const applied = await workspace.applyBilling({ id: headers.id!, type: event.type, entitlement: mapped.entitlement, at: mapped.at });
  return c.json({ ok: true, applied });
});

app.all('/api/*', (c) => fail(c, 404, 'not_found'));

export default app;
