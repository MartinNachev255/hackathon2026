import { render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as mock from './mock';
import { OUTCOME_LABEL, init, reducer, useStore } from './store';
import { HISTORY_LEN, SAMPLE_MS } from './simulator';

// The app starts with only tonight's resolved history (mock.DEMO_STARTUP_FALLS = false), so tests
// create the open alerts they need through the same actions the demo controls dispatch.

describe('store reducer & state invariants', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('init seeds residents, vitals, the resolved history, and default settings', () => {
    const state = init();
    expect(Object.keys(state.residents)).toHaveLength(12);
    expect(state.vitals.R01).toHaveLength(HISTORY_LEN);
    expect(state.vitals.R10).toEqual([]); // disconnected band has no vitals
    expect(state.alerts).toBe(mock.alerts);
    expect(mock.DEMO_STARTUP_FALLS).toBe(false);
    expect(state.alerts).toHaveLength(5);
    expect(state.alerts.every((a) => a.state === 'resolved')).toBe(true);
    expect(state.privacy).toBe(false);
    expect(state.chime).toBe(true);
    expect(state.announcement).toBe('');
    expect(state.nextAlertNo).toBe(415);
  });

  it('ack transitions open -> acknowledged and is idempotent', () => {
    const s0 = reducer(init(), { type: 'bandImpact', residentId: 'R02' });
    const id = s0.alerts[0].id;
    const s1 = reducer(s0, { type: 'ack', id });
    const a1 = s1.alerts.find((a) => a.id === id)!;
    expect(a1.state).toBe('acknowledged');
    expect(a1.acknowledgedBy).toBe('S1');
    expect(a1.acknowledgedAt).toBe(s0.now);
    expect(a1.timeline.at(-1)?.text).toContain('Отивам');

    // Second ack must be a no-op (no duplicate timeline entries)
    const s2 = reducer(s1, { type: 'ack', id });
    const a2 = s2.alerts.find((a) => a.id === id)!;
    expect(a2.timeline).toHaveLength(a1.timeline.length);

    // Ack on an already resolved alert is a no-op
    const s3 = reducer(s0, { type: 'ack', id: 'A-0408' });
    expect(s3.alerts.find((a) => a.id === 'A-0408')).toBe(s0.alerts.find((a) => a.id === 'A-0408'));
  });

  it('resolve closes alert, records outcome, clears resident override, and is idempotent', () => {
    const s0 = reducer(init(), { type: 'bandImpact', residentId: 'R02' });
    const id = s0.alerts[0].id;
    expect(s0.residents.R02.override).toBeDefined();

    const s1 = reducer(s0, { type: 'resolve', id, outcome: 'needed_help' });
    const a1 = s1.alerts.find((a) => a.id === id)!;
    expect(a1.state).toBe('resolved');
    expect(a1.outcome).toBe('needed_help');
    expect(a1.acknowledgedBy).toBe('S1'); // resolving without "Отивам" still records who took it
    expect(a1.acknowledgedAt).toBe(s0.now);
    expect(a1.resolvedBy).toBe('S1');
    expect(a1.resolvedAt).toBe(s0.now);
    expect(a1.timeline.at(-1)?.text).toContain(OUTCOME_LABEL.needed_help);
    expect(s1.residents.R02.override).toBeUndefined();

    // Resolving again is a no-op
    const s2 = reducer(s1, { type: 'resolve', id, outcome: 'false_alarm' });
    expect(s2).toBe(s1);

    // Resolving unknown id is a no-op
    expect(reducer(s0, { type: 'resolve', id: 'NOPE', outcome: 'ok' })).toBe(s0);
  });

  it('resolve keeps the earlier acknowledgement and leaves residents alone for camera-only alerts', () => {
    const s0 = reducer(init(), { type: 'cameraFall', locationId: 'r101' });
    const id = s0.alerts[0].id;
    const sAck = reducer(s0, { type: 'ack', id });
    const later = reducer(sAck, { type: 'tick', now: sAck.now + 5_000 });

    const s1 = reducer(later, { type: 'resolve', id, outcome: 'ok' });
    const a = s1.alerts.find((x) => x.id === id)!;
    expect(a.acknowledgedAt).toBe(sAck.now);
    expect(a.resolvedAt).toBe(later.now);
    expect(s1.residents.R01).toBe(later.residents.R01); // no resident attached, nothing to clear
  });

  it('cameraFall creates anonymous MEDIUM alert and enforces one open alert per room', () => {
    const s0 = init();
    const s1 = reducer(s0, { type: 'cameraFall', locationId: 'r101' });
    const created = s1.alerts[0];
    expect(created.id).toBe('A-0415');
    expect(created.level).toBe('medium');
    expect(created.state).toBe('open');
    expect(created.residentId).toBeUndefined(); // privacy invariant: camera cannot identify people
    expect(created.sources).toEqual(['camera']);
    expect(created.locationId).toBe('r101');
    expect(s1.nextAlertNo).toBe(416);
    expect(s1.announcement).toBe('Нова тревога, средно ниво: човек на пода, Стая 101.');

    // Duplicate cameraFall in same room must be ignored
    const s2 = reducer(s1, { type: 'cameraFall', locationId: 'r101' });
    expect(s2).toBe(s1);

    // Room that already has an open band alert is also ignored
    const sBand = reducer(s0, { type: 'bandImpact', residentId: 'R02' });
    expect(reducer(sBand, { type: 'cameraFall', locationId: 'r102' })).toBe(sBand);

    // Once resolved, the room can raise a new alert
    const sResolved = reducer(s1, { type: 'resolve', id: created.id, outcome: 'ok' });
    const s3 = reducer(sResolved, { type: 'cameraFall', locationId: 'r101' });
    expect(s3.alerts[0].id).toBe('A-0416');
  });

  it('bandImpact creates MEDIUM alert, ignores disconnected band, and fuses with camera alert to HIGH', () => {
    const s0 = init();

    // Disconnected band R10 or unknown resident -> no-op
    expect(reducer(s0, { type: 'bandImpact', residentId: 'R10' })).toBe(s0);
    expect(reducer(s0, { type: 'bandImpact', residentId: 'R99' })).toBe(s0);

    // Calm room r102 (R02, has a camera) -> new MEDIUM band-only alert
    const sBandOnly = reducer(s0, { type: 'bandImpact', residentId: 'R02' });
    const bAlert = sBandOnly.alerts[0];
    expect(bAlert.level).toBe('medium');
    expect(bAlert.residentId).toBe('R02');
    expect(bAlert.sources).toEqual(['band']);
    expect(bAlert.details).toContain('Камерата не вижда човек на пода.');
    expect(sBandOnly.residents.R02.override?.pulse).toBe(112);

    // Bathroom has no camera -> the card says so
    const sBath = reducer(s0, { type: 'bandImpact', residentId: 'R06' });
    expect(sBath.alerts[0]).toMatchObject({ locationId: 'bath', residentId: 'R06' });
    expect(sBath.alerts[0].details).toContain('Само гривна – няма камера.');

    // Second bandImpact in same room with resident already attached -> no duplicate alert
    const sBandDup = reducer(sBandOnly, { type: 'bandImpact', residentId: 'R02' });
    expect(sBandDup.alerts).toHaveLength(sBandOnly.alerts.length);

    // Sensor fusion: cameraFall in r101 followed by bandImpact for R01 (in r101) -> HIGH + R01 attached
    const sCam = reducer(s0, { type: 'cameraFall', locationId: 'r101' });
    const camId = sCam.alerts[0].id;
    const sFused = reducer(sCam, { type: 'bandImpact', residentId: 'R01' });
    expect(sFused.alerts).toHaveLength(sCam.alerts.length); // upgraded in place, not duplicated
    const fused = sFused.alerts.find((a) => a.id === camId)!;
    expect(fused.level).toBe('high');
    expect(fused.title).toBe('Вероятно падане');
    expect(fused.residentId).toBe('R01');
    expect(fused.sources).toEqual(['camera', 'band']);
    expect(fused.confidence).toBe(0.91);
    expect(fused.timeline.at(-1)).toMatchObject({ emphasis: 'ВИСОКО' });
    expect(sFused.announcement).toBe('Тревога повишена до високо ниво: вероятно падане, Стая 101.');
  });

  it('tick appends vitals for connected bands on schedule and never changes alerts', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    const s0 = reducer(init(), { type: 'cameraFall', locationId: 'r101' });

    // Too soon after the last sample: nothing new
    const sSoon = reducer(s0, { type: 'tick', now: s0.now + 1 });
    expect(sSoon.vitals.R01).toBe(s0.vitals.R01);

    const futureNow = s0.now + SAMPLE_MS * 2;
    const sNext = reducer(s0, { type: 'tick', now: futureNow });
    expect(sNext.now).toBe(futureNow);
    expect(sNext.vitals.R01).toHaveLength(HISTORY_LEN); // window stays capped
    expect(sNext.vitals.R01.at(-1)?.t).toBe(futureNow);
    expect(sNext.vitals.R10).toEqual([]); // disconnected stays empty
    expect(sNext.residents.R01.band.battery).toBe(s0.residents.R01.band.battery);

    // No auto-escalation: an unacknowledged alert is left exactly as it was
    expect(sNext.alerts).toBe(s0.alerts);
  });

  it('combinedFall opens a HIGH camera + band alert named by the band', () => {
    const s0 = init();
    const s1 = reducer(s0, { type: 'combinedFall', residentId: 'R12' }); // R12 is in the hall (camera)
    const a = s1.alerts[0];
    expect(a).toMatchObject({ level: 'high', residentId: 'R12', locationId: 'hall', state: 'open' });
    expect(a.sources).toEqual(['camera', 'band']);
    expect(s1.nextAlertNo).toBe(s0.nextAlertNo + 1);
    expect(s1.announcement).toContain('високо');
    expect(s1.residents.R12.override?.activity).toBe(0);

    // A second trigger in the same room does not duplicate the alert.
    const s2 = reducer(s1, { type: 'combinedFall', residentId: 'R12' });
    expect(s2.alerts.filter((x) => x.state !== 'resolved' && x.locationId === 'hall')).toHaveLength(1);
  });

  it('combinedFall upgrades an open camera-only alert in the same room to HIGH', () => {
    const s0 = reducer(init(), { type: 'cameraFall', locationId: 'hall' });
    const camId = s0.alerts[0].id;
    const s1 = reducer(s0, { type: 'combinedFall', residentId: 'R12' });
    const a = s1.alerts.find((x) => x.id === camId)!;
    expect(a).toMatchObject({ level: 'high', residentId: 'R12' });
    expect(a.sources).toEqual(['camera', 'band']);
    expect(s1.alerts).toHaveLength(s0.alerts.length);
  });

  it('combinedFall ignores residents without a band or outside camera rooms', () => {
    const s0 = init();
    expect(reducer(s0, { type: 'combinedFall', residentId: 'R10' })).toBe(s0); // band disconnected
    const inBath = Object.values(s0.residents).find((r) => r.locationId === 'bath' && r.band.connected)!;
    expect(reducer(s0, { type: 'combinedFall', residentId: inBath.id })).toBe(s0);
  });

  it('detectorFall opens one HIGH camera alert in the Стая за хакатона per incident', () => {
    const s0 = init();
    const s1 = reducer(s0, { type: 'detectorFall' });
    const a = s1.alerts[0];
    expect(a).toMatchObject({
      level: 'high',
      title: 'Студент на Унибит се нуждае от помощ',
      locationId: 'hackathon',
      sources: ['camera'],
      state: 'open',
    });
    expect(a.residentId).toBeUndefined(); // a camera cannot say who it is
    expect(s1.announcement).toBe('Нова тревога, високо ниво: Студент на Унибит се нуждае от помощ.');
    expect(a.timeline.at(-1)).toMatchObject({ text: 'Ниво:', emphasis: 'ВИСОКО' });

    // A repeated signal while the alert is still open does not stack up alerts
    expect(reducer(s1, { type: 'detectorFall' })).toBe(s1);

    // After it is resolved, the next fall raises a new one
    const s2 = reducer(s1, { type: 'resolve', id: a.id, outcome: 'ok' });
    expect(reducer(s2, { type: 'detectorFall' }).alerts[0].id).not.toBe(a.id);
  });

  it('detectorFall remembers every incident behind the open alert', () => {
    const s1 = reducer(init(), { type: 'detectorFall', incident: 'b-1' });
    expect(s1.alerts[0].detectorIncidents).toEqual(['b-1']);

    // New fall while the card is still up: same card, incident added
    const s2 = reducer(s1, { type: 'detectorFall', incident: 'b-3' });
    expect(s2.alerts).toHaveLength(s1.alerts.length);
    expect(s2.alerts[0].detectorIncidents).toEqual(['b-1', 'b-3']);

    // New fall arriving after the previous one was acknowledged re-opens the alert so popup/ntfy aren't skipped
    const sAck = reducer(s2, { type: 'ack', id: s2.alerts[0].id });
    expect(sAck.alerts[0].state).toBe('acknowledged');
    const sReopen = reducer(sAck, { type: 'detectorFall', incident: 'b-5' });
    expect(sReopen.alerts[0].state).toBe('open');
    expect(sReopen.alerts[0].acknowledgedBy).toBeUndefined();
    expect(sReopen.alerts[0].detectorIncidents).toEqual(['b-1', 'b-3', 'b-5']);
  });

  it('togglePrivacy and toggleChime flip booleans', () => {
    const s0 = init();
    const s1 = reducer(s0, { type: 'togglePrivacy' });
    expect(s1.privacy).toBe(true);
    const s2 = reducer(s1, { type: 'toggleChime' });
    expect(s2.chime).toBe(false);
  });

  it('useStore throws when rendered outside StoreProvider', () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    function BadComponent() {
      useStore();
      return null;
    }
    expect(() => render(<BadComponent />)).toThrow('useStore must be used inside <StoreProvider>');
    errSpy.mockRestore();
  });
});
