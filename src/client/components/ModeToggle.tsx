import { useMode } from '../hooks/useMode';
import { Icon } from './Icon';

export function ModeToggle({ className = 'btn btn--ghost btn--icon' }: { className?: string }) {
  const { mode, toggle } = useMode();
  const label = mode === 'dark' ? 'Switch to light mode' : 'Switch to dark mode';
  return (
    <button type="button" className={className} onClick={toggle} aria-label={label} title={label}>
      <Icon name={mode === 'dark' ? 'sun' : 'moon'} />
    </button>
  );
}
