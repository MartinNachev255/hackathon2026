import { describe, expect, it } from 'vitest';
import type { Alert, Resident } from '../data/types';
import {
  LEVELS,
  alertSubject,
  bySeverity,
  isOpen,
  locationById,
  openAlerts,
  residentName,
  residentStatus,
  sourcesLabel,
} from './alerts';

const makeResident = (overrides: Partial<Resident> = {}): Resident => ({
  id: 'R04',
  initials: 'И.П.',
  homeRoom: 'r104',
  locationId: 'r104',
  assignedTo: 'S1',
  band: { connected: true, battery: 80 },
  baseline: {
    pulse: { min: 60, max: 80 },
    spo2: { min: 94, max: 99 },
    temp: { min: 33.6, max: 35.0 },
  },
  usualMovement: 'покой',
  ...overrides,
});

const makeAlert = (overrides: Partial<Alert> = {}): Alert => ({
  id: 'A-1',
  level: 'medium',
  title: 'Рязко моментно внезапно движение',
  details: [],
  locationId: 'r104',
  sources: ['band'],
  confidence: 0.7,
  openedAt: 1000,
  state: 'open',
  timeline: [],
  ...overrides,
});

describe('alert helpers', () => {
  it('LEVELS defines labels and hints for all 5 status levels', () => {
    expect(Object.keys(LEVELS).sort()).toEqual(['high', 'info', 'low', 'medium', 'norm']);
    expect(LEVELS.high.label).toBe('ВИСОКО');
    expect(LEVELS.norm.label).toBe('НОРМА');
  });

  it('bySeverity sorts highest severity first and breaks ties by earliest openedAt', () => {
    const list = [
      makeAlert({ id: 'low', level: 'low', openedAt: 100 }),
      makeAlert({ id: 'high-new', level: 'high', openedAt: 300 }),
      makeAlert({ id: 'med', level: 'medium', openedAt: 50 }),
      makeAlert({ id: 'high-old', level: 'high', openedAt: 200 }),
      makeAlert({ id: 'info', level: 'info', openedAt: 10 }),
    ];
    expect(list.sort(bySeverity).map((a) => a.id)).toEqual(['high-old', 'high-new', 'med', 'low', 'info']);
  });

  it('locationById returns known locations and safe fallback for unknown ids', () => {
    const r104 = locationById('r104');
    expect(r104.name).toBe('Стая 104');
    expect(r104.hasCamera).toBe(true);

    const bath = locationById('bath');
    expect(bath.short).toBe('Баня');
    expect(bath.hasCamera).toBe(false);

    const unknown = locationById('room-999');
    expect(unknown).toEqual({ id: 'room-999', name: 'room-999', short: 'room-999', hasCamera: false });
  });

  it('residentName switches between initials and pseudonymous ID in privacy mode', () => {
    const res = makeResident();
    expect(residentName(res, false)).toBe('И.П.');
    expect(residentName(res, true)).toBe('R04');
  });

  it('alertSubject shows resident name only when wristband attached, never for camera-only alerts', () => {
    const residents = { R04: makeResident() };
    const bandAlert = makeAlert({ residentId: 'R04', locationId: 'bath' });
    const camOnlyAlert = makeAlert({ residentId: undefined, locationId: 'r104', sources: ['camera'] });

    expect(alertSubject(bandAlert, residents, false)).toBe('И.П., Баня');
    expect(alertSubject(bandAlert, residents, true)).toBe('R04, Баня');
    expect(alertSubject(camOnlyAlert, residents, false)).toBe('Стая 104');
    expect(alertSubject(camOnlyAlert, residents, true)).toBe('Стая 104');
  });

  it('isOpen and openAlerts keep open/acknowledged alerts and exclude resolved ones', () => {
    const a1 = makeAlert({ id: 'open-low', level: 'low', state: 'open' });
    const a2 = makeAlert({ id: 'acked-high', level: 'high', state: 'acknowledged' });
    const a3 = makeAlert({ id: 'resolved-high', level: 'high', state: 'resolved' });

    expect(isOpen(a1)).toBe(true);
    expect(isOpen(a2)).toBe(true);
    expect(isOpen(a3)).toBe(false);
    expect(openAlerts([a1, a2, a3]).map((a) => a.id)).toEqual(['acked-high', 'open-low']);
  });

  it('residentStatus prioritizes highest-severity open alert, then disconnected band, then norm', () => {
    const r = makeResident({ id: 'R04' });
    const resolvedHigh = makeAlert({ id: 'r1', residentId: 'R04', level: 'high', state: 'resolved' });
    const openLow = makeAlert({ id: 'o1', residentId: 'R04', level: 'low', title: 'Станал от леглото', state: 'open' });
    const openHigh = makeAlert({ id: 'o2', residentId: 'R04', level: 'high', title: 'Вероятно падане', state: 'open' });

    expect(residentStatus(r, [resolvedHigh])).toEqual({ level: 'norm', label: 'в обичайното' });
    expect(residentStatus(r, [openLow, openHigh])).toEqual({
      level: 'high',
      label: 'Вероятно падане',
      alert: openHigh,
    });

    const disconnected = makeResident({ id: 'R10', band: { connected: false, battery: 0 } });
    expect(residentStatus(disconnected, [])).toEqual({ level: 'info', label: 'Гривната е свалена' });
  });

  it('residentStatus flags a low wristband battery, below any open alert', () => {
    const low = makeResident({ band: { connected: true, battery: 9 } });
    expect(residentStatus(low, [])).toEqual({ level: 'low', label: 'Ниска батерия – 9 %' });
    expect(residentStatus(makeResident({ band: { connected: true, battery: 15 } }), []).level).toBe('low');
    expect(residentStatus(makeResident({ band: { connected: true, battery: 16 } }), []).level).toBe('norm');

    const fall = makeAlert({ residentId: 'R04', level: 'high', title: 'Вероятно падане' });
    expect(residentStatus(low, [fall]).label).toBe('Вероятно падане');
  });

  it('sourcesLabel describes camera+band, camera-only, and band-only accurately', () => {
    expect(sourcesLabel(makeAlert({ sources: ['camera', 'band'] }))).toBe('Камера + гривна');
    expect(sourcesLabel(makeAlert({ sources: ['camera'] }))).toBe('Само камера – обитателят не е идентифициран');
    expect(sourcesLabel(makeAlert({ sources: ['band'] }))).toBe('Само гривна, без камера');
  });
});
