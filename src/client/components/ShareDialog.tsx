import { useState } from 'react';
import { INVITE_ROLES, ROLE_LABEL, type InviteRole } from '../../shared/roles';
import { ApiError, createInvite, revokeInvites } from '../api';
import { showLink } from '../links';
import { Dialog } from './Dialog';
import { Icon } from './Icon';
import { useToast } from './Toast';

const ROLE_BLURB: Record<InviteRole, string> = {
  producer: 'Edits the rundown and calls the show.',
  caller: "Calls the show and writes calling notes. Can't change the running order.",
  crew: 'Follows along, filters by department, and marks standing by.',
  viewer: 'Read only, with no presence. For the stage timer, monitors and clients.',
};

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    let ok = false;
    try {
      ok = document.execCommand('copy');
    } catch {
      ok = false;
    }
    area.remove();
    return ok;
  }
}

export function CopyField({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="input-row">
      <input
        className="input input--mono"
        readOnly
        value={value}
        aria-label={label}
        onFocus={(event) => event.target.select()}
      />
      <button
        type="button"
        className="btn btn--secondary"
        onClick={async () => {
          if (await copyText(value)) {
            setCopied(true);
            window.setTimeout(() => setCopied(false), 1600);
          }
        }}
      >
        <Icon name={copied ? 'check' : 'copy'} />
        <span aria-live="polite">{copied ? 'Copied' : 'Copy'}</span>
      </button>
    </div>
  );
}

type RoleState = { token: string | null; busy: boolean; error: string | null; confirm: boolean };

const initial = (): Record<InviteRole, RoleState> =>
  Object.fromEntries(INVITE_ROLES.map((r) => [r, { token: null, busy: false, error: null, confirm: false }])) as Record<
    InviteRole,
    RoleState
  >;

export function ShareDialog({ open, onClose, showId, ownerToken }: { open: boolean; onClose: () => void; showId: string; ownerToken: string }) {
  const [roles, setRoles] = useState(initial);
  const toast = useToast();

  const patch = (role: InviteRole, next: Partial<RoleState>) =>
    setRoles((prev) => ({ ...prev, [role]: { ...prev[role], ...next } }));

  const create = async (role: InviteRole) => {
    patch(role, { busy: true, error: null });
    try {
      const { token } = await createInvite(showId, ownerToken, role);
      patch(role, { busy: false, token });
    } catch (error) {
      patch(role, { busy: false, error: error instanceof ApiError ? error.message : 'Could not create the link.' });
    }
  };

  const revoke = async (role: InviteRole) => {
    patch(role, { busy: true, error: null, confirm: false });
    try {
      await revokeInvites(showId, ownerToken, role);
      patch(role, { busy: false, token: null });
      toast.show(`Every ${ROLE_LABEL[role].toLowerCase()} link is off. Devices using one were disconnected.`);
    } catch (error) {
      patch(role, { busy: false, error: error instanceof ApiError ? error.message : 'Could not revoke the links.' });
    }
  };

  const quick: { key: string; title: string; body: string; role: InviteRole; view: 'timer' | 'crew'; icon: 'monitor' | 'phone' }[] = [
    { key: 'timer', title: 'Stage timer', body: 'Full-screen countdown for a confidence monitor.', role: 'viewer', view: 'timer', icon: 'monitor' },
    { key: 'crew', title: 'Crew view', body: 'Phone-first view with a department filter.', role: 'crew', view: 'crew', icon: 'phone' },
  ];

  return (
    <Dialog
      open={open}
      onClose={onClose}
      variant="sheet"
      title="Share this show"
      description="Each link carries one role. Anyone with a link can open the show with that role, so send it only to the people who need it."
    >
      <div className="share">
        {INVITE_ROLES.map((role) => {
          const state = roles[role];
          return (
            <section key={role} className="share__role" aria-labelledby={`share-${role}`}>
              <div className="share__head">
                <div>
                  <h3 id={`share-${role}`} className="t-label">
                    {ROLE_LABEL[role]}
                  </h3>
                  <p className="t-small t-muted">{ROLE_BLURB[role]}</p>
                </div>
                {!state.token && (
                  <button type="button" className="btn btn--secondary" onClick={() => create(role)} disabled={state.busy}>
                    {state.busy ? <span className="spinner" aria-hidden="true" /> : <Icon name="link" />}
                    Create link
                  </button>
                )}
              </div>
              {state.token && <CopyField value={showLink(showId, state.token)} label={`${ROLE_LABEL[role]} link`} />}
              {state.error && <p className="field__error" role="alert">{state.error}</p>}
              {state.confirm ? (
                <div className="callout callout--error">
                  <div className="callout__body">
                    <p className="callout__title">Revoke every {ROLE_LABEL[role].toLowerCase()} link?</p>
                    <p>Links you already sent stop working and those devices disconnect now. You can create a new link afterwards.</p>
                    <div style={{ display: 'flex', gap: 'var(--s2)', marginTop: 'var(--s2)', flexWrap: 'wrap' }}>
                      <button type="button" className="btn btn--danger-solid" onClick={() => revoke(role)}>
                        Revoke links
                      </button>
                      <button type="button" className="btn btn--secondary" onClick={() => patch(role, { confirm: false })}>
                        Keep them
                      </button>
                    </div>
                  </div>
                </div>
              ) : (
                <button type="button" className="share__revoke" onClick={() => patch(role, { confirm: true })} disabled={state.busy}>
                  Revoke all {ROLE_LABEL[role].toLowerCase()} links
                </button>
              )}
            </section>
          );
        })}

        <section className="share__quick" aria-labelledby="share-quick">
          <h3 id="share-quick" className="t-eyebrow">
            Screens
          </h3>
          {quick.map((q) => {
            const token = roles[q.role].token;
            const link = token ? showLink(showId, token, q.view) : null;
            return (
              <div key={q.key} className="share__screen">
                <div className="share__screen-head">
                  <span className="share__screen-icon" aria-hidden="true">
                    <Icon name={q.icon} />
                  </span>
                  <div style={{ flex: 1 }}>
                    <p className="t-label">{q.title}</p>
                    <p className="t-small t-muted">{q.body}</p>
                  </div>
                  {link ? (
                    <a className="btn btn--ghost btn--icon" href={link} target="_blank" rel="noopener" aria-label={`Open ${q.title} in a new tab`} title="Open in a new tab">
                      <Icon name="external" />
                    </a>
                  ) : (
                    <button type="button" className="btn btn--secondary" onClick={() => create(q.role)} disabled={roles[q.role].busy}>
                      Get link
                    </button>
                  )}
                </div>
                {link && <CopyField value={link} label={`${q.title} link`} />}
              </div>
            );
          })}
        </section>
      </div>
    </Dialog>
  );
}
