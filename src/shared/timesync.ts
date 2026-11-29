/**
 * Clock offset estimation, NTP style. A client sends its time, the server
 * answers with its own, and the client measures the round trip. The sample
 * with the shortest round trip has the least queueing noise, so it wins.
 *
 *   offset = serverTime - (clientSent + rtt / 2)
 *   serverNow ≈ Date.now() + offset
 */
export type TimeSample = { clientSent: number; serverTime: number; clientReceived: number };

export type Offset = { offset: number; rtt: number; samples: number };

export function sampleOffset(s: TimeSample): { offset: number; rtt: number } {
  const rtt = Math.max(0, s.clientReceived - s.clientSent);
  return { offset: s.serverTime - (s.clientSent + rtt / 2), rtt };
}

/**
 * Best estimate from a window of samples: take the quarter with the lowest
 * round trip and average their offsets, which rejects the slow outliers a
 * congested venue network produces.
 */
export function estimateOffset(samples: readonly TimeSample[]): Offset | null {
  if (samples.length === 0) return null;
  const measured = samples.map(sampleOffset).sort((a, b) => a.rtt - b.rtt);
  const keep = measured.slice(0, Math.max(1, Math.ceil(measured.length / 4)));
  const offset = keep.reduce((sum, m) => sum + m.offset, 0) / keep.length;
  return { offset: Math.round(offset), rtt: Math.round(keep[0]!.rtt), samples: samples.length };
}

/** Format ms as a signed timecode: 1:02:03, 4:05, -0:12. */
export function formatDuration(ms: number, { signed = false }: { signed?: boolean } = {}): string {
  const negative = ms < 0;
  const total = Math.floor(Math.abs(ms) / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const body = h > 0 ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
  if (negative) return `-${body}`;
  return signed && ms > 0 ? `+${body}` : body;
}

/** Parse "1:30", "90", "1:02:03" or "2m 30s" into ms. Returns null if unreadable. */
export function parseDuration(input: string): number | null {
  const text = input.trim().toLowerCase();
  if (!text) return null;
  const units = text.match(/^(?:(\d+)\s*h)?\s*(?:(\d+)\s*m)?\s*(?:(\d+)\s*s)?$/);
  if (units && (units[1] || units[2] || units[3])) {
    return ((Number(units[1] ?? 0) * 60 + Number(units[2] ?? 0)) * 60 + Number(units[3] ?? 0)) * 1000;
  }
  if (!/^\d+(:\d{1,2}){0,2}$/.test(text)) return null;
  const parts = text.split(':').map(Number);
  if (parts.slice(1).some((p) => p >= 60)) return null;
  let seconds = 0;
  for (const p of parts) seconds = seconds * 60 + p;
  return seconds * 1000;
}
