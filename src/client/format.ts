import { formatDuration } from '../shared/timesync';

/** "19:30" or "7:30 pm" style text into ms after midnight. */
export function parseTimeOfDay(input: string): number | null {
  const text = input.trim().toLowerCase();
  const m = /^(\d{1,2})(?::(\d{2}))?(?::(\d{2}))?\s*(am|pm)?$/.exec(text);
  if (!m) return null;
  let h = Number(m[1]);
  const min = Number(m[2] ?? 0);
  const s = Number(m[3] ?? 0);
  if (m[4]) {
    if (h < 1 || h > 12) return null;
    if (m[4] === 'pm' && h !== 12) h += 12;
    if (m[4] === 'am' && h === 12) h = 0;
  }
  if (h > 23 || min > 59 || s > 59) return null;
  return ((h * 60 + min) * 60 + s) * 1000;
}

/** ms after midnight as 24-hour 19:33:15 (wraps past midnight). */
export function formatTimeOfDay(ms: number, { seconds = true } = {}): string {
  const day = 24 * 3600 * 1000;
  const t = Math.floor((((ms % day) + day) % day) / 1000);
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const s = t % 60;
  const hm = `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
  return seconds ? `${hm}:${String(s).padStart(2, '0')}` : hm;
}

/** A countdown that shows 1:00 at the start of a one-minute cue, not 0:59. */
export function formatCountdown(remainingMs: number): string {
  if (remainingMs >= 0) return formatDuration(Math.ceil(remainingMs / 1000) * 1000);
  return `+${formatDuration(-remainingMs)}`;
}

/** Positive drift means behind schedule. */
export function driftText(ms: number): { text: string; tone: 'on' | 'behind' | 'ahead' } {
  if (Math.abs(ms) < 1000) return { text: 'On time', tone: 'on' };
  if (ms > 0) return { text: `${formatDuration(ms)} behind`, tone: 'behind' };
  return { text: `${formatDuration(-ms)} ahead`, tone: 'ahead' };
}

/** Signed short drift for a table cell: +0:12, -0:30, 0:00. */
export function driftShort(ms: number): string {
  if (Math.abs(ms) < 1000) return '0:00';
  return ms > 0 ? `+${formatDuration(ms)}` : `-${formatDuration(-ms)}`;
}

export const formatDate = (ms: number) =>
  new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });

export const formatClockTime = (ms: number) =>
  new Date(ms).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' });

export const formatPrice = (cents: number) =>
  cents === 0 ? '$0' : `$${(cents / 100).toFixed(cents % 100 === 0 ? 0 : 2)}`;

export { formatDuration };
