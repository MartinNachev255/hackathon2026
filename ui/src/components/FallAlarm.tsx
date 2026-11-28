import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useStore } from '../data/store';
import type { Alert } from '../data/types';
import { alertSubject, bySeverity, locationById, sourcesLabel } from '../lib/alerts';
import { hhmmss, mss } from '../lib/time';
import { LevelPill } from './Level';

/** Alerts that demand someone go and check: a person on the floor / impact without movement. */
const isUrgent = (a: Alert) => a.state === 'open' && (a.level === 'high' || a.level === 'medium');
/** Popup identity: a level upgrade (camera → camera + band) counts as a new event and re-opens it. */
const keyOf = (a: Alert) => `${a.id}:${a.level}`;

/** Off the main page, wait this long after a popup is closed before showing the next one. */
const NEXT_POPUP_DELAY_MS = 15_000;
/** A closed but still unacknowledged alert pops up again after this long. */
const REMIND_AFTER_MS = 30_000;

/**
 * Hard-to-miss alarm for falls: a modal popup over a pulsing red screen, a continuous siren and a
 * flashing tab title. Any button on the popup closes it and stops the siren; an alert that is
 * still unacknowledged pops up (and sounds) again after REMIND_AFTER_MS.
 */
export default function FallAlarm() {
  const { alerts, residents, privacy, now, chime, ack } = useStore();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  /** Popup key → when it was closed. */
  const [dismissed, setDismissed] = useState<Map<string, number>>(() => new Map());
  const [snoozeUntil, setSnoozeUntil] = useState(0);

  const urgent = alerts.filter(isUrgent).sort(bySeverity);
  const onMain = pathname === '/';
  const isHidden = (a: Alert) => now - (dismissed.get(keyOf(a)) ?? -Infinity) < REMIND_AFTER_MS;
  const queue = urgent.filter((a) => !isHidden(a) && pathname !== `/alerts/${a.id}`);
  const shown = onMain || now >= snoozeUntil ? queue[0] : undefined;

  // The siren sounds only while a popup is up; any interaction with it silences it until the next one.
  useSiren(chime && !!shown, shown?.level === 'high');
  useTitleFlash(urgent.length > 0);

  const primary = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (shown) primary.current?.focus();
  }, [shown?.id, shown?.level]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!shown) return null;

  const close = () => {
    setDismissed((d) => new Map(d).set(keyOf(shown), now));
    setSnoozeUntil(now + NEXT_POPUP_DELAY_MS);
  };
  const go = () => {
    close();
    ack(shown.id);
    navigate(`/alerts/${shown.id}`);
  };
  const open = () => {
    close();
    navigate(`/alerts/${shown.id}`);
  };

  return (
    <div className={`alarm-backdrop ${shown.level}`} onKeyDown={(e) => e.key === 'Escape' && close()}>
      <div
        className={`alarm-card ${shown.level}`}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="alarm-title"
        aria-describedby="alarm-desc"
      >
        <div className="alarm-head">
          <span className="alarm-icon" aria-hidden="true">!</span>
          <LevelPill level={shown.level} className="alarm-pill" />
          <span className="alarm-time">{hhmmss(shown.openedAt)} · преди {mss(now - shown.openedAt)}</span>
        </div>
        <h2 id="alarm-title" className="alarm-title">
          ПАДАНЕ – {shown.title}
        </h2>
        <div id="alarm-desc">
          <p className="alarm-subject">{alertSubject(shown, residents, privacy)}</p>
          <p className="alarm-loc">{locationById(shown.locationId).name}</p>
          <p className="small muted">{sourcesLabel(shown)}</p>
        </div>
        <div className="alarm-actions">
          <button ref={primary} className="btn danger alarm-go" onClick={go}>Отивам</button>
          <button className="btn outline" onClick={open}>Отвори</button>
          <button className="btn ghost" onClick={close}>Скрий</button>
        </div>
        {queue.length > 1 && <p className="alarm-more">+{queue.length - 1} още тревоги</p>}
      </div>
    </div>
  );
}

interface Siren {
  osc: OscillatorNode;
  lfo: OscillatorNode;
  out: GainNode;
}

const SIREN_VOLUME = 0.12;
/** Sweep speed (Hz): faster wail while any HIGH alert is pending. */
const sweepRate = (high: boolean) => (high ? 1.4 : 0.8);

/** Continuous, gap-free siren (650 ↔ 1300 Hz sweep) for as long as `active` is true. */
function useSiren(active: boolean, high: boolean) {
  const ctx = useRef<AudioContext | null>(null);
  const siren = useRef<Siren | null>(null);

  // Browsers keep audio suspended until the user interacts with the page.
  useEffect(() => {
    const unlock = () => {
      try {
        ctx.current ??= new AudioContext();
        if (ctx.current.state === 'suspended') void ctx.current.resume();
      } catch {
        /* audio unavailable */
      }
    };
    window.addEventListener('pointerdown', unlock);
    window.addEventListener('keydown', unlock);
    return () => {
      window.removeEventListener('pointerdown', unlock);
      window.removeEventListener('keydown', unlock);
    };
  }, []);

  useEffect(() => {
    if (!active) return;
    let s: Siren;
    try {
      ctx.current ??= new AudioContext();
      const ac = ctx.current;
      if (ac.state === 'suspended') void ac.resume();
      const t = ac.currentTime;

      const osc = ac.createOscillator();
      osc.type = 'sawtooth';
      osc.frequency.value = 975;

      const lfo = ac.createOscillator();
      lfo.type = 'sine';
      lfo.frequency.value = sweepRate(high);
      const depth = ac.createGain();
      depth.gain.value = 325;
      lfo.connect(depth).connect(osc.frequency);

      const out = ac.createGain();
      out.gain.setValueAtTime(0.0001, t);
      out.gain.exponentialRampToValueAtTime(SIREN_VOLUME, t + 0.05);
      osc.connect(out).connect(ac.destination);

      osc.start(t);
      lfo.start(t);
      s = { osc, lfo, out };
      siren.current = s;
    } catch {
      return; /* audio unavailable – the popup still shows */
    }

    return () => {
      const ac = ctx.current!;
      const t = ac.currentTime;
      s.out.gain.cancelScheduledValues(t);
      s.out.gain.setValueAtTime(s.out.gain.value, t);
      s.out.gain.exponentialRampToValueAtTime(0.0001, t + 0.15);
      s.osc.stop(t + 0.16);
      s.lfo.stop(t + 0.16);
      s.osc.onended = () => s.out.disconnect();
      if (siren.current === s) siren.current = null;
    };
  }, [active]); // eslint-disable-line react-hooks/exhaustive-deps

  // A camera alert upgraded to HIGH speeds up the running siren without restarting it.
  useEffect(() => {
    const s = siren.current;
    if (s && ctx.current) s.lfo.frequency.setTargetAtTime(sweepRate(high), ctx.current.currentTime, 0.1);
  }, [high]);
}

/** Flash the browser tab title so the alarm is visible even from another tab. */
function useTitleFlash(active: boolean) {
  useEffect(() => {
    if (!active) return;
    const base = document.title;
    let on = false;
    const id = setInterval(() => {
      on = !on;
      document.title = on ? '⚠ ТРЕВОГА – Opora' : base;
    }, 1000);
    return () => {
      clearInterval(id);
      document.title = base;
    };
  }, [active]);
}
