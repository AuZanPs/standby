import { DurableObject } from 'cloudflare:workers';
import { PASS_DAYS, PLAN_SPECS, type Plan } from '../shared/plans';
import type { Env } from './env';

/**
 * A workspace is the billing account: it owns shows and holds the plan.
 * Payments arrive as webhooks, may arrive twice or out of order, and are
 * applied idempotently by webhook id, with later events winning.
 */

export type WorkspaceInfo = {
  id: string;
  plan: Plan;
  planEndsAt: number | null;
  limits: { devices: number; editors: number; shows: number };
  shows: { id: string; title: string; createdAt: number }[];
};

export type Entitlement =
  | { kind: 'pass'; paidAt: number }
  | { kind: 'studio'; periodEndsAt: number; cancelled: boolean }
  | { kind: 'studio_ended' };

const DAY = 86_400_000;
/** A failed renewal keeps Studio on this long while Dodo retries. */
const GRACE_MS = 3 * DAY;

export class Workspace extends DurableObject<Env> {
  private sql: SqlStorage;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS shows (id TEXT PRIMARY KEY, title TEXT NOT NULL, created_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS billing_events (id TEXT PRIMARY KEY, type TEXT NOT NULL, at INTEGER NOT NULL);
    `);
  }

  private get<T>(key: string): T | null {
    const row = this.sql.exec<{ value: string }>('SELECT value FROM kv WHERE key = ?', key).toArray()[0];
    return row ? (JSON.parse(row.value) as T) : null;
  }

  private put(key: string, value: unknown) {
    this.sql.exec('INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, JSON.stringify(value));
  }

  async create(id: string) {
    if (!this.get('id')) {
      this.put('id', id);
      this.put('createdAt', Date.now());
    }
    return this.info();
  }

  async exists() {
    return Boolean(this.get('id'));
  }

  /** The plan in force at `now`, from the stored entitlement. */
  plan(now = Date.now()): { plan: Plan; endsAt: number | null } {
    const ent = this.get<Entitlement>('entitlement');
    if (!ent) return { plan: 'free', endsAt: null };
    if (ent.kind === 'pass') {
      const endsAt = ent.paidAt + PASS_DAYS * DAY;
      return now < endsAt ? { plan: 'pass', endsAt } : { plan: 'free', endsAt: null };
    }
    if (ent.kind === 'studio') {
      const until = ent.periodEndsAt + (ent.cancelled ? 0 : GRACE_MS);
      return now < until ? { plan: 'studio', endsAt: ent.periodEndsAt } : { plan: 'free', endsAt: null };
    }
    return { plan: 'free', endsAt: null };
  }

  async info(now = Date.now()): Promise<WorkspaceInfo> {
    const { plan, endsAt } = this.plan(now);
    const spec = PLAN_SPECS[plan];
    return {
      id: this.get<string>('id') ?? '',
      plan,
      planEndsAt: endsAt,
      limits: { devices: spec.devices, editors: spec.editors, shows: spec.shows },
      shows: this.sql
        .exec<{ id: string; title: string; created_at: number }>('SELECT id, title, created_at FROM shows ORDER BY created_at DESC')
        .toArray()
        .map((r) => ({ id: r.id, title: r.title, createdAt: r.created_at })),
    };
  }

  /** Reserve a slot for a new show, or refuse when the plan's cap is reached. */
  async addShow(id: string, title: string): Promise<{ ok: true; plan: Plan } | { ok: false; error: 'show_limit' }> {
    const { plan } = this.plan();
    const count = this.sql.exec<{ n: number }>('SELECT COUNT(*) AS n FROM shows').one().n;
    if (count >= PLAN_SPECS[plan].shows) return { ok: false, error: 'show_limit' };
    this.sql.exec('INSERT OR IGNORE INTO shows (id, title, created_at) VALUES (?, ?, ?)', id, title, Date.now());
    return { ok: true, plan };
  }

  async renameShow(id: string, title: string) {
    this.sql.exec('UPDATE shows SET title = ? WHERE id = ?', title.slice(0, 160), id);
  }

  /**
   * Apply one billing event. Returns false if this webhook was seen before,
   * so a retried delivery changes nothing.
   */
  async applyBilling(event: { id: string; type: string; entitlement: Entitlement; at: number }): Promise<boolean> {
    const seen = this.sql.exec('SELECT 1 FROM billing_events WHERE id = ?', event.id).toArray().length > 0;
    if (seen) return false;
    const lastAt = this.get<number>('entitlementAt') ?? 0;
    const before = this.plan().plan;
    this.ctx.storage.transactionSync(() => {
      this.sql.exec('INSERT INTO billing_events (id, type, at) VALUES (?, ?, ?)', event.id, event.type, event.at);
      // Out-of-order delivery: an older event never overwrites a newer one.
      if (event.at >= lastAt) {
        this.put('entitlement', event.entitlement);
        this.put('entitlementAt', event.at);
      }
    });
    const after = this.plan().plan;
    if (after !== before) await this.pushPlan(after);
    return true;
  }

  /** Tell every show its new limits, so the next device to join gets them. */
  private async pushPlan(plan: Plan) {
    const ids = this.sql.exec<{ id: string }>('SELECT id FROM shows').toArray();
    await Promise.allSettled(ids.map(({ id }) => this.env.SHOW.get(this.env.SHOW.idFromName(id)).setPlan(plan)));
  }
}
