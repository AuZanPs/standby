import { Link } from '../router';

export function Wordmark({ href = '/', label = 'Standby' }: { href?: string; label?: string }) {
  return (
    <Link href={href} className="wordmark" aria-label={`${label}, home`}>
      <span className="wordmark__mark" aria-hidden="true" />
      <span>Standby</span>
    </Link>
  );
}
