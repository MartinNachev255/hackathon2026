import { createContext, useContext, useEffect, useMemo, useReducer, type ReactNode } from 'react';
import { demoNow } from '../lib/time';
import * as mock from './mock';
import { HISTORY_LEN, SAMPLE_MS, nextSample, seedHistory } from './simulator';
import type { Alert, Outcome, Resident, VitalsSample } from './types';

/**
 * In-browser stand-in for the backend. Holds residents, simulated vitals and alerts, and exposes
 * the actions the station screen can take. Replace with REST/WebSocket calls once the server exists.
 */

export interface State {
  now: number;
  residents: Record<string, Resident>;
  vitals: Record<string, VitalsSample[]>;
  alerts: Alert[];
  privacy: boolean;
  chime: boolean;
  announcement: string;
  nextAlertNo: number;
}

export type Action =
  | { type: 'tick'; now: number }
  | { type: 'ack'; id: string }
  | { type: 'resolve'; id: string; outcome: Outcome }
  | { type: 'escalate'; id: string }
  | { type: 'cameraFall'; locationId: string }
  | { type: 'bandImpact'; residentId: string }
  | { type: 'togglePrivacy' }
  | { type: 'toggleChime' };

export const ESC_STEP_MS = 120_000;

export function init(): State {
  const now = demoNow();
  const residents = Object.fromEntries(mock.residents.map((r) => [r.id, r]));
  const vitals = Object.fromEntries(mock.residents.map((r) => [r.id, seedHistory(r, now)]));
  return {
    now,
    residents,
    vitals,
    alerts: mock.alerts,
    privacy: false,
    chime: true,
    announcement: '',
    nextAlertNo: 415,
  };
}

const updateAlert = (s: State, id: string, fn: (a: Alert) => Alert): Alert[] =>
  s.alerts.map((a) => (a.id === id ? fn(a) : a));

export function reducer(s: State, action: Action): State {
  switch (action.type) {
    case 'tick': {
      const now = action.now;
      // Each band reports roughly every SAMPLE_MS, with jitter so "updated N s ago" varies.
      const vitals = { ...s.vitals };
      const residents = { ...s.residents };
      for (const r of Object.values(s.residents)) {
        if (!r.band.connected) continue;
        const series = vitals[r.id];
        const last = series[series.length - 1];
        if (last && now - last.t < SAMPLE_MS * (0.6 + Math.random() * 0.8)) continue;
        vitals[r.id] = [...series, nextSample(r, last, now)].slice(-HISTORY_LEN);
        if (Math.random() < 0.01 && r.band.battery > 5) {
          residents[r.id] = { ...r, band: { ...r.band, battery: r.band.battery - 1 } };
        }
      }
      // Unacknowledged alerts climb the escalation ladder.
      const alerts = s.alerts.map((a) => {
        if (a.state !== 'open' || a.escalationStep >= 3 || now < a.escalateAt) return a;
        return escalated(a, now);
      });
      return { ...s, now, vitals, residents, alerts };
    }

    case 'ack':
      return {
        ...s,
        alerts: updateAlert(s, action.id, (a) =>
          a.state !== 'open'
            ? a // idempotent
            : {
                ...a,
                state: 'acknowledged',
                acknowledgedBy: mock.CURRENT_STAFF_ID,
                acknowledgedAt: s.now,
                timeline: [...a.timeline, { t: s.now, text: 'Пое: Мария Г. – „Отивам“' }],
              },
        ),
      };

    case 'resolve': {
      const alert = s.alerts.find((a) => a.id === action.id);
      if (!alert || alert.state === 'resolved') return s;
      const residents = { ...s.residents };
      if (alert.residentId) {
        const r = residents[alert.residentId];
        residents[r.id] = { ...r, override: undefined };
      }
      return {
        ...s,
        residents,
        alerts: updateAlert(s, action.id, (a) => ({
          ...a,
          state: 'resolved',
          outcome: action.outcome,
          acknowledgedBy: a.acknowledgedBy ?? mock.CURRENT_STAFF_ID,
          acknowledgedAt: a.acknowledgedAt ?? s.now,
          resolvedBy: mock.CURRENT_STAFF_ID,
          resolvedAt: s.now,
          timeline: [...a.timeline, { t: s.now, text: `Затворена: ${OUTCOME_LABEL[action.outcome]}` }],
        })),
      };
    }

    case 'escalate':
      return { ...s, alerts: updateAlert(s, action.id, (a) => (a.escalationStep >= 3 ? a : escalated(a, s.now))) };

    case 'cameraFall': {
      const existing = openAlertAt(s, action.locationId);
      if (existing) return s;
      const loc = mock.locations.find((l) => l.id === action.locationId)!;
      const alert: Alert = {
        id: `A-0${s.nextAlertNo}`,
        level: 'medium',
        title: 'Обитател на пода',
        details: ['Камера: човек на пода.', 'Камерата не разпознава кой е – проверете на място.'],
        locationId: loc.id,
        sources: ['camera'],
        confidence: 0.74,
        openedAt: s.now,
        stillSince: s.now,
        torsoAngle: 72,
        state: 'open',
        escalationStep: 1,
        escalateAt: s.now + ESC_STEP_MS,
        timeline: [
          { t: s.now - 10_000, text: 'Камера: подозрение за падане' },
          { t: s.now, text: 'Камера: обитател на пода' },
          { t: s.now, text: 'Ниво:', emphasis: 'СРЕДНО' },
        ],
      };
      return {
        ...s,
        alerts: [alert, ...s.alerts],
        nextAlertNo: s.nextAlertNo + 1,
        announcement: `Нова тревога, средно ниво: обитател на пода, ${loc.name}.`,
      };
    }

    case 'bandImpact': {
      const r = s.residents[action.residentId];
      if (!r || !r.band.connected) return s;
      const residents = {
        ...s.residents,
        [r.id]: { ...r, override: { pulse: 112, spo2: 94, activity: 0 } },
      };
      const loc = mock.locations.find((l) => l.id === r.locationId)!;
      const existing = openAlertAt(s, r.locationId);
      // Fusion: a camera alert in the same room gets upgraded and – thanks to the band – a name.
      if (existing && !existing.residentId) {
        return {
          ...s,
          residents,
          alerts: updateAlert(s, existing.id, (a) => ({
            ...a,
            level: 'high',
            title: 'Вероятно падане',
            details: ['Камера: човек на пода.', 'Гривна: удар, последван от неподвижност.'],
            residentId: r.id,
            sources: ['camera', 'band'],
            confidence: 0.91,
            timeline: [
              ...a.timeline,
              { t: s.now, text: `Гривна (${r.id}): удар 3.0 g` },
              { t: s.now, text: 'Ниво повишено до', emphasis: 'ВИСОКО' },
            ],
          })),
          announcement: `Тревога повишена до високо ниво: вероятно падане, ${loc.name}.`,
        };
      }
      if (existing) return { ...s, residents };
      const alert: Alert = {
        id: `A-0${s.nextAlertNo}`,
        level: 'medium',
        title: 'Удар без движение',
        details: ['Удар, последван от неподвижност.', loc.hasCamera ? 'Камерата не вижда човек на пода.' : 'Само гривна – няма камера.'],
        residentId: r.id,
        locationId: r.locationId,
        sources: ['band'],
        confidence: 0.66,
        openedAt: s.now,
        stillSince: s.now,
        state: 'open',
        escalationStep: 1,
        escalateAt: s.now + ESC_STEP_MS,
        timeline: [
          { t: s.now, text: 'Гривна: удар 2.8 g' },
          { t: s.now, text: 'Ниво:', emphasis: 'СРЕДНО' },
        ],
      };
      return {
        ...s,
        residents,
        alerts: [alert, ...s.alerts],
        nextAlertNo: s.nextAlertNo + 1,
        announcement: `Нова тревога, средно ниво: удар без движение, ${loc.name}.`,
      };
    }

    case 'togglePrivacy':
      return { ...s, privacy: !s.privacy };
    case 'toggleChime':
      return { ...s, chime: !s.chime };
  }
}

