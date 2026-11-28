import { describe, expect, it } from 'vitest';
import { ago, at, demoNow, hhmm, hhmmss, mss } from './time';

describe('time utilities', () => {
  it('demoNow returns a timestamp starting around 03:14 and advances with real time', () => {
    const t1 = demoNow();
    const d = new Date(t1);
    expect(d.getHours()).toBe(3);
    expect(d.getMinutes()).toBeGreaterThanOrEqual(14);
    expect(demoNow()).toBeGreaterThanOrEqual(t1);
  });

  it('at parses HH:MM and HH:MM:SS and puts evening hours (>= 12) on the previous day', () => {
    const evening = at('22:00');
    const lateEvening = at('23:32:15');
    const afterMidnight = at('00:05');
    const current = at('03:14:00');

    expect(evening).toBeLessThan(lateEvening);
    expect(lateEvening).toBeLessThan(afterMidnight);
    expect(afterMidnight).toBeLessThan(current);

    expect(hhmm(evening)).toBe('22:00');
    expect(hhmmss(lateEvening)).toBe('23:32:15');
    expect(hhmmss(afterMidnight)).toBe('00:05:00');
  });

  it('hhmm and hhmmss zero-pad single digit hours, minutes, and seconds', () => {
    const d = new Date(2026, 10, 28, 3, 5, 9).getTime();
    expect(hhmm(d)).toBe('03:05');
    expect(hhmmss(d)).toBe('03:05:09');
  });

  it('mss formats countdown durations and clamps negatives to 0:00', () => {
    expect(mss(-5000)).toBe('0:00');
    expect(mss(0)).toBe('0:00');
    expect(mss(9_400)).toBe('0:09');
    expect(mss(9_600)).toBe('0:10');
    expect(mss(125_000)).toBe('2:05');
    expect(mss(600_000)).toBe('10:00');
  });

  it('ago formats relative elapsed durations in Bulgarian', () => {
    expect(ago(-10_000)).toBe('преди 0 s');
    expect(ago(0)).toBe('преди 0 s');
    expect(ago(45_000)).toBe('преди 45 s');
    expect(ago(60_000)).toBe('преди 1 мин');
    expect(ago(59 * 60_000)).toBe('преди 59 мин');
    expect(ago(60 * 60_000)).toBe('преди 1 ч');
    expect(ago(3 * 3600_000 + 20 * 60_000)).toBe('преди 3 ч');
  });
});
