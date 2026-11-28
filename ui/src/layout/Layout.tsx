import { NavLink, Link, Outlet } from 'react-router-dom';
import { useEffect, useRef } from 'react';
import { BellIcon, ChartIcon, GearIcon, MapIcon, MoonIcon, UserIcon } from '../components/Icons';
import { CURRENT_STAFF_ID, SHIFT, staff } from '../data/mock';
import { useStore } from '../data/store';
import { openAlerts } from '../lib/alerts';
import { hhmm } from '../lib/time';

const NAV = [
  { to: '/', label: 'Карта', icon: <MapIcon />, end: true },
  { to: '/alerts', label: 'Тревоги', icon: <BellIcon /> },
  { to: '/residents', label: 'Обитатели', icon: <UserIcon /> },
  { to: '/history', label: 'История', icon: <ChartIcon /> },
  { to: '/settings', label: 'Настройки', icon: <GearIcon /> },
];

export default function Layout() {
  return (
    <div className="app">
      <a href="#main" className="sr-only">Към съдържанието</a>
      <aside className="sidebar">
        <div className="brand">СтражНощ</div>
        <nav className="nav" aria-label="Основна навигация">
          {NAV.map((n) => (
            <NavLink key={n.to} to={n.to} end={n.end}>
              {n.icon}
              <span>{n.label}</span>
            </NavLink>
          ))}
        </nav>
      </aside>
      <div className="main">
        <TopBar />
        <main id="main">
          <Outlet />
        </main>
      </div>
      <Announcer />
      <Chime />
    </div>
  );
}

function TopBar() {
  const { now, alerts, privacy, togglePrivacy } = useStore();
  const me = staff.find((s) => s.id === CURRENT_STAFF_ID)!;
  const open = openAlerts(alerts).length;
  return (
    <header className="topbar">
      <div className="left">
        <span className="shift-icon"><MoonIcon /></span>
        <div>
          <div className="title">{SHIFT.name}</div>
          <div className="sub">{SHIFT.from} – {SHIFT.to}</div>
        </div>
      </div>
      <div className="clock" aria-label={`Час ${hhmm(now)}`}>
        <div className="time">{hhmm(now)}</div>
        <div className="sub">Сега</div>
      </div>
      <div className="right">
        <div className="row">
          <span className="avatar" aria-hidden="true">{me.initials}</span>
          <div>
            <div className="title">{me.name}</div>
            <div className="sub">{me.role}</div>
          </div>
        </div>
        <Link to="/alerts" className="badge-open" aria-label={`Отворени тревоги: ${open}`}>
          <span className={`count ${open === 0 ? 'zero' : ''}`}>{open}</span>
          <span className="label">Отворени</span>
        </Link>
        <button className="toggle" aria-pressed={privacy} onClick={togglePrivacy} title="Скрива инициалите и показва само псевдонимни номера">
          Поверителен<br />режим
        </button>
      </div>
    </header>
  );
}

/** Screen-reader announcements for new / upgraded alerts. */
function Announcer() {
  const { announcement } = useStore();
  return (
    <div className="sr-only" aria-live="assertive" role="alert">
      {announcement}
    </div>
  );
}

/** Repeating chime until every medium/high alert is acknowledged (HIGH every 10 s, MEDIUM every 30 s). */
function Chime() {
  const { alerts, chime, now } = useStore();
  const lastPlayed = useRef(0);
  const ctx = useRef<AudioContext | null>(null);

  const pending = alerts.filter((a) => a.state === 'open' && (a.level === 'high' || a.level === 'medium'));
  const interval = pending.some((a) => a.level === 'high') ? 10_000 : 30_000;

  useEffect(() => {
    if (!chime || pending.length === 0) return;
    if (now - lastPlayed.current < interval) return;
    lastPlayed.current = now;
    try {
      ctx.current ??= new AudioContext();
      const ac = ctx.current;
      if (ac.state === 'suspended') void ac.resume(); // needs a prior user gesture
      [0, 0.25].forEach((delay, i) => {
        const osc = ac.createOscillator();
        const gain = ac.createGain();
        osc.frequency.value = i === 0 ? 880 : 660;
        gain.gain.setValueAtTime(0.0001, ac.currentTime + delay);
        gain.gain.exponentialRampToValueAtTime(0.2, ac.currentTime + delay + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, ac.currentTime + delay + 0.22);
        osc.connect(gain).connect(ac.destination);
        osc.start(ac.currentTime + delay);
        osc.stop(ac.currentTime + delay + 0.25);
      });
    } catch {
      /* audio unavailable – visual alerting still works */
    }
  }, [now, chime, pending.length, interval]);

  return null;
}
