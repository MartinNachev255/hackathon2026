import type { Range, Resident, VitalsSample } from './types';

/**
 * Fake wristband feed. Each band "sends" a sample every SAMPLE_MS; values random-walk around
 * the middle of the resident's personal baseline, or towards an override value while the
 * resident is in an abnormal scenario (fall, bed exit…).
 */

export const SAMPLE_MS = 3_000;
export const HISTORY_LEN = 40;
/** Seeded history pretends to cover the last two hours so the trend charts look full. */
const SEED_SPAN_MS = 2 * 60 * 60 * 1000;

const mid = (r: Range) => (r.min + r.max) / 2;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const noise = (amp: number) => (Math.random() * 2 - 1) * amp;

function targets(res: Resident) {
  const o = res.override ?? {};
  return {
    pulse: o.pulse ?? mid(res.baseline.pulse),
    spo2: o.spo2 ?? mid(res.baseline.spo2),
    temp: o.temp ?? mid(res.baseline.temp),
    activity: o.activity ?? 0.03,
  };
}

export function nextSample(res: Resident, prev: VitalsSample | undefined, t: number): VitalsSample {
  const tg = targets(res);
  const p = prev ?? { t, ...tg };
  const pull = 0.35;
  return {
    t,
    pulse: Math.round(clamp(p.pulse + (tg.pulse - p.pulse) * pull + noise(2.5), 40, 160)),
    spo2: Math.round(clamp(p.spo2 + (tg.spo2 - p.spo2) * pull + noise(0.8), 85, 100)),
    temp: +clamp(p.temp + (tg.temp - p.temp) * pull + noise(0.08), 30, 38).toFixed(1),
    activity: +clamp(p.activity + (tg.activity - p.activity) * 0.5 + noise(0.04), 0, 1).toFixed(2),
  };
}

/** Builds a plausible two-hour history: calm baseline, then drifting into the scenario at the end. */
export function seedHistory(res: Resident, now: number): VitalsSample[] {
  if (!res.band.connected) return [];
  const calm: Resident = { ...res, override: undefined };
  const out: VitalsSample[] = [];
  let prev: VitalsSample | undefined;
  for (let i = 0; i < HISTORY_LEN; i++) {
    const t = now - SEED_SPAN_MS + (SEED_SPAN_MS / (HISTORY_LEN - 1)) * i;
    const inScenario = i >= HISTORY_LEN - 6;
    prev = nextSample(inScenario ? res : calm, prev, t);
    out.push(prev);
  }
  return out;
}

export function isOutside(value: number, range: Range): 'above' | 'below' | null {
  if (value > range.max) return 'above';
  if (value < range.min) return 'below';
  return null;
}