function escalated(a: Alert, now: number): Alert {
  const step = (a.escalationStep + 1) as 2 | 3;
  return {
    ...a,
    escalationStep: step,
    escalateAt: now + ESC_STEP_MS,
    timeline: [...a.timeline, { t: now, text: `Ескалация към ${ESCALATION_LADDER[step - 1].label.toLowerCase()}` }],
  };
}

function openAlertAt(s: State, locationId: string) {
  return s.alerts.find((a) => a.state !== 'resolved' && a.locationId === locationId);
}

export const OUTCOME_LABEL: Record<Outcome, string> = {
  ok: 'Проверено – добре',
  needed_help: 'Проверено – нужда от помощ',
  false_alarm: 'Фалшива тревога',
};

export const ESCALATION_LADDER: { step: number; label: string }[] = [
  { step: 1, label: 'Дежурна' },
  { step: 2, label: 'Втори служител' },
  { step: 3, label: 'Старша смяна / дежурен лекар' },
];

// ── Context ────────────────────────────────────────────────────────────────────

interface Store extends State {
  ack: (id: string) => void;
  resolve: (id: string, outcome: Outcome) => void;
  escalate: (id: string) => void;
  cameraFall: (locationId: string) => void;
  bandImpact: (residentId: string) => void;
  togglePrivacy: () => void;
  toggleChime: () => void;
}

const Ctx = createContext<Store | null>(null);

export function StoreProvider({ children }: { children: ReactNode }) {
  const [state, dispatch] = useReducer(reducer, undefined, init);

  useEffect(() => {
    const id = setInterval(() => dispatch({ type: 'tick', now: demoNow() }), 1000);
    return () => clearInterval(id);
  }, []);

  const store = useMemo<Store>(
    () => ({
      ...state,
      ack: (id) => dispatch({ type: 'ack', id }),
      resolve: (id, outcome) => dispatch({ type: 'resolve', id, outcome }),
      escalate: (id) => dispatch({ type: 'escalate', id }),
      cameraFall: (locationId) => dispatch({ type: 'cameraFall', locationId }),
      bandImpact: (residentId) => dispatch({ type: 'bandImpact', residentId }),
      togglePrivacy: () => dispatch({ type: 'togglePrivacy' }),
      toggleChime: () => dispatch({ type: 'toggleChime' }),
    }),
    [state],
  );

  return <Ctx.Provider value={store}>{children}</Ctx.Provider>;
}

export function useStore(): Store {
  const s = useContext(Ctx);
  if (!s) throw new Error('useStore must be used inside <StoreProvider>');
  return s;
}
