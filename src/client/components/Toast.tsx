import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from 'react';
import { Icon } from './Icon';

type Tone = 'info' | 'error';
type ToastAction = { label: string; onClick: () => void };
type ToastItem = { id: number; message: string; tone: Tone; action?: ToastAction };
type ToastOptions = { tone?: Tone; action?: ToastAction };
type ToastApi = { show: (message: string, options?: Tone | ToastOptions) => void };

const ToastContext = createContext<ToastApi>({ show: () => {} });

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const next = useRef(1);
  const dismiss = useCallback((id: number) => setItems((list) => list.filter((t) => t.id !== id)), []);
  const show = useCallback(
    (message: string, options: Tone | ToastOptions = {}) => {
      const { tone = 'info', action } = typeof options === 'string' ? { tone: options } : options;
      const id = next.current++;
      // The same message twice in a row stays one toast.
      setItems((list) => [...list.filter((t) => t.message !== message), { id, message, tone, action }].slice(-3));
      window.setTimeout(() => dismiss(id), tone === 'error' || action ? 7000 : 4500);
    },
    [dismiss],
  );
  const api = useMemo(() => ({ show }), [show]);
  return (
    <ToastContext.Provider value={api}>
      {children}
      <div className="toasts" role="status" aria-live="polite" aria-atomic="false">
        {items.map((t) => (
          <div key={t.id} className={`toast${t.tone === 'error' ? ' toast--error' : ''}`}>
            <span className="toast__text">{t.message}</span>
            {t.action && (
              <button
                type="button"
                className="toast__action"
                onClick={() => {
                  t.action?.onClick();
                  dismiss(t.id);
                }}
              >
                {t.action.label}
              </button>
            )}
            <button type="button" className="toast__close" onClick={() => dismiss(t.id)} aria-label="Dismiss">
              <Icon name="x" size={16} />
            </button>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export const useToast = () => useContext(ToastContext);
