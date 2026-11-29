import { createContext, useContext, useEffect, useMemo, useReducer, useRef, type ReactNode } from 'react';
import { demoNow } from '../lib/time';
import { DETECTOR_FALL_TITLE, DETECTOR_LOCATION_ID, ackDetectorIncident, resetDetector, subscribeToDetector } from './detector';
import * as mock from './mock';
import { HISTORY_LEN, SAMPLE_MS, nextSample, seedHistory } from './simulator';
import type { Alert, Level, Outcome, Resident, VitalsSample } from './types';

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
  /** Will the camera send its next fall? false once its one-time alert is used; null = unknown/offline. */
  detectorArmed: boolean | null;
}

export type Action =
  | { type: 'tick'; now: number }
  | { type: 'ack'; id: string }
  | { type: 'resolve'; id: string; outcome: Outcome }
  | { type: 'cameraFall'; locationId: string; title?: string; level?: Extract<Level, 'medium' | 'high'> }
  /** The real camera (YOLO fall detector) confirmed a fall. */
  | { type: 'detectorFall'; incident?: string }
  | { type: 'detectorArmed'; armed: boolean }
  | { type: 'bandImpact'; residentId: string }
  | { type: 'combinedFall'; residentId: string }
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
    detectorArmed: null,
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
      return { ...s, now, vitals, residents };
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

    case 'cameraFall': {
      const existing = openAlertAt(s, action.locationId);
      if (existing) return s;
      const loc = mock.locations.find((l) => l.id === action.locationId)!;
      const level = action.level ?? 'medium';
      const word = level === 'high' ? { pill: 'ВИСОКО', said: 'високо' } : { pill: 'СРЕДНО', said: 'средно' };
      const alert: Alert = {
        id: `A-0${s.nextAlertNo}`,
        level,
        title: action.title ?? 'Човек на пода',
        details: ['Камера: човек на пода.', 'Камерата не разпознава кой е – проверете на място.'],
        locationId: loc.id,
        sources: ['camera'],
        confidence: 0.74,
        openedAt: s.now,
        stillSince: s.now,
        state: 'open',
        timeline: [
          { t: s.now - 10_000, text: 'Камера: подозрение за падане' },
          { t: s.now, text: 'Камера: човек на пода' },
          { t: s.now, text: 'Ниво:', emphasis: word.pill },
        ],
      };
      return {
        ...s,
        alerts: [alert, ...s.alerts],
        nextAlertNo: s.nextAlertNo + 1,
        announcement: action.title
          ? `Нова тревога, ${word.said} ниво: ${action.title}.`
          : `Нова тревога, ${word.said} ниво: човек на пода, ${loc.name}.`,
      };
    }

    case 'detectorFall': {
      const incidents = action.incident ? [action.incident] : [];
      const existing = openAlertAt(s, DETECTOR_LOCATION_ID);
      if (existing) {
        // If someone already clicked "Отивам" on an earlier fall and a brand-new fall arrives,
        // re-open the alert so the popup/siren fires again and the new ntfy timer isn't auto-cancelled.
        if (existing.state === 'acknowledged' && incidents.length) {
          return {
            ...s,
            alerts: updateAlert(s, existing.id, (a) => ({
              ...a,
              state: 'open',
              acknowledgedBy: undefined,
              acknowledgedAt: undefined,
              openedAt: s.now,
              stillSince: s.now,
              detectorIncidents: [...(a.detectorIncidents ?? []), ...incidents],
              timeline: [...a.timeline, { t: s.now, text: 'Камера: ново засичане на падане' }],
            })),
            announcement: `Нова тревога, средно ниво: ${DETECTOR_FALL_TITLE}.`,
          };
        }
        // Same room still has an open alert: one card, but every incident gets reported when answered.
        if (!incidents.length) return s;
        return {
          ...s,
          alerts: updateAlert(s, existing.id, (a) => ({
            ...a,
            detectorIncidents: [...(a.detectorIncidents ?? []), ...incidents],
          })),
        };
      }
      const next = reducer(s, { type: 'cameraFall', locationId: DETECTOR_LOCATION_ID, title: DETECTOR_FALL_TITLE, level: 'high' });
      const [created, ...rest] = next.alerts;
      return { ...next, alerts: [{ ...created, detectorIncidents: incidents }, ...rest] };
    }

    case 'detectorArmed':
      return s.detectorArmed === action.armed ? s : { ...s, detectorArmed: action.armed };

    case 'bandImpact': {
      const r = s.residents[action.residentId];
      if (!r || !r.band.connected) return s;
      const updatedResident: Resident = { ...r, override: { pulse: 112, spo2: 94, activity: 0 } };
      const residents = { ...s.residents, [r.id]: updatedResident };
      const series = s.vitals[r.id] ?? [];
      const vitals = {
        ...s.vitals,
        [r.id]: [...series, nextSample(updatedResident, series[series.length - 1], s.now)].slice(-HISTORY_LEN),
      };
      const loc = mock.locations.find((l) => l.id === r.locationId)!;
      const existing = openAlertAt(s, r.locationId);
      // Fusion: a camera alert in the same room gets upgraded and – thanks to the band – a name.
      if (existing && !existing.residentId) {
        return {
          ...s,
          residents,
          vitals,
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
      if (existing) return { ...s, residents, vitals };
      const alert: Alert = {
        id: `A-0${s.nextAlertNo}`,
        level: 'medium',
        title: 'Рязко моментно внезапно движение',
        details: ['Удар, последван от неподвижност.', loc.hasCamera ? 'Камерата не вижда човек на пода.' : 'Само гривна – няма камера.'],
        residentId: r.id,
        locationId: r.locationId,
        sources: ['band'],
        confidence: 0.66,
        openedAt: s.now,
        stillSince: s.now,
        state: 'open',
        timeline: [
          { t: s.now, text: 'Гривна: удар 2.8 g' },
          { t: s.now, text: 'Ниво:', emphasis: 'СРЕДНО' },
        ],
      };
      return {
        ...s,
        residents,
        vitals,
        alerts: [alert, ...s.alerts],
        nextAlertNo: s.nextAlertNo + 1,
        announcement: `Нова тревога, средно ниво: рязко моментно внезапно движение, ${loc.name}.`,
      };
    }

    case 'combinedFall': {
      // Camera and band agree at the same moment: straight to HIGH, named by the band.
      const r = s.residents[action.residentId];
      if (!r || !r.band.connected) return s;
      const loc = mock.locations.find((l) => l.id === r.locationId)!;
      if (!loc.hasCamera) return s;
      const updatedResident: Resident = { ...r, override: { pulse: 112, spo2: 94, activity: 0 } };
      const residents = { ...s.residents, [r.id]: updatedResident };
      const series = s.vitals[r.id] ?? [];
      const vitals = {
        ...s.vitals,
        [r.id]: [...series, nextSample(updatedResident, series[series.length - 1], s.now)].slice(-HISTORY_LEN),
      };
      const details = ['Камера: човек на пода.', 'Гривна: удар, последван от неподвижност.'];
      const existing = openAlertAt(s, loc.id);
      if (existing) {
        if (existing.level === 'high') return { ...s, residents, vitals };
        return {
          ...s,
          residents,
          vitals,
          alerts: updateAlert(s, existing.id, (a) => ({
            ...a,
            level: 'high',
            title: 'Вероятно падане',
            details,
            residentId: a.residentId ?? r.id,
            sources: ['camera', 'band'],
            confidence: 0.91,
            timeline: [
              ...a.timeline,
              { t: s.now, text: `Камера + гривна (${r.id}): падане` },
              { t: s.now, text: 'Ниво повишено до', emphasis: 'ВИСОКО' },
            ],
          })),
          announcement: `Тревога повишена до високо ниво: вероятно падане, ${loc.name}.`,
        };
      }
      const alert: Alert = {
        id: `A-0${s.nextAlertNo}`,
        level: 'high',
        title: 'Вероятно падане',
        details,
        residentId: r.id,
        locationId: loc.id,
        sources: ['camera', 'band'],
        confidence: 0.91,
        openedAt: s.now,
        stillSince: s.now,
        state: 'open',
        timeline: [
          { t: s.now, text: 'Камера: човек на пода' },
          { t: s.now, text: `Гривна (${r.id}): удар 3.0 g` },
          { t: s.now, text: 'Ниво:', emphasis: 'ВИСОКО' },
        ],
      };
      return {
        ...s,
        residents,
        vitals,
        alerts: [alert, ...s.alerts],
        nextAlertNo: s.nextAlertNo + 1,
        announcement: `Нова тревога, високо ниво: вероятно падане, ${loc.name}.`,
      };
    }

    case 'togglePrivacy':
      return { ...s, privacy: !s.privacy };
    case 'toggleChime':
      return { ...s, chime: !s.chime };
  }
}

