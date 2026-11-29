import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useStore } from '../data/store';
import type { Alert } from '../data/types';
import { alertSubject, bySeverity, locationById, sourcesLabel } from '../lib/alerts';
import { hhmmss, mss } from '../lib/time';
import { BandIcon, CameraIcon } from './Icons';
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
 * Hard-to-miss alarm for falls, with two clearly different looks:
 * - HIGH (camera + band agree): modal over a pulsing red screen, blinking icon, fast loud siren.
 * - MEDIUM (one sensor only): amber card over a lightly dimmed page, steady icon, soft slow tone.
 * Any button on the popup closes it and stops the sound; an alert that is still unacknowledged
 * pops up (and sounds) again after REMIND_AFTER_MS. The tab title flashes for both.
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

  const dialogRef = useRef<HTMLDivElement>(null);
  const primary = useRef<HTMLButtonElement>(null);
  const prevFocus = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (shown) {
      prevFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      primary.current?.focus();
    } else if (prevFocus.current?.isConnected) {
      prevFocus.current.focus();
      prevFocus.current = null;
    }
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

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      close();
      return;
    }
    if (e.key !== 'Tab') return;
    const focusable = dialogRef.current?.querySelectorAll<HTMLElement>(
      'button:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])',
    );
    if (!focusable || focusable.length === 0) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  };

  const high = shown.level === 'high';
  const cam = shown.sources.includes('camera');
  const band = shown.sources.includes('band');
  const subject = alertSubject(shown, residents, privacy);
  const locName = locationById(shown.locationId).name;

  return (
    <div className={`alarm-backdrop ${shown.level}`} onKeyDown={onKeyDown}>
      <div
        ref={dialogRef}
        className={`alarm-card ${shown.level}`}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="alarm-title"
        aria-describedby="alarm-desc"
      >
        <div className="alarm-head">
          <span className="alarm-icon" aria-hidden="true">{high ? '!' : '▲'}</span>
          <LevelPill level={shown.level} className="alarm-pill" />
          <span className="alarm-time">{hhmmss(shown.openedAt)} · преди {mss(now - shown.openedAt)}</span>
        </div>
        <h2 id="alarm-title" className="alarm-title">
          {shown.title}
        </h2>
        <div id="alarm-desc">
          <p className="alarm-subject">{subject}</p>
          {locName !== subject && <p className="alarm-loc">{locName}</p>}
          <ul className="alarm-sensors" aria-label={sourcesLabel(shown)}>
            <li className={cam ? 'hit' : 'miss'}>
              <CameraIcon /> Камера {cam ? '✓' : '–'}
            </li>
            <li className={band ? 'hit' : 'miss'}>
              <BandIcon /> Гривна {band ? '✓' : '–'}
            </li>
          </ul>
          {!high && <p className="small muted alarm-hint">Само един сензор – проверете на място.</p>}
        </div>
        <div className="alarm-actions">
          <button ref={primary} className={`btn alarm-go ${high ? 'danger' : 'warn'}`} onClick={go}>Отивам</button>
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

/** HIGH: harsh, fast wail. MEDIUM: rounder, slower wail – still clearly audible. */
const sirenVolume = (high: boolean) => (high ? 0.12 : 0.1);
const sirenWave = (high: boolean): OscillatorType => (high ? 'sawtooth' : 'triangle');
const sweepRate = (high: boolean) => (high ? 1.4 : 0.6);

/**
 * Continuous, gap-free siren (650 ↔ 1300 Hz sweep) for as long as `active` is true. A level
 * change (e.g. camera alert upgraded to HIGH) cross-fades to a freshly built siren rather than
 * re-automating the running one, which keeps the gain timeline simple in every browser.
 */
function useSiren(active: boolean, high: boolean) {
  const ctx = useRef<AudioContext | null>(null);

  // Browsers keep audio suspended until the user interacts with the page.
  useEffect(() => {
    const unlock = (e: Event) => {
      if (e.target instanceof Element && e.target.closest('.alarm-actions')) return;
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
      osc.type = sirenWave(high);
      osc.frequency.value = 975;

      const lfo = ac.createOscillator();
      lfo.type = 'sine';
      lfo.frequency.value = sweepRate(high);
      const depth = ac.createGain();
      depth.gain.value = 325;
      lfo.connect(depth).connect(osc.frequency);

      const out = ac.createGain();
      out.gain.setValueAtTime(0, t);
      out.gain.linearRampToValueAtTime(sirenVolume(high), t + 0.05);
      osc.connect(out).connect(ac.destination);

      osc.start(t);
      lfo.start(t);
      s = { osc, lfo, out };
    } catch {
      return; /* audio unavailable – the popup still shows */
    }

    return () => {
      const t = ctx.current!.currentTime;
      s.out.gain.cancelScheduledValues(t);
      s.out.gain.setTargetAtTime(0, t, 0.03);
      s.osc.stop(t + 0.2);
      s.lfo.stop(t + 0.2);
      s.osc.onended = () => s.out.disconnect();
    };
  }, [active, high]); // eslint-disable-line react-hooks/exhaustive-deps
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
