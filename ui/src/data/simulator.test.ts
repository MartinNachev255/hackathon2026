import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Resident } from './types';
import { HISTORY_LEN, isOutside, nextSample, seedHistory } from './simulator';

const baseResident: Resident = {
  id: 'R01',
  initials: 'В.В.',
  homeRoom: 'r101',
  locationId: 'r101',
  assignedTo: 'S1',
  band: { connected: true, battery: 90 },
  baseline: {
    pulse: { min: 60, max: 80 },
    spo2: { min: 94, max: 99 },
    temp: { min: 33.6, max: 35.0 },
  },
  usualMovement: 'покой',
};

describe('vitals simulator', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('isOutside detects values strictly above, strictly below, and inside inclusive bounds', () => {
    const range = { min: 60, max: 80 };
    expect(isOutside(81, range)).toBe('above');
    expect(isOutside(59, range)).toBe('below');
    expect(isOutside(60, range)).toBeNull();
    expect(isOutside(80, range)).toBeNull();
    expect(isOutside(70, range)).toBeNull();
  });

  it('nextSample drifts toward baseline or override and respects physiological clamps', () => {
    // Deterministic zero noise (Math.random() = 0.5 -> noise = 0)
    vi.spyOn(Math, 'random').mockReturnValue(0.5);

    const calmSample = nextSample(baseResident, undefined, 1000);
    expect(calmSample).toEqual({ t: 1000, pulse: 70, spo2: 97, temp: 34.3, activity: 0.03 });

    const overrideResident: Resident = {
      ...baseResident,
      override: { pulse: 120, spo2: 90, temp: 36.5, activity: 0.8 },
    };
    let sample = calmSample;
    for (let i = 1; i <= 15; i++) {
      sample = nextSample(overrideResident, sample, 1000 + i * 3000);
    }
    expect(sample.pulse).toBeGreaterThan(115);
    expect(sample.spo2).toBeLessThanOrEqual(91);
    expect(sample.temp).toBeGreaterThan(36.0);
    expect(sample.activity).toBeGreaterThan(0.75);

    // Extreme values must be clamped within [40..160], [85..100], [30..38], [0..1]
    const extremeLow: Resident = {
      ...baseResident,
      override: { pulse: 10, spo2: 50, temp: 20, activity: -5 },
    };
    const clampedLow = nextSample(extremeLow, undefined, 2000);
    expect(clampedLow.pulse).toBe(40);
    expect(clampedLow.spo2).toBe(85);
    expect(clampedLow.temp).toBe(30);
    expect(clampedLow.activity).toBe(0);

    const extremeHigh: Resident = {
      ...baseResident,
      override: { pulse: 300, spo2: 120, temp: 45, activity: 5 },
    };
    const clampedHigh = nextSample(extremeHigh, undefined, 3000);
    expect(clampedHigh.pulse).toBe(160);
    expect(clampedHigh.spo2).toBe(100);
    expect(clampedHigh.temp).toBe(38);
    expect(clampedHigh.activity).toBe(1);
  });

  it('seedHistory returns empty array when band is disconnected', () => {
    const disconnected: Resident = { ...baseResident, band: { connected: false, battery: 0 } };
    expect(seedHistory(disconnected, 1_000_000)).toEqual([]);
  });

  it('seedHistory builds HISTORY_LEN chronologically ordered samples with late scenario drift', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    const now = 10_000_000;
    const scenarioRes: Resident = {
      ...baseResident,
      override: { pulse: 118, activity: 0 },
    };

    const history = seedHistory(scenarioRes, now);
    expect(history).toHaveLength(HISTORY_LEN);
    expect(history[0].t).toBe(now - 2 * 60 * 60 * 1000);
    expect(history[HISTORY_LEN - 1].t).toBe(now);

    for (let i = 1; i < history.length; i++) {
      expect(history[i].t).toBeGreaterThan(history[i - 1].t);
    }

    // Early samples reflect calm baseline (~70), final sample drifts toward 118
    expect(history[0].pulse).toBe(70);
    expect(history[HISTORY_LEN - 1].pulse).toBeGreaterThan(105);
  });
});
