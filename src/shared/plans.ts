/**
 * What each plan includes. The Durable Object enforces the device and editor
 * limits when a device connects; the landing page reads the same table.
 */
export const PLANS = ['free', 'pass', 'studio'] as const;
export type Plan = (typeof PLANS)[number];

export type PlanSpec = {
  name: string;
  /** Price in US cents, for display. Dodo Payments charges its own product price. */
  priceCents: number;
  cadence: 'forever' | 'per event' | 'per month';
  devices: number;
  editors: number;
  shows: number;
  blurb: string;
  features: string[];
};

export const PLAN_SPECS: Record<Plan, PlanSpec> = {
  free: {
    name: 'Rehearsal',
    priceCents: 0,
    cadence: 'forever',
    devices: 6,
    editors: 2,
    shows: 2,
    blurb: 'For a run-through or a small room.',
    features: ['Two shows', 'Six connected devices', 'Stage timer and crew view', 'Works offline'],
  },
  pass: {
    name: 'Show Pass',
    priceCents: 2900,
    cadence: 'per event',
    devices: 60,
    editors: 8,
    shows: 10,
    blurb: 'One event, 30 days, no subscription.',
    features: ['Sixty devices on one show', 'Eight editors', 'Revocable role links', 'Show report export'],
  },
  studio: {
    name: 'Studio',
    priceCents: 4900,
    cadence: 'per month',
    devices: 250,
    editors: 25,
    shows: 1000,
    blurb: 'For production companies running shows every week.',
    features: ['250 devices per show', 'Unlimited shows', 'Twenty-five editors', 'Priority support'],
  },
};

export const isPlan = (value: unknown): value is Plan =>
  typeof value === 'string' && (PLANS as readonly string[]).includes(value);

/** A Show Pass lasts this long from payment. */
export const PASS_DAYS = 30;
