import type { ClockCommand, ClockError, ShowState } from './clock';
import type { Role } from './roles';
import type { Plan } from './plans';

/**
 * Wire protocol over one WebSocket per device.
 *
 * Binary frames carry Yjs, framed the way y-websocket does it:
 *   [varuint 0][y-protocols sync message]     document sync
 *   [varuint 1][y-protocols awareness update] presence
 *
 * Text frames carry JSON for everything that is not a CRDT: the clock, time
 * sync, and errors.
 */
export const MSG_SYNC = 0;
export const MSG_AWARENESS = 1;

/** Largest frame the server accepts. A whole rundown is far below this. */
export const MAX_FRAME_BYTES = 512 * 1024;

/** The token travels in this WebSocket subprotocol, never in the URL. */
export const PROTOCOL_PREFIX = 'standby.v1';
export const tokenProtocol = (token: string) => `${PROTOCOL_PREFIX}.${token}`;

export type ClientMessage =
  | { t: 'clock'; ref: string; cmd: ClockCommand }
  | { t: 'ping'; c: number };

export type Limits = { devices: number; editors: number };

export type ServerMessage =
  | {
      t: 'hello';
      role: Role;
      name: string;
      showId: string;
      plan: Plan;
      limits: Limits;
      clock: ShowState;
      serverTime: number;
    }
  | { t: 'clock'; state: ShowState; serverTime: number }
  | { t: 'clock_result'; ref: string; ok: true }
  | { t: 'clock_result'; ref: string; ok: false; error: ClockError | 'forbidden' }
  | { t: 'pong'; c: number; s: number }
  | { t: 'rejected'; reason: 'read_only' | 'scope' | 'too_large' | 'rate_limited' }
  | { t: 'error'; code: ErrorCode; message: string };

export type ErrorCode = 'unauthorized' | 'revoked' | 'full' | 'not_found' | 'bad_message';

/** Close codes the client reacts to. 4xxx are application codes. */
export const CLOSE = {
  revoked: 4001,
  full: 4002,
  unauthorized: 4003,
  notFound: 4004,
  policy: 4008,
} as const;

/** Codes after which reconnecting would only fail again. */
export const TERMINAL_CLOSE: readonly number[] = [CLOSE.revoked, CLOSE.unauthorized, CLOSE.notFound];
