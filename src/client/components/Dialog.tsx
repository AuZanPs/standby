import { useEffect, useId, useRef, type ReactNode } from 'react';
import { Icon } from './Icon';

type DialogProps = {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: ReactNode;
  children?: ReactNode;
  footer?: ReactNode;
  variant?: 'center' | 'sheet';
  /** Block closing on Escape or backdrop (for required prompts). */
  required?: boolean;
};

/** A native modal dialog: focus trap, Escape and the top layer come for free. */
export function Dialog({ open, onClose, title, description, children, footer, variant = 'center', required }: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const descId = useId();

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);

  return (
    <dialog
      ref={ref}
      className={`dialog${variant === 'sheet' ? ' dialog--sheet' : ''}`}
      aria-labelledby={titleId}
      aria-describedby={description ? descId : undefined}
      onCancel={(event) => {
        event.preventDefault();
        if (!required) onClose();
      }}
      onClick={(event) => {
        if (!required && event.target === ref.current) onClose();
      }}
    >
      {open && (
        <>
          <div className="dialog__head">
            <div style={{ display: 'grid', gap: 6 }}>
              <h2 id={titleId} className="dialog__title">
                {title}
              </h2>
              {description && (
                <p id={descId} className="t-small t-muted">
                  {description}
                </p>
              )}
            </div>
            {!required && (
              <button type="button" className="btn btn--ghost btn--icon btn--sm" onClick={onClose} aria-label="Close">
                <Icon name="x" />
              </button>
            )}
          </div>
          {children && <div className="dialog__body">{children}</div>}
          {footer && <div className="dialog__foot">{footer}</div>}
        </>
      )}
    </dialog>
  );
}

type ConfirmProps = {
  open: boolean;
  title: string;
  body: ReactNode;
  confirmLabel: string;
  tone?: 'danger' | 'primary';
  onConfirm: () => void;
  onCancel: () => void;
};

export function Confirm({ open, title, body, confirmLabel, tone = 'danger', onConfirm, onCancel }: ConfirmProps) {
  return (
    <Dialog
      open={open}
      onClose={onCancel}
      title={title}
      description={body}
      footer={
        <>
          <button type="button" className="btn btn--secondary" onClick={onCancel} autoFocus>
            Cancel
          </button>
          <button
            type="button"
            className={tone === 'danger' ? 'btn btn--danger-solid' : 'btn btn--primary'}
            onClick={onConfirm}
          >
            {confirmLabel}
          </button>
        </>
      }
    />
  );
}
