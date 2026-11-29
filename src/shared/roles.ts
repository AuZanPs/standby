/**
 * Who can do what in a show. A role is fixed when a link is issued and is
 * enforced by the show's Durable Object, never by the browser.
 *
 *  owner     everything, including issuing and revoking links
 *  producer  edits the rundown and calls the show
 *  caller    calls the show (GO, hold, back) and edits notes, not structure
 *  crew      follows the show, appears in presence, marks "standing by"
 *  viewer    read-only follow link (stage timer, client screens); no presence
 */
export const ROLES = ['owner', 'producer', 'caller', 'crew', 'viewer'] as const;
export type Role = (typeof ROLES)[number];

/** Roles an owner can mint links for. Owner links come only from show creation. */
export const INVITE_ROLES = ['producer', 'caller', 'crew', 'viewer'] as const;
export type InviteRole = (typeof INVITE_ROLES)[number];

export const isRole = (value: unknown): value is Role =>
  typeof value === 'string' && (ROLES as readonly string[]).includes(value);

export const isInviteRole = (value: unknown): value is InviteRole =>
  typeof value === 'string' && (INVITE_ROLES as readonly string[]).includes(value);

/** May change the structure of the rundown: add, remove, reorder, retime cues. */
export const canEditRundown = (role: Role) => role === 'owner' || role === 'producer';

/** May send any Yjs update at all. Callers may edit notes; the DO checks the scope. */
export const canWriteDoc = (role: Role) => canEditRundown(role) || role === 'caller';

/** May move the show clock. */
export const canCall = (role: Role) => role === 'owner' || role === 'producer' || role === 'caller';

/** May issue and revoke invite links. */
export const canManage = (role: Role) => role === 'owner';

/** Shows up in presence (avatars, cursors, standing-by). */
export const hasPresence = (role: Role) => role !== 'viewer';

export const ROLE_LABEL: Record<Role, string> = {
  owner: 'Owner',
  producer: 'Producer',
  caller: 'Show caller',
  crew: 'Crew',
  viewer: 'Viewer',
};
