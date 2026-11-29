# Architecture

Standby runs a live show from one shared rundown. Producers edit it together, a show caller fires cues, and every device in the building (crew phones, the stage timer, the client's laptop) follows within a few hundred milliseconds. Venue networks are bad, so every device keeps working offline and merges when it comes back.

```
 browser ──┐  WebSocket (token in Sec-WebSocket-Protocol)
 browser ──┼──► Worker (Hono) ──► ShowRoom Durable Object (one per show)
 browser ──┘        │                ├─ Y.Doc (rundown CRDT)
                    │                ├─ show clock (authoritative, seq-checked)
                    │                ├─ awareness (presence)
                    │                └─ SQLite: update log + chunked snapshot + clock
                    └──► Workspace Durable Object (one per billing account)
                                     ├─ plan / entitlement
                                     ├─ shows list
                                     └─ processed webhook ids
```

## Two kinds of state

**The rundown merges.** It is a Yjs document. Two producers can retime the same cue, type into the same script, or reorder rows while one of them is offline, and every replica converges to the same result.

**The clock does not merge.** "Which cue is live" has exactly one right answer, so it lives outside the CRDT, in the Durable Object, which is single-threaded. Every clock command carries the sequence number the device last saw (`expectSeq`). The object applies it only if that number is still current. When two callers press GO on the same state, one advances the show and the other gets `stale` plus the current state. The show never skips a cue. See `src/shared/clock.ts`, a pure reducer with unit tests.

Clients estimate their offset from server time NTP-style (`src/shared/timesync.ts`): a burst of pings on connect, then one a minute. The lowest-latency quarter of samples is averaged, so a congested network does not skew countdowns. Countdowns are computed locally from server timestamps, so every screen ticks in step without a message per second.

## Rundown model and conflicts

Cues are stored in a `Y.Map` keyed by id, each with a fractional `order` key, not in a `Y.Array`. A move in a Y.Array is a delete plus an insert, so two people dragging the same cue at once would produce two copies. With an order key, a move is one field write, and concurrent moves resolve last-writer-wins to one position. Concurrent inserts into the same gap can produce equal keys. Ties break on the cue id so every replica sorts identically, and the next move into a collapsed gap spreads the run out first.

Deletes are soft (`deletedAt`). An edit racing a delete is kept, and the cue can be restored from the trash with the edit inside.

## Permissions

Links are HMAC-signed, stateless tokens (`src/worker/token.ts`) with a role and a version. Revoking a role bumps its version in the show's storage, which kills every older link of that role at once and closes the connected sockets with code 4001. There is no denylist to grow.

The Durable Object enforces roles on every frame, never trusting the browser:

| Role | Rundown | Notes | Clock | Presence |
|---|---|---|---|---|
| owner, producer | write | write | call | yes |
| caller | read | write | call | yes |
| crew | read | read | no | yes |
| viewer | read | read | no | no |

A show caller may write cue notes and nothing else. Proving that a binary Yjs update touches only notes is awkward to do by decoding it, so the object applies the update to a scratch copy and compares a projection of everything except notes before and after. If anything else changed, the update is refused before it reaches the real document or anyone's screen.

The token travels as a WebSocket subprotocol (`standby.v1.<token>`), so it never appears in a URL or an access log. In the browser the link keeps it in the URL fragment, which is never sent to the server.

## Hibernation

Sockets use the WebSocket Hibernation API. Between messages the object can be evicted while every socket stays open, and you pay for nothing while a show sits in standby. Making that safe took three things:

- **Durable state is in SQLite.** The constructor rebuilds the Y.Doc from the snapshot plus the update log inside `blockConcurrencyWhile`, so no message is handled against a half-loaded document.
- **Per-socket state is in the socket's attachment**: role, name, link version, the awareness client ids it speaks for, and its last presence update (when under 1.4 KB). After a wake, presence is rebuilt from attachments.
- **No timers.** `y-protocols` Awareness starts a 3-second interval to expire stale peers, and an interval keeps an object awake and billed. The server clears it and removes a peer's presence when its socket closes instead. Liveness pings use `setWebSocketAutoResponse`, so the runtime answers `ping` with `pong` without waking the object.

## Persistence

Every accepted update is appended to `doc_updates`. After 400 updates or 768 KB, the log is folded into a snapshot in one transaction. SQLite values are capped near 2 MB, so snapshots are stored in 1 MB chunks. The log is also folded when the last device leaves. The clock is a single JSON row written on every accepted command.

## Reconnects and offline

The client (`src/client/sync/connection.ts`) persists the document to IndexedDB, so a reload with no network still opens the show. On reconnect, sync step 1 and step 2 exchange state vectors in both directions, which carries everything made offline up to the server and everything missed down to the device. Backoff is exponential with full jitter, so a room of devices that lost wifi together does not reconnect in lockstep. The client reconnects immediately on `online` and when the tab becomes visible.

The server rate-limits each socket (token bucket, 60/s, burst 300). Dropping a Yjs update would leave a device silently diverged, so a rate-limited binary frame closes the socket instead. The client reconnects and the next sync resends what it still has.

## Plans and billing

A workspace is the billing account. Dodo Payments is the merchant of record. The Worker opens hosted checkouts and verifies webhooks (Standard Webhooks, HMAC-SHA256, 5-minute replay window, multiple signatures during key rotation). Webhooks are applied idempotently by webhook id, and an older event never overwrites a newer entitlement, so retries and out-of-order deliveries are safe. When the plan changes, the workspace pushes the new limits to each of its shows. Each show enforces its device and editor limits when a device connects, and the owner can always get in.

## Testing

- `test/clock.test.ts`, `test/rundown.test.ts`: the reducer, CRDT conflict cases (concurrent move, colliding inserts, edit-vs-delete, concurrent typing), time sync and timecode parsing.
- `test/show-room.test.ts`: the real Worker and Durable Object in workerd through `@cloudflare/vitest-plugin`, driven by test peers that speak the browser's protocol. Covers convergence, read-only refusal, caller scope, double GO, offline merge, eviction and wake (document, clock and hibernated sockets), compaction, presence, revocation, plan limits, token tampering, time sync and the show report.
- `test/billing.test.ts`: signature verification, idempotency, out-of-order events, plan limits reaching shows.
- `scripts/loadtest.mjs`: hundreds of devices against `wrangler dev` or a deployment, measuring connect time, GO and edit fan-out percentiles, convergence under concurrent editors, and a reconnect storm.
