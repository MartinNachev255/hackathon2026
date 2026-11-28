import { at } from '../lib/time';
import type { Alert, Location, LocationHop, Resident, ResidentEvent, Staff } from './types';

/** Hardcoded demo data mirroring the Canva design. Everything here is synthetic. */

export const CURRENT_STAFF_ID = 'S1';

export const staff: Staff[] = [
  { id: 'S1', name: 'Мария Георгиева', short: 'Мария Г.', initials: 'МГ', role: 'Дежурна сестра' },
  { id: 'S2', name: 'Елена Стоянова', short: 'Елена С.', initials: 'ЕС', role: 'Санитар' },
  { id: 'S3', name: 'д-р Николов', short: 'д-р Николов', initials: 'ДН', role: 'Дежурен лекар' },
];

export const SHIFT = { name: 'Нощна смяна', from: '22:00', to: '06:00' };

export const locations: Location[] = [
  ...[101, 102, 103, 104, 105, 106, 107, 108, 109, 110].map((n) => ({
    id: `r${n}`,
    name: `Стая ${n}`,
    short: `Стая ${n}`,
    beacon: `маяк Стая ${n}`,
    hasCamera: true,
  })),
  { id: 'bath', name: 'Баня (обща)', short: 'Баня', beacon: 'маяк Баня', hasCamera: false },
  { id: 'corridor', name: 'Коридор', short: 'Коридор', beacon: 'маяк К-2', hasCamera: true },
  { id: 'hall', name: 'Обща зала', short: 'Обща зала', beacon: 'маяк Обща зала', hasCamera: true },
  { id: 'nurse', name: 'Сестринска стая', short: 'Сестринска', beacon: 'маяк Сестринска', hasCamera: false },
];

const normal = {
  pulse: { min: 60, max: 80 },
  spo2: { min: 94, max: 99 },
  temp: { min: 33.6, max: 35.0 },
};

const r = (
  id: string,
  initials: string,
  homeRoom: string,
  extra: Partial<Resident> = {},
): Resident => ({
  id,
  initials,
  homeRoom,
  locationId: homeRoom,
  assignedTo: CURRENT_STAFF_ID,
  band: { connected: true, battery: 70 + Math.round(Math.random() * 28) },
  baseline: normal,
  usualMovement: 'покой',
  ...extra,
});

export const residents: Resident[] = [
  r('R01', 'В.В.', 'r101'),
  r('R02', 'М.И.', 'r102'),
  r('R03', 'А.Г.', 'r103', { assignedTo: 'S2' }),
  r('R04', 'И.П.', 'r104', {
    baseline: { ...normal, pulse: { min: 64, max: 78 } },
    band: { connected: true, battery: 62 },
    override: { pulse: 115, spo2: 95, temp: 34.1, activity: 0 },
  }),
  r('R05', 'П.Г.', 'r105'),
  r('R06', 'С.Д.', 'r105', {
    locationId: 'bath',
    assignedTo: 'S2',
    override: { pulse: 104, spo2: 94, temp: 34.0, activity: 0 },
  }),
  r('R07', 'Н.К.', 'r106', {
    locationId: 'corridor',
    baseline: { pulse: { min: 60, max: 76 }, spo2: { min: 94, max: 98 }, temp: { min: 33.6, max: 34.8 } },
    band: { connected: true, battery: 81 },
    override: { pulse: 92, activity: 0.7 },
  }),
  r('R08', 'Б.В.', 'r107'),
  r('R09', 'Р.И.', 'r108', { assignedTo: 'S2' }),
  r('R10', 'Г.К.', 'r109', { band: { connected: false, battery: 0 } }),
  r('R11', 'И.Д.', 'r110'),
  r('R12', 'Е.Т.', 'r110', { locationId: 'hall', assignedTo: 'S2' }),
];

const ESC_STEP_MS = 120_000;

