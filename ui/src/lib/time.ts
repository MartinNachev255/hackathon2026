/**
 * Demo clock. The design is frozen at 03:14 on a night shift, so the app starts its own
 * clock at 03:14:00 and lets it run in real time from there.
 */
const DEMO_START = (() => {
  const d = new Date();
  d.setHours(3, 14, 0, 0);
  return d.getTime();
})();

const offset = DEMO_START - Date.now();

export function demoNow(): number {
  return Date.now() + offset;
}

/** Demo-day timestamp for "HH:MM[:SS]". Evening times (≥ 12:00) belong to the previous day. */
export function at(hms: string): number {
  const [h, m, s = 0] = hms.split(':').map(Number);
  const d = new Date(DEMO_START);
  d.setHours(h, m, s, 0);
  if (h >= 12) d.setDate(d.getDate() - 1);
  return d.getTime();
}

const pad = (n: number) => String(n).padStart(2, '0');

export function hhmm(t: number): string {
  const d = new Date(t);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function hhmmss(t: number): string {
  const d = new Date(t);
  return `${hhmm(t)}:${pad(d.getSeconds())}`;
}

/** Countdown / duration as m:ss. */
export function mss(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(total / 60)}:${pad(total % 60)}`;
}

export function ago(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `преди ${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `преди ${m} мин`;
  return `преди ${Math.floor(m / 60)} ч`;
}
