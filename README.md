# Standby

**The run of show that keeps running.** The show caller says go, and every screen in the building follows, even when the venue wifi doesn't.

Standby is a realtime, offline-first run of show for live events: conferences, galas, concerts, worship, corporate general sessions. Producers build the rundown together. A show caller fires cues against one authoritative clock. Crew phones, the stage timer and the client's laptop all follow, each with its own role-limited link.

## Why it exists

Live events still run on spreadsheets passed around the night before, or on hosted rundown tools that stop working when the venue network drops. The paid incumbents are proof people pay for this: LASSO Rundown (formerly Shoflo) starts at $1,099 a year for one user, and Rundown Studio charges $25 per event or $600 a year (their pricing pages, November 2026). Standby's angle is that the network is never trusted:

- **Edits never block on the network.** Every device holds the whole rundown in a CRDT and IndexedDB. Producers keep editing offline, and changes merge when the device reconnects.
- **The clock never forks.** Which cue is live is decided by one Durable Object per show, with sequence-checked commands, so two callers pressing GO at once advance the show exactly once.
- **Links, not accounts, for crew.** Owners hand out signed links per role and can revoke a whole role in one click.

## Features

- Collaborative rundown: segments, cues, breaks and section headers, with talent, department tags (LX, SQ, VID, GFX, CAM, STAGE, FLY), planned durations, scripts and notes. Live presence shows who is on which row.
- Show calling: GO, back, jump, hold and resume, end, with keyboard control. Live countdowns, overrun warnings and whole-show drift ("2:10 behind").
- Views for each job: the producer workspace (with a sticky GO bar on phones) and a full-screen stage timer.
- Roles: owner, producer, show caller (calls and writes notes only), crew, viewer. Enforced server-side on every frame.
- Show report API: planned against actual for every cue.
- Plans: Rehearsal (free), Show Pass ($29 per event, 30 days) and Studio ($49 a month), sold through Dodo Payments as merchant of record.

## Stack

Cloudflare Workers and Durable Objects (SQLite storage, WebSocket Hibernation API), Hono, Yjs and y-protocols, React 19, Vite, TypeScript (strict), Vitest in workerd through `@cloudflare/vitest-plugin`.

How it fits together, and the problems worth reading about (double-GO protection, CRDT ordering, permission checks on binary CRDT updates, hibernation without losing presence), is in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Run it

```sh
pnpm install
cp .dev.vars.example .dev.vars   # set SIGNING_SECRET to 32+ random characters
pnpm dev                         # app and Worker on http://localhost:5173
pnpm test                        # unit and Durable Object integration tests
```

Load test against a local Worker:

```sh
pnpm exec wrangler dev --port 8787
node scripts/loadtest.mjs --url http://localhost:8787 --devices 200 --editors 4
```

Results on one local `wrangler dev` (a laptop-class container, 200 followers, 4 editors making 150 edits each, November 2026):

| Measure | p50 | p95 | max |
|---|---|---|---|
| Connect and initial sync | 78 ms | 123 ms | 125 ms |
| GO reaching every device | 14 ms | 20 ms | 21 ms |
| A new cue reaching every device | 20 ms | 31 ms | 36 ms |

All 205 replicas, server included, ended byte-identical after 600 concurrent edits. After every socket dropped at once, all 200 devices were back in sync 2.0 s later, inside the 2 s reconnect jitter window. These are local numbers with no real network in between; run the script against a deployment for production figures.

Checkout needs Dodo Payments test-mode keys and two products (a one-time Show Pass and a Studio subscription) in `.dev.vars`. Without them, checkout answers `billing_not_configured` and everything else works.

## Deploy

```sh
pnpm exec wrangler secret put SIGNING_SECRET
pnpm exec wrangler secret put DODO_PAYMENTS_API_KEY        # and the other DODO_* values
pnpm run deploy
```

Point the Dodo webhook at `https://<your-domain>/api/billing/webhook` and set `APP_URL` in `wrangler.jsonc`.

## Roadmap

- Phone-first crew view filtered by department, and the show report screen with print and CSV export (the routes exist and open the main view for now).
- A live product preview on the landing page.
- A way for a workspace to recover the owner link of its own shows on a new device.

## License

MIT
