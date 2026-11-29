import { isRole, type Role } from '../shared/roles';

/**
 * Signed, stateless links. A token is `base64url(json).base64url(hmac)`.
 * Revocation is by version: each show keeps a version per role, a token
 * carries the version it was minted at, and bumping the version kills every
 * older link of that role at once without a denylist.
 *
 * Only characters valid in a WebSocket subprotocol are used, so a token can
 * travel in `Sec-WebSocket-Protocol` instead of the URL.
 */

export type ShowClaims = { k: 'show'; s: string; r: Role; v: number; iat: number };
export type WorkspaceClaims = { k: 'ws'; w: string; iat: number };
export type Claims = ShowClaims | WorkspaceClaims;

const enc = new TextEncoder();
const keyCache = new Map<string, Promise<CryptoKey>>();

function importKey(secret: string) {
  let key = keyCache.get(secret);
  if (!key) {
    key = crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
    keyCache.set(secret, key);
  }
  return key;
}

export function b64url(bytes: Uint8Array): string {
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function fromB64url(text: string): Uint8Array<ArrayBuffer> {
  const padded = text.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (text.length % 4)) % 4);
  return Uint8Array.from(atob(padded), (c) => c.charCodeAt(0));
}

function assertSecret(secret: string | undefined): asserts secret is string {
  if (!secret || secret.length < 32) throw new Error('SIGNING_SECRET must be set to at least 32 characters');
}

export async function sign(secret: string | undefined, claims: Claims): Promise<string> {
  assertSecret(secret);
  const body = b64url(enc.encode(JSON.stringify(claims)));
  const mac = await crypto.subtle.sign('HMAC', await importKey(secret), enc.encode(body));
  return `${body}.${b64url(new Uint8Array(mac))}`;
}

export async function verify(secret: string | undefined, token: string | null | undefined): Promise<Claims | null> {
  assertSecret(secret);
  if (!token || token.length > 1024) return null;
  const dot = token.indexOf('.');
  if (dot <= 0 || dot !== token.lastIndexOf('.')) return null;
  const body = token.slice(0, dot);
  let mac: Uint8Array<ArrayBuffer>;
  try {
    mac = fromB64url(token.slice(dot + 1));
  } catch {
    return null;
  }
  // crypto.subtle.verify compares in constant time.
  const ok = await crypto.subtle.verify('HMAC', await importKey(secret), mac, enc.encode(body));
  if (!ok) return null;
  try {
    const claims = JSON.parse(new TextDecoder().decode(fromB64url(body))) as Record<string, unknown>;
    if (claims.k === 'show' && typeof claims.s === 'string' && isRole(claims.r) && Number.isInteger(claims.v)) {
      return claims as ShowClaims;
    }
    if (claims.k === 'ws' && typeof claims.w === 'string') return claims as WorkspaceClaims;
  } catch {
    // fall through
  }
  return null;
}

export async function verifyShow(secret: string | undefined, token: string | null | undefined, showId?: string) {
  const claims = await verify(secret, token);
  if (claims?.k !== 'show') return null;
  if (showId !== undefined && claims.s !== showId) return null;
  return claims;
}

export async function verifyWorkspace(secret: string | undefined, token: string | null | undefined) {
  const claims = await verify(secret, token);
  return claims?.k === 'ws' ? claims : null;
}

export const bearer = (header: string | null | undefined) => {
  const match = header?.match(/^Bearer\s+(\S+)$/i);
  return match ? match[1]! : null;
};
