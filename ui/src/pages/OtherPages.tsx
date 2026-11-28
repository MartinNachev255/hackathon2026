import { useState } from 'react';
import { Link } from 'react-router-dom';
import { LevelPill, ResidentDot } from '../components/Level';
import { locations, staff } from '../data/mock';
import { OUTCOME_LABEL, useStore } from '../data/store';
import { LEVELS, alertSubject, bySeverity, locationById, residentName, residentStatus, sourcesLabel } from '../lib/alerts';
import { hhmm } from '../lib/time';

export function ResidentsPage() {
  const { residents, alerts, privacy } = useStore();
  return (
    <div className="page">
      <h1 className="page-title">Обитатели</h1>
      <div className="resident-list">
        {Object.values(residents).map((r) => {
          const st = residentStatus(r, alerts);
          return (
            <Link key={r.id} to={`/residents/${r.id}`} className="card resident-tile">
              <ResidentDot level={st.level} label={residentName(r, privacy)} />
              <div>
                <strong>{residentName(r, privacy)} {!privacy && <span className="muted">({r.id})</span>}</strong>
                <div className="small muted">{locationById(r.homeRoom).name} · сега: {locationById(r.locationId).short}</div>
                <div className="small">{LEVELS[st.level].label} · {st.label}</div>
              </div>
            </Link>
          );
        })}
      </div>
    </div>
  );
}

export function HistoryPage() {
  const { alerts, residents, privacy } = useStore();
  const sorted = [...alerts].sort((a, b) => b.openedAt - a.openedAt);
  return (
    <div className="page">
      <h1 className="page-title">История на смяната</h1>
      <section className="card">
        <table className="table">
          <thead>
            <tr>
              <th>Отворена</th>
              <th>Ниво</th>
              <th>Тревога</th>
              <th>Източник</th>
              <th>Пое</th>
              <th>Резултат</th>
            </tr>
          </thead>
          <tbody>
            {sorted.map((a) => (
              <tr key={a.id}>
                <td>{hhmm(a.openedAt)}</td>
                <td><LevelPill level={a.level} /></td>
                <td><Link to={`/alerts/${a.id}`}>{a.title} – {alertSubject(a, residents, privacy)}</Link></td>
                <td className="small muted">{sourcesLabel(a)}</td>
                <td>{staff.find((s) => s.id === a.acknowledgedBy)?.short ?? '—'}</td>
                <td>{a.outcome ? OUTCOME_LABEL[a.outcome] : a.state === 'acknowledged' ? 'Поета' : 'Отворена'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </div>
  );
}

/** Settings + demo controls to trigger scenarios live during the presentation. */
export function SettingsPage() {
  const { residents, alerts, chime, toggleChime, cameraFall, bandImpact, combinedFall } = useStore();
  const cameraRooms = locations.filter((l) => l.hasCamera);
  const [room, setRoom] = useState(cameraRooms[0].id);
  const bandResidents = Object.values(residents).filter((r) => r.band.connected);
  const [resident, setResident] = useState(bandResidents[0]?.id ?? '');
  const comboResidents = bandResidents.filter((r) => locationById(r.locationId).hasCamera);
  const [comboResident, setComboResident] = useState(comboResidents[0]?.id ?? '');
  const openCount = alerts.filter((a) => a.state !== 'resolved').sort(bySeverity).length;

  return (
    <div className="page">
      <h1 className="page-title">Настройки</h1>
      <section className="card settings">
        <h2>Табло</h2>
        <label className="row">
          <input type="checkbox" checked={chime} onChange={toggleChime} /> Алармен сигнал до поемане на тревогата
        </label>
      </section>

      <section className="card settings">
        <h2>Демо сценарии</h2>
        <p className="small muted">Симулират събития от камерите и гривните. Текущи тревоги: {openCount}.</p>
        <div className="row wrap">
          <label htmlFor="room">Камера засича човек на пода в</label>
          <select id="room" value={room} onChange={(e) => setRoom(e.target.value)}>
            {cameraRooms.map((l) => (
              <option key={l.id} value={l.id}>{l.name}</option>
            ))}
          </select>
          <button className="btn" onClick={() => cameraFall(room)}>Симулирай падане (камера)</button>
        </div>
        <p className="small muted">Камерата не знае кой е паднал – тревогата показва само стаята.</p>
        <div className="row wrap">
          <label htmlFor="res">Гривна засича удар при</label>
          <select id="res" value={resident} onChange={(e) => setResident(e.target.value)}>
            {bandResidents.map((r) => (
              <option key={r.id} value={r.id}>{r.initials} ({r.id}) – {locationById(r.locationId).short}</option>
            ))}
          </select>
          <button className="btn" onClick={() => bandImpact(resident)}>Симулирай удар (гривна)</button>
        </div>
        <p className="small muted">
          Ако в същата стая вече има тревога от камерата, тя се повишава до ВИСОКО и получава името от гривната.
        </p>
        <div className="row wrap">
          <label htmlFor="combo">Камера и гривна засичат падане при</label>
          <select id="combo" value={comboResident} onChange={(e) => setComboResident(e.target.value)}>
            {comboResidents.map((r) => (
              <option key={r.id} value={r.id}>{r.initials} ({r.id}) – {locationById(r.locationId).short}</option>
            ))}
          </select>
          <button className="btn danger" onClick={() => combinedFall(comboResident)} disabled={!comboResident}>
            Изпрати ВИСОКА тревога (камера + гривна)
          </button>
        </div>
        <p className="small muted">Двата сензора потвърждават падането едновременно – тревогата е ВИСОКА веднага.</p>
      </section>
    </div>
  );
}

export function NotFoundPage() {
  return (
    <div className="page">
      <h1 className="page-title">Страницата не е намерена</h1>
      <Link to="/" className="btn outline" style={{ alignSelf: 'start' }}>Към картата</Link>
    </div>
  );
}