function openAlertAt(s: State, locationId: string) {
  return s.alerts.find((a) => a.state !== 'resolved' && a.locationId === locationId);
}

export const OUTCOME_LABEL: Record<Outcome, string> = {
  ok: 'Проверено – добре',
  needed_help: 'Проверено – нужда от помощ',
  false_alarm: 'Фалшива тревога',
};

// ── Context ────────────────────────────────────────────────────────────────────

interface Store extends State {
  ack: (id: string) => void;
  resolve: (id: string, outcome: Outcome) => void;
  cameraFall: (locationId: string) => void;
  bandImpact: (residentId: string) => void;
  combinedFall: (residentId: string) => void;
  togglePrivacy: () => void;
  toggleChime: () => void;
  /** Re-arm the camera's one-time fall alert. Resolves to whether it worked. */
  resetDetector: () => Promise<boolean>;
}

const Ctx = createContext<Store | null>(null);

export function StoreProvider({ children }: { children: ReactNode }) {
  const [state, dispatch] = useReducer(reducer, undefined, init);

  useEffect(() => {
    const id = setInterval(() => dispatch({ type: 'tick', now: demoNow() }), 1000);
    return () => clearInterval(id);
  }, []);

  // Fall signals from the camera container.
  useEffect(
    () =>
      subscribeToDetector(
        (incident) => dispatch({ type: 'detectorFall', incident }),
        (armed) => dispatch({ type: 'detectorArmed', armed }),
      ),
    [],
  );

  // Once a detector alert is answered ("Отивам" or closed), tell the detector, which then skips
  // the phone alert it sends after 20 s without a response.
  const reported = useRef(new Set<string>());
  useEffect(() => {
    for (const a of state.alerts) {
      if (a.state === 'open') continue;
      for (const incident of a.detectorIncidents ?? []) {
        if (reported.current.has(incident)) continue;
        reported.current.add(incident);
        ackDetectorIncident(incident);
      }
    }
  }, [state.alerts]);

  const store = useMemo<Store>(
    () => ({
      ...state,
      ack: (id) => dispatch({ type: 'ack', id }),
      resolve: (id, outcome) => dispatch({ type: 'resolve', id, outcome }),
      cameraFall: (locationId) => dispatch({ type: 'cameraFall', locationId }),
      bandImpact: (residentId) => dispatch({ type: 'bandImpact', residentId }),
      combinedFall: (residentId) => dispatch({ type: 'combinedFall', residentId }),
      togglePrivacy: () => dispatch({ type: 'togglePrivacy' }),
      toggleChime: () => dispatch({ type: 'toggleChime' }),
      resetDetector: async () => {
        const ok = await resetDetector();
        if (ok) dispatch({ type: 'detectorArmed', armed: true });
        return ok;
      },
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
