import { Link } from 'react-router-dom';
import { LEVELS } from '../lib/alerts';
import type { Level } from '../data/types';

export function LevelPill({ level, text, className = '' }: { level: Level; text?: string; className?: string }) {
  return <span className={`pill ${level} ${className}`}>{text ?? LEVELS[level].label}</span>;
}

/** Coloured resident marker. Colour is backed by an accessible label with the level in text. */
export function ResidentDot({
  level,
  label,
  to,
  size = '',
  title,
}: {
  level: Level | 'unknown';
  label: string;
  to?: string;
  size?: '' | 'sm' | 'lg';
  title?: string;
}) {
  const aria = title ?? (level === 'unknown' ? label : `${label} – ${LEVELS[level].label}`);
  const cls = `dot ${level} ${size}`;
  if (to)
    return (
      <Link to={to} className={cls} aria-label={aria} title={aria}>
        {size === 'sm' ? null : label}
      </Link>
    );
  return (
    <span className={cls} aria-label={aria} title={aria} role="img">
      {size === 'sm' ? null : label}
    </span>
  );
}

export function LevelLegend() {
  const order: Level[] = ['norm', 'low', 'medium', 'high', 'info'];
  return (
    <ul className="legend" aria-label="Легенда на нивата">
      {order.map((l) => (
        <li key={l}>
          <span className={`dot ${l} legend-dot`} aria-hidden="true" />
          <span>
            <strong>{LEVELS[l].label}</strong>
            <span className="small muted"> {LEVELS[l].hint}</span>
          </span>
        </li>
      ))}
    </ul>
  );
}
