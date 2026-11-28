import { render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ESC_STEP_MS, OUTCOME_LABEL, init, reducer, useStore } from './store';
import { HISTORY_LEN, SAMPLE_MS } from './simulator';

describe('store reducer & state invariants', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('init seeds residents, vitals, alerts, and default settings', () => {
    const state = init();
    expect(Object.keys(state.residents)).toHaveLength(12);
    expect(state.vitals.R01).toHaveLength(HISTORY_LEN);
    expect(state.vitals.R10).toEqual([]); // disconnected band has no vitals
    expect(state.alerts.length).toBeGreaterThanOrEqual(8);
    expect(state.privacy).toBe(false);
    expect(state.chime).toBe(true);
    expect(state.nextAlertNo).toBe(415);
  });

  it('ack transitions open -> acknowledged and is idempotent', () => {
    const s0 = init();
    const s1 = reducer(s0, { type: 'ack', id: 'A-0412' });
    const a1 = s1.alerts.find((a) => a.id === 'A-0412')!;
    expect(a1.state).toBe('acknowledged');
    expect(a1.acknowledgedBy).toBe('S1');
    expect(a1.acknowledgedAt).toBe(s0.now);
    expect(a1.timeline.at(-1)?.text).toContain('Отивам');

    // Second ack must be a no-op (no duplicate timeline entries)
    const s2 = reducer(s1, { type: 'ack', id: 'A-0412' });
    const a2 = s2.alerts.find((a) => a.id === 'A-0412')!;
    expect(a2.timeline).toHaveLength(a1.timeline.length);

    // Ack on an already resolved alert is a no-op
    const s3 = reducer(s0, { type: 'ack', id: 'A-0408' });
    expect(s3.alerts.find((a) => a.id === 'A-0408')!.state).toBe('resolved');
  });

  it('resolve closes alert, records outcome, clears resident override, and is idempotent', () => {
    const s0 = init();
    expect(s0.residents.R04.override).toBeDefined();

    const s1 = reducer(s0, { type: 'resolve', id: 'A-0412', outcome: 'needed_help' });
    const a1 = s1.alerts.find((a) => a.id === 'A-0412')!;
    expect(a1.state).toBe('resolved');
    expect(a1.outcome).toBe('needed_help');
    expect(a1.acknowledgedBy).toBe('S1');
    expect(a1.resolvedBy).toBe('S1');
    expect(a1.resolvedAt).toBe(s0.now);
    expect(a1.timeline.at(-1)?.text).toContain(OUTCOME_LABEL.needed_help);
    expect(s1.residents.R04.override).toBeUndefined();

    // Resolving again is a no-op
    const s2 = reducer(s1, { type: 'resolve', id: 'A-0412', outcome: 'false_alarm' });
    expect(s2).toBe(s1);

    // Resolving unknown id is a no-op
    expect(reducer(s0, { type: 'resolve', id: 'NOPE', outcome: 'ok' })).toBe(s0);
  });

  it('escalate climbs steps 1 -> 2 -> 3 and caps at 3', () => {
    const s0 = init();
    const s1 = reducer(s0, { type: 'escalate', id: 'A-0412' });
    const a1 = s1.alerts.find((a) => a.id === 'A-0412')!;
    expect(a1.escalationStep).toBe(2);
    expect(a1.escalateAt).toBe(s0.now + ESC_STEP_MS);
    expect(a1.timeline.at(-1)?.text).toContain('втори служител');

    const s2 = reducer(s1, { type: 'escalate', id: 'A-0412' });
    const a2 = s2.alerts.find((a) => a.id === 'A-0412')!;
    expect(a2.escalationStep).toBe(3);
    expect(a2.timeline.at(-1)?.text).toContain('старша смяна');

    const s3 = reducer(s2, { type: 'escalate', id: 'A-0412' });
    const a3 = s3.alerts.find((a) => a.id === 'A-0412')!;
    expect(a3.escalationStep).toBe(3);
    expect(a3.timeline).toHaveLength(a2.timeline.length);
  });

  it('cameraFall creates anonymous MEDIUM alert and enforces one open alert per room', () => {
    const s0 = init();
    const s1 = reducer(s0, { type: 'cameraFall', locationId: 'r101' });
    const created = s1.alerts[0];
    expect(created.id).toBe('A-0415');
    expect(created.level).toBe('medium');
    expect(created.residentId).toBeUndefined(); // privacy invariant: camera cannot identify people
    expect(created.sources).toEqual(['camera']);
    expect(created.locationId).toBe('r101');
    expect(s1.nextAlertNo).toBe(416);
    expect(s1.announcement).toContain('Стая 101');

    // Duplicate cameraFall in same room must be ignored
    const s2 = reducer(s1, { type: 'cameraFall', locationId: 'r101' });
    expect(s2).toBe(s1);

    // Room that already has an open alert (r104 has A-0412) is also ignored
    const s3 = reducer(s0, { type: 'cameraFall', locationId: 'r104' });
    expect(s3).toBe(s0);
  });

  it('bandImpact creates MEDIUM alert in calm room, ignores disconnected band, and fuses with camera alert to HIGH', () => {
    const s0 = init();

    // Disconnected band R10 or unknown resident -> no-op
    expect(reducer(s0, { type: 'bandImpact', residentId: 'R10' })).toBe(s0);
    expect(reducer(s0, { type: 'bandImpact', residentId: 'R99' })).toBe(s0);

    // Calm room r102 (R02) -> new MEDIUM band-only alert
    const sBandOnly = reducer(s0, { type: 'bandImpact', residentId: 'R02' });
    const bAlert = sBandOnly.alerts[0];
    expect(bAlert.level).toBe('medium');
    expect(bAlert.residentId).toBe('R02');
    expect(bAlert.sources).toEqual(['band']);
    expect(bAlert.details.some((d) => d.includes('Камерата не вижда'))).toBe(true);
    expect(sBandOnly.residents.R02.override?.pulse).toBe(112);

    // Second bandImpact in same room with resident already attached -> updates override, no duplicate alert
    const sBandDup = reducer(sBandOnly, { type: 'bandImpact', residentId: 'R02' });
    expect(sBandDup.alerts).toHaveLength(sBandOnly.alerts.length);

    // Sensor fusion: cameraFall in r101 followed by bandImpact for R01 (in r101) -> upgrades to HIGH + attaches R01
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
    expect(sFused.announcement).toContain('високо ниво');
  });

  it('tick appends vitals for connected bands and auto-escalates only unacknowledged open alerts', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    const s0 = init();
    // Acknowledge A-0413 so we verify acknowledged alerts do NOT auto-escalate
    const sAcked = reducer(s0, { type: 'ack', id: 'A-0413' });
    const a412 = sAcked.alerts.find((a) => a.id === 'A-0412')!;
    const a413 = sAcked.alerts.find((a) => a.id === 'A-0413')!;

    // Jump past both escalateAt times and SAMPLE_MS
    const futureNow = Math.max(a412.escalateAt, a413.escalateAt) + SAMPLE_MS * 2;
    const sNext = reducer(sAcked, { type: 'tick', now: futureNow });

    expect(sNext.now).toBe(futureNow);
    expect(sNext.vitals.R01).toHaveLength(HISTORY_LEN);
    expect(sNext.vitals.R01.at(-1)?.t).toBe(futureNow);
    expect(sNext.vitals.R10).toEqual([]); // disconnected stays empty

    // Open alert escalated from 1 -> 2; acknowledged alert stayed at 1
    expect(sNext.alerts.find((a) => a.id === 'A-0412')!.escalationStep).toBe(2);
    expect(sNext.alerts.find((a) => a.id === 'A-0413')!.escalationStep).toBe(1);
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