export const alerts: Alert[] = [
  {
    id: 'A-0412',
    level: 'high',
    title: 'Вероятно падане',
    details: ['Лежи на пода от 45 s.', 'Удар, последван от неподвижност.'],
    residentId: 'R04',
    locationId: 'r104',
    sources: ['camera', 'band'],
    confidence: 0.91,
    openedAt: at('03:13:22'),
    stillSince: at('03:13:22'),
    torsoAngle: 78,
    state: 'open',
    escalationStep: 1,
    escalateAt: at('03:13:22') + ESC_STEP_MS,
    timeline: [
      { t: at('03:13:20'), text: 'Гривна: удар 3.1 g' },
      { t: at('03:13:21'), text: 'Камера: подозрение за падане' },
      { t: at('03:13:31'), text: 'Камера: обитател на пода' },
      { t: at('03:13:52'), text: 'Гривна: неподвижност 30 s' },
      { t: at('03:13:52'), text: 'Ниво повишено до', emphasis: 'ВИСОКО' },
      { t: at('03:14:00'), text: 'Известие до Мария Г.' },
    ],
  },
  {
    id: 'A-0413',
    level: 'medium',
    title: 'Удар без движение',
    details: ['Удар, последван от неподвижност 34 s.', 'Само гривна – в банята няма камера.'],
    residentId: 'R06',
    locationId: 'bath',
    sources: ['band'],
    confidence: 0.68,
    openedAt: at('03:13:26'),
    stillSince: at('03:13:26'),
    state: 'open',
    escalationStep: 1,
    escalateAt: at('03:13:26') + 5 * 60_000 + 6_000,
    timeline: [
      { t: at('03:13:26'), text: 'Гривна: удар 2.7 g' },
      { t: at('03:13:56'), text: 'Гривна: неподвижност 30 s' },
      { t: at('03:13:57'), text: 'Ниво:', emphasis: 'СРЕДНО' },
      { t: at('03:13:58'), text: 'Известие до Мария Г.' },
    ],
  },
  {
    id: 'A-0414',
    level: 'low',
    title: 'Станал от леглото',
    details: ['Станал от леглото в нощни часове.', 'Ходи по коридора от 03:09.'],
    residentId: 'R07',
    locationId: 'corridor',
    sources: ['band'],
    confidence: 0.83,
    openedAt: at('03:09:00'),
    state: 'open',
    escalationStep: 1,
    escalateAt: at('03:09:00') + 15 * 60_000,
    timeline: [
      { t: at('02:58:00'), text: 'Гривна: в леглото, Стая 106' },
      { t: at('03:09:00'), text: 'Гривна: станал от леглото' },
      { t: at('03:09:05'), text: 'Ниво:', emphasis: 'НИСКО' },
      { t: at('03:10:00'), text: 'Маяк: Баня (обща)' },
      { t: at('03:13:00'), text: 'Маяк: Коридор (К-2)' },
    ],
  },
  // ── Resolved earlier tonight ────────────────────────────────────────────────
  resolved('A-0408', 'low', 'Станал от леглото', 'r109', 'R10', ['band'], '23:32', 'ok', 'S1'),
  // Camera only: the camera cannot tell who it is, so no resident is attached.
  resolved('A-0407', 'medium', 'Обитател на пода', 'r105', undefined, ['camera'], '23:08', 'needed_help', 'S1'),
  resolved('A-0406', 'low', 'Отклонение в показателите', 'r102', 'R02', ['band'], '22:41', 'ok', 'S1'),
  resolved('A-0405', 'low', 'Станал от леглото', 'r101', 'R01', ['band'], '22:17', 'false_alarm', 'S2'),
  resolved('A-0404', 'info', 'Гривната е свалена', 'r107', 'R08', ['band'], '22:05', 'ok', 'S1'),
];

function resolved(
  id: string,
  level: Alert['level'],
  title: string,
  locationId: string,
  residentId: string | undefined,
  sources: Alert['sources'],
  time: string,
  outcome: Alert['outcome'],
  by: string,
): Alert {
  const t = at(time);
  return {
    id,
    level,
    title,
    details: [],
    residentId,
    locationId,
    sources,
    confidence: 0.7,
    openedAt: t - 90_000,
    state: 'resolved',
    acknowledgedBy: by,
    acknowledgedAt: t - 60_000,
    resolvedBy: by,
    resolvedAt: t,
    outcome,
    escalationStep: 1,
    escalateAt: t,
    timeline: [
      { t: t - 90_000, text: `${sources.includes('camera') ? 'Камера' : 'Гривна'}: ${title.toLowerCase()}` },
      { t: t - 60_000, text: 'Поето от служител' },
      { t, text: 'Затворена' },
    ],
  };
}

/** Beacon hops per resident (only interesting ones are seeded; others stay in their room). */
export const locationHistory: Record<string, LocationHop[]> = {
  R07: [
    { t: at('02:58'), locationId: 'r106', label: 'Стая 106 (легло)' },
    { t: at('03:09'), locationId: 'corridor', label: 'Коридор (К-2)' },
    { t: at('03:10'), locationId: 'bath', label: 'Баня (обща)' },
    { t: at('03:13'), locationId: 'corridor', label: 'Коридор (К-2)' },
  ],
  R06: [
    { t: at('22:00'), locationId: 'r105', label: 'Стая 105 (легло)' },
    { t: at('03:11'), locationId: 'corridor', label: 'Коридор (К-2)' },
    { t: at('03:12'), locationId: 'bath', label: 'Баня (обща)' },
  ],
  R12: [
    { t: at('22:00'), locationId: 'r110', label: 'Стая 110 (легло)' },
    { t: at('02:40'), locationId: 'hall', label: 'Обща зала' },
  ],
};

export const residentEvents: Record<string, ResidentEvent[]> = {
  R07: [
    { t: at('03:09'), level: 'low', text: 'Станал от леглото (нощни часове)' },
    { t: at('01:46'), level: 'info', text: 'Гривната е поставена отново' },
    { t: at('01:40'), level: 'info', text: 'Гривната е свалена – няма сигнал' },
  ],
  R10: [{ t: at('02:51'), level: 'info', text: 'Гривната е свалена – няма сигнал' }],
};
