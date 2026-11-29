import { useState } from 'react';
import { NavLink, Link, Outlet } from 'react-router-dom';
import FallAlarm from '../components/FallAlarm';
import { BellIcon, ChartIcon, GearIcon, MapIcon, UserIcon } from '../components/Icons';
import { CURRENT_STAFF_ID, staff } from '../data/mock';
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
      <a href="#main" className="sr-only skip-link">Към съдържанието</a>
      <aside className="sidebar">
        <div className="brand">Opora</div>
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
        <main id="main" tabIndex={-1}>
          <Outlet />
        </main>
      </div>
      <Announcer />
      <FallAlarm />
    </div>
  );
}

function TopBar() {
  const { now, alerts } = useStore();
  const me = staff.find((s) => s.id === CURRENT_STAFF_ID)!;
  const open = openAlerts(alerts).length;
  return (
    <header className="topbar">
      <div className="left">
        <CameraReset />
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
        <Link to="/alerts" className="badge-open">
          <span className={`count ${open === 0 ? 'zero' : ''}`}>{open}</span>{' '}
          <span className="label">Тревоги</span>
          <span className="sr-only"> (текущи)</span>
        </Link>
      </div>
    </header>
  );
}

/**
 * The camera sends only one fall alert, then ignores falls until it is re-armed. While it is
 * spent, say so and offer the reset.
 */
function CameraReset() {
  const { detectorArmed, resetDetector } = useStore();
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  if (detectorArmed !== false) return null;

  const reset = async () => {
    setBusy(true);
    const ok = await resetDetector();
    setBusy(false);
    setFailed(!ok);
  };

  return (
    <div className="camera-reset" role="status">
      <span>
        Камерата вече изпрати тревога. Нови падания <strong>не се съобщават</strong>.
        {failed && <span className="camera-reset-error"> Неуспешно, опитайте пак.</span>}
      </span>
      <button type="button" className="btn outline" onClick={reset} disabled={busy}>
        Нулирай камерата
      </button>
    </div>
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
