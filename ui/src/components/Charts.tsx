/** Tiny SVG charts – enough for live trends without a chart library. */

export function Sparkline({
  values,
  width = 70,
  height = 22,
  alert = false,
}: {
  values: number[];
  width?: number;
  height?: number;
  alert?: boolean;
}) {
  if (values.length < 2) return <svg width={width} height={height} aria-hidden="true" />;
  const pts = scale(values, width, height, 2);
  const color = alert ? 'var(--high)' : 'var(--norm)';
  return (
    <svg width={width} height={height} aria-hidden="true" className="spark">
      <polygon points={`0,${height} ${pts} ${width},${height}`} fill={color} opacity={0.12} />
      <polyline points={pts} fill="none" stroke={color} strokeWidth={1.6} strokeLinejoin="round" />
    </svg>
  );
}

/** Trend chart with the resident's usual range shaded. */
export function TrendChart({
  values,
  range,
  domain,
  color = 'var(--navy)',
  height = 90,
}: {
  values: number[];
  range?: { min: number; max: number };
  domain: [number, number];
  color?: string;
  height?: number;
}) {
  const width = 300;
  const [lo, hi] = domain;
  const y = (v: number) => height - ((v - lo) / (hi - lo)) * height;
  const step = values.length > 1 ? width / (values.length - 1) : width;
  const pts = values.map((v, i) => `${(i * step).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
  const last = values[values.length - 1];
  return (
    <svg viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" className="trend" aria-hidden="true">
      {range && (
        <rect x={0} width={width} y={y(range.max)} height={Math.max(0, y(range.min) - y(range.max))} fill="var(--norm)" opacity={0.12} />
      )}
      <polyline points={pts} fill="none" stroke={color} strokeWidth={2} vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
      {last !== undefined && (
        <circle cx={(values.length - 1) * step} cy={y(last)} r={4} fill="#fff" stroke={color} strokeWidth={2} vectorEffect="non-scaling-stroke" />
      )}
    </svg>
  );
}

function scale(values: number[], w: number, h: number, pad: number): string {
  const lo = Math.min(...values);
  const hi = Math.max(...values);
  const span = hi - lo || 1;
  const step = w / (values.length - 1);
  return values
    .map((v, i) => `${(i * step).toFixed(1)},${(h - pad - ((v - lo) / span) * (h - pad * 2)).toFixed(1)}`)
    .join(' ');
}
