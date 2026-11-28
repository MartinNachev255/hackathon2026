import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Sparkline } from '../components/Charts';
import { BeaconIcon, CameraIcon } from '../components/Icons';
import { LevelLegend, ResidentDot } from '../components/Level';
import { CURRENT_STAFF_ID } from '../data/mock';
import { isOutside } from '../data/simulator';
import { useStore } from '../data/store';
import type { Alert, Level, Resident } from '../data/types';
import { LEVELS, isLowBattery, isOpen, locationById, residentName, residentStatus } from '../lib/alerts';
import { ago } from '../lib/time';

/** Hand-placed floor plan matching the Canva mock-up (7-column grid). */
const PLAN: { id?: string; col: string; row: number; kind?: 'corridor' | 'service' }[] = [
  { id: 'r101', col: '1', row: 1 },
  { id: 'r102', col: '2', row: 1 },
  { id: 'r103', col: '3', row: 1 },
  { id: 'r104', col: '4', row: 1 },
  { id: 'r105', col: '5', row: 1 },
  { id: 'bath', col: '6 / span 2', row: 1, kind: 'service' },
  { col: '1', row: 2 },
  { id: 'corridor', col: '2 / span 5', row: 2, kind: 'corridor' },
  { id: 'hackathon', col: '7', row: 2 },
  { id: 'hall', col: '1', row: 3 },
  { id: 'r106', col: '2', row: 3 },
  { id: 'r107', col: '3', row: 3 },
  { id: 'r108', col: '4', row: 3 },
  { id: 'r109', col: '5', row: 3 },
  { id: 'r110', col: '6', row: 3 },
  { id: 'nurse', col: '7', row: 3, kind: 'service' },
];

const SEVERITY: Record<Level, number> = { high: 4, medium: 3, low: 2, info: 1, norm: 0 };

export default function WardMapPage() {
  return (
    <div className="page">
      <h1 className="page-title">Карта на отделението</h1>
      <div className="map-layout">
        <section className="card map-card" aria-label="План на етажа">
          <FloorPlan />
          <LevelLegend />
        </section>
        <VitalsTable />
      </div>
    </div>
  );
}

