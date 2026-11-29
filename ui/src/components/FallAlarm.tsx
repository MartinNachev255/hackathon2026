import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { DETECTOR_LOCATION_ID } from '../data/detector';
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
/** A closed but still unacknowledged alert pops up again after this long (not for YOLO detector alerts). */
const REMIND_AFTER_MS = 30_000;

/**
 * Hard-to-miss alarm for falls, with two clearly different looks:
 * - HIGH (camera + band agree): modal over a pulsing red screen, blinking icon, five fast high beeps every 1.5 s.
 * - MEDIUM (one sensor only): amber card over a lightly dimmed page, steady icon, three beeps every 3 s.
 * Alerts from the YOLO fall detector play a recorded Bulgarian voice message once instead of
 * the beeps (all other alerts keep the beeps). Any button on the popup closes it and stops the sound; an alert that is still unacknowledged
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
  const isHidden = (a: Alert) => {
    const closedAt = dismissed.get(keyOf(a));
    if (closedAt === undefined) return false;
    // YOLO detector alerts never remind: once closed they stay closed until the detector reports a
    // new fall (which re-opens the alert with a later openedAt).
    if (a.locationId === DETECTOR_LOCATION_ID) return closedAt >= a.openedAt;
    return now - closedAt < REMIND_AFTER_MS;
  };
  const queue = urgent.filter((a) => !isHidden(a) && pathname !== `/alerts/${a.id}`);
  const shown = onMain || now >= snoozeUntil ? queue[0] : undefined;

  // The chime sounds only while a popup is up; any interaction with it silences it until the next one.
  // Alerts from the YOLO fall detector play the recorded voice message; all others keep the beeps.
  const fromDetector = shown?.locationId === DETECTOR_LOCATION_ID;
  useSiren(chime && !!shown && !fromDetector, shown?.level === 'high');
  useVoiceAlert(chime && !!shown && fromDetector, shown ? keyOf(shown) : '');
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

/**
 * Urgent but not grating: short staccato beeps in bursts with pauses, like a hospital alarm
 * (IEC 60601-1-8 style), instead of a continuous siren. Triangle tones are bright enough to cut
 * through without the buzz of a sawtooth/square wave.
 * - MEDIUM: three beeps every 3 s.
 * - HIGH: five fast, higher beeps (3 + 2) every 1.5 s, a little louder.
 */
const CHIMES = {
  medium: {
    beeps: [
      { at: 0, freq: 784 },
      { at: 0.22, freq: 784 },
      { at: 0.44, freq: 784 },
    ],
    beepS: 0.16,
    everyMs: 3000,
    volume: 0.12,
  },
  high: {
    beeps: [
      { at: 0, freq: 988 },
      { at: 0.14, freq: 1175 },
      { at: 0.28, freq: 988 },
      { at: 0.56, freq: 1175 },
      { at: 0.7, freq: 988 },
    ],
    beepS: 0.1,
    everyMs: 1500,
    volume: 0.15,
  },
};
type Chime = (typeof CHIMES)['medium'];

/** Schedule one burst into `out`; each beep removes itself from `alive` when done. */
function playChime(ac: AudioContext, out: AudioNode, chime: Chime, alive: Set<OscillatorNode>) {
  const t0 = ac.currentTime + 0.02;
  for (const { at, freq } of chime.beeps) {
    const t = t0 + at;
    const end = t + chime.beepS;
    const osc = ac.createOscillator();
    osc.type = 'triangle';
    osc.frequency.value = freq;
    const env = ac.createGain();
    env.gain.setValueAtTime(0, t);
    env.gain.linearRampToValueAtTime(chime.volume, t + 0.008); // crisp attack, no click
    env.gain.setValueAtTime(chime.volume, end - 0.02);
    env.gain.linearRampToValueAtTime(0, end);
    osc.connect(env).connect(out);
    osc.start(t);
    osc.stop(end + 0.01);
    alive.add(osc);
    osc.onended = () => {
      alive.delete(osc);
      env.disconnect();
    };
  }
}

/**
 * Repeating beep bursts for as long as `active` is true. A level change (e.g. camera alert upgraded
 * to HIGH) stops the current pattern and starts the other one.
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
    const chime = high ? CHIMES.high : CHIMES.medium;
    const alive = new Set<OscillatorNode>();
    let master: GainNode;
    let repeat: ReturnType<typeof setInterval>;
    try {
      ctx.current ??= new AudioContext();
      const ac = ctx.current;
      if (ac.state === 'suspended') void ac.resume();
      master = ac.createGain();
      master.gain.value = 1;
      master.connect(ac.destination);
      playChime(ac, master, chime, alive);
      repeat = setInterval(() => playChime(ac, master, chime, alive), chime.everyMs);
    } catch {
      return; /* audio unavailable – the popup still shows */
    }

    return () => {
      clearInterval(repeat);
      const t = ctx.current!.currentTime;
      master.gain.cancelScheduledValues(t);
      master.gain.setTargetAtTime(0, t, 0.03);
      for (const osc of alive) {
        try {
          osc.stop(t + 0.2);
        } catch {
          /* already stopped */
        }
      }
      setTimeout(() => master.disconnect(), 300);
    };
  }, [active, high]); // eslint-disable-line react-hooks/exhaustive-deps
}

/** Recorded voice message for YOLO detector alerts (served from ui/public/sounds). */
const CAMERA_ALERT_SRC = '/sounds/camera-alert.mp3';

/**
 * Plays the detector alert recording once each time the popup appears. A new `key` (another alert,
 * or a level upgrade) plays it again; closing the popup cuts it off.
 */
function useVoiceAlert(active: boolean, key: string) {
  useEffect(() => {
    if (!active || typeof Audio === 'undefined') return;
    const audio = new Audio(CAMERA_ALERT_SRC);
    void audio.play()?.catch(() => {
      /* blocked until the user interacts with the page, or audio unavailable */
    });
    return () => {
      audio.pause();
      audio.removeAttribute('src');
      audio.load();
    };
  }, [active, key]);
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