function FloorPlan() {
  const { residents, alerts, privacy } = useStore();
  const all = Object.values(residents);
  const open = alerts.filter(isOpen);

  return (
    <div className="floorplan">
      {PLAN.map((cell, i) => {
        if (!cell.id) return <div key={i} className="room empty" style={{ gridColumn: cell.col, gridRow: cell.row }} />;
        const loc = locationById(cell.id);
        const here = all.filter((r) => r.locationId === loc.id);
        const roomAlerts = open.filter((a) => a.locationId === loc.id);
        const worst = roomAlerts.sort((a, b) => SEVERITY[b.level] - SEVERITY[a.level])[0];
        // Camera-only alerts have no resident attached – show an "unknown person" marker.
        const anonymous = roomAlerts.filter((a) => !a.residentId);
        return (
          <div
            key={loc.id}
            className={`room ${cell.kind ?? ''} ${worst ? `alert-${worst.level}` : ''}`}
            style={{ gridColumn: cell.col, gridRow: cell.row }}
          >
            <div className="room-head">
              {loc.beacon && <span className="beacon" title={loc.beacon}><BeaconIcon /></span>}
              <span>{loc.name}</span>
              {loc.hasCamera && <span className="cam" title="Камера (само ключови точки)"><CameraIcon /></span>}
            </div>
            <div className="room-people">
              {here.map((r) => (
                <PersonMarker key={r.id} r={r} alerts={alerts} privacy={privacy} />
              ))}
              {anonymous.map((a) => (
                <AnonymousMarker key={a.id} a={a} />
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
}

function PersonMarker({ r, alerts, privacy }: { r: Resident; alerts: Alert[]; privacy: boolean }) {
  const st = residentStatus(r, alerts);
  const to = st.alert ? `/alerts/${st.alert.id}` : `/residents/${r.id}`;
  return (
    <div className="person">
      <ResidentDot level={st.level} label={residentName(r, privacy)} to={to} />
      {st.level !== 'norm' && <span className={`person-status ${st.level}`}>{st.label}</span>}
    </div>
  );
}

function AnonymousMarker({ a }: { a: Alert }) {
  return (
    <div className="person">
      <ResidentDot level="unknown" label="?" to={`/alerts/${a.id}`} title={`Неидентифициран човек – ${a.title}`} />
      <span className={`person-status ${a.level}`}>{a.title}<br />(камера)</span>
    </div>
  );
}

type Filter = 'all' | 'alerts' | 'mine';

function VitalsTable() {
  const { residents, vitals, alerts, privacy, now } = useStore();
  const [filter, setFilter] = useState<Filter>('all');

  const rows = Object.values(residents)
    .map((r) => ({ r, st: residentStatus(r, alerts), series: vitals[r.id] ?? [] }))
    .filter(({ r, st }) =>
      filter === 'alerts' ? st.alert !== undefined : filter === 'mine' ? r.assignedTo === CURRENT_STAFF_ID : true,
    )
    .sort((a, b) => SEVERITY[b.st.level] - SEVERITY[a.st.level] || a.r.id.localeCompare(b.r.id));

  return (
    <section className="card vitals-card" aria-labelledby="vitals-title">
      <h2 id="vitals-title">Показатели в реално време</h2>
      <div className="tabs" role="tablist" aria-label="Филтър">
        {(
          [
            ['all', 'Всички'],
            ['alerts', 'Само тревоги'],
            ['mine', 'Мои обитатели'],
          ] as const
        ).map(([k, label]) => (
          <button key={k} role="tab" aria-selected={filter === k} onClick={() => setFilter(k)}>
            {label}
          </button>
        ))}
      </div>
      <div className="table-wrap">
        <table className="table vitals">
          <thead>
            <tr>
              <th>Обитател</th>
              <th>Пулс</th>
              <th>SpO₂</th>
              <th>Темп. °C</th>
              <th>Бат. %</th>
              <th>Локация</th>
              <th>Обновено</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(({ r, st, series }) => {
              const last = series[series.length - 1];
              const pulseOut = last && isOutside(last.pulse, r.baseline.pulse);
              const spo2Out = last && isOutside(last.spo2, r.baseline.spo2);
              const tempOut = last && isOutside(last.temp, r.baseline.temp);
              return (
                <tr key={r.id}>
                  <td>
                    <Link to={`/residents/${r.id}`} className="who">
                      <ResidentDot level={st.level} label={residentName(r, privacy)} size="sm" />
                      <span>
                        <strong>{residentName(r, privacy)}</strong>
                        {st.level !== 'norm' && (
                          <span className={`who-status ${st.level}`}>
                            {LEVELS[st.level].label} · {st.label}
                          </span>
                        )}
                      </span>
                    </Link>
                  </td>
                  {last ? (
                    <>
                      <td>
                        <span className="row">
                          <Sparkline values={series.slice(-15).map((s) => s.pulse)} alert={!!pulseOut} width={52} />
                          <span className={pulseOut ? 'val-alert' : ''}>{last.pulse}</span>
                        </span>
                      </td>
                      <td className={spo2Out ? 'val-alert' : ''}>{last.spo2}</td>
                      <td className={tempOut ? 'val-alert' : ''}>{last.temp.toFixed(1)}</td>
                      <td>
                        {isLowBattery(r) ? (
                          <span className="pill low" title="Ниска батерия – заредете гривната">{r.band.battery} ⚠</span>
                        ) : (
                          r.band.battery
                        )}
                      </td>
                    </>
                  ) : (
                    <td colSpan={4} className="muted small">Гривната е свалена – няма данни</td>
                  )}
                  <td>{locationById(r.locationId).short}</td>
                  <td className="muted small">{last ? ago(now - last.t) : '—'}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="small muted">Всички стойности са спрямо личната базова линия на обитателя. Червено = извън обичайното.</p>
    </section>
  );
}
