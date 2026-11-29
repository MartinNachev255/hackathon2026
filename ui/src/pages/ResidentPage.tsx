import { Link, useParams } from 'react-router-dom';
import { TrendChart } from '../components/Charts';
import { LevelPill, ResidentDot } from '../components/Level';
import { locationHistory, residentEvents, staff } from '../data/mock';
import { isOutside } from '../data/simulator';
import { useStore } from '../data/store';
import type { LocationHop, Range, Resident, ResidentEvent, VitalsSample } from '../data/types';
import { LEVELS, isLowBattery, locationById, residentName, residentStatus } from '../lib/alerts';
import { at, hhmm } from '../lib/time';

export default function ResidentPage() {
  const { id } = useParams();
  const { residents, alerts, vitals, privacy } = useStore();
  const r = id ? residents[id] : undefined;

  if (!r)
    return (
      <div className="page">
        <h1 className="page-title">Обитателят не е намерен</h1>
        <Link to="/residents" className="btn outline" style={{ alignSelf: 'start' }}>Към обитателите</Link>
      </div>
    );

  const st = residentStatus(r, alerts);
  const name = residentName(r, privacy);
  const series = vitals[r.id] ?? [];
  const loc = locationById(r.locationId);
  const responsible = staff.find((s) => s.id === r.assignedTo)?.short;

  return (
    <div className="page">
      <h1 className="page-title">Обитател – {privacy ? r.id : `${r.initials} (${r.id})`}</h1>

      <section className="card resident-head">
        <ResidentDot level={st.level} label={name} size="lg" />
        <div className="resident-head-text">
          <h2>{name} {!privacy && `(${r.id})`} · {locationById(r.homeRoom).name}</h2>
          <p className="small muted">
            Отговорен служител: {responsible} · Гривна:{' '}
            {!r.band.connected ? (
              'свалена – няма сигнал'
            ) : isLowBattery(r) ? (
              <strong className="val-alert">свързана, батерия {r.band.battery} % – ниска, заредете гривната</strong>
            ) : (
              `свързана, батерия ${r.band.battery} %`
            )}{' '}
            · Сега: {loc.name}
            {loc.beacon ? ` (${loc.beacon})` : ''}
          </p>
        </div>
        <LevelPill level={st.level} text={`${LEVELS[st.level].label} · ${st.label}`} />
        {st.alert && <Link to={`/alerts/${st.alert.id}`} className="btn">Отвори тревогата</Link>}
      </section>

      {r.band.connected ? (
        <div className="vitals-grid">
          <VitalCard title="Пулс" unit="уд/мин" r={r} series={series} pick={(s) => s.pulse} range={r.baseline.pulse} domain={[40, 130]} />
          <VitalCard title="SpO₂" unit="%" r={r} series={series} pick={(s) => s.spo2} range={r.baseline.spo2} domain={[85, 100]} />
          <VitalCard title="Температура на кожата" unit="°C" r={r} series={series} pick={(s) => s.temp} range={r.baseline.temp} domain={[31, 37]} digits={1} />
          <MovementCard r={r} series={series} />
        </div>
      ) : (
        <div className="card muted">Гривната е свалена – няма показатели. Последните данни не се показват, за да не подвеждат.</div>
      )}

      <div className="resident-bottom">
        <LocationTimeline r={r} />
        <RecentEvents r={r} />
      </div>
    </div>
  );
}

function VitalCard({
  title, unit, r, series, pick, range, domain, digits = 0,
}: {
  title: string; unit: string; r: Resident; series: VitalsSample[];
  pick: (s: VitalsSample) => number; range: Range; domain: [number, number]; digits?: number;
}) {
  const { privacy } = useStore();
  const values = series.map(pick);
  const last = values[values.length - 1];
  const out = last !== undefined ? isOutside(last, range) : null;
  return (
    <section className="card vital-card" aria-label={title}>
      <h2>{title}</h2>
      <div className="row vital-value">
        <span className={`big-num ${out ? 'val-alert' : ''}`}>{last?.toFixed(digits)}</span>
        <span className="muted">{unit}</span>
      </div>
      <div className="small muted">Обичайно за {residentName(r, privacy)}: {range.min}–{range.max}</div>
      {out ? (
        <span className="pill medium small-pill">{out === 'above' ? '▲ над обичайното' : '▼ под обичайното'}</span>
      ) : (
        <span className="ok-text">✓ в обичайното</span>
      )}
      <TrendChart values={values} range={range} domain={domain} color={out ? 'var(--high)' : 'var(--norm)'} />
      <div className="axis small muted"><span>преди 2 ч</span><span>сега</span></div>
    </section>
  );
}

function MovementCard({ r, series }: { r: Resident; series: VitalsSample[] }) {
  const values = series.map((s) => s.activity);
  const last = values[values.length - 1] ?? 0;
  const label = last > 0.4 ? 'Ходи' : last > 0.15 ? 'Движи се' : 'Покой';
  const unusual = last > 0.4;
  return (
    <section className="card vital-card" aria-label="Движение (акселерометър)">
      <h2>Движение (акселерометър)</h2>
      <div className="big-num" style={{ color: 'var(--blue)' }}>{label}</div>
      <div className="small muted">Обичайно нощем: {r.usualMovement}</div>
      {unusual ? <span className="ok-text" style={{ color: 'var(--blue)' }}>● активен в момента</span> : <span className="ok-text">✓ в обичайното</span>}
      <TrendChart values={values} domain={[0, 1]} color="var(--navy)" />
      <div className="axis small muted"><span>преди 2 ч</span><span>сега</span></div>
    </section>
  );
}

function LocationTimeline({ r }: { r: Resident }) {
  const { now } = useStore();
  const hops: LocationHop[] = locationHistory[r.id] ?? [{ t: at('22:00'), locationId: r.homeRoom, label: `${locationById(r.homeRoom).name} (легло)` }];
  const all = r.band.connected ? [...hops, { t: now, locationId: r.locationId, label: `${locationById(r.locationId).name}` }] : hops;
  return (
    <section className="card" aria-labelledby="loc-title">
      <div className="row">
        <h2 id="loc-title" style={{ margin: 0 }}>Местоположение по Bluetooth маяци</h2>
        <span className="spacer" />
        <span className="small muted">Точност: ниво стая (най-силен сигнал)</span>
      </div>
      <ol className="hops">
        {all.map((h, i) => (
          <li key={i} className={r.band.connected && i === all.length - 1 ? 'current' : ''}>
            <span className="hop-dot" aria-hidden="true" />
            <time>{r.band.connected && i === all.length - 1 ? `${hhmm(h.t)} · сега` : hhmm(h.t)}</time>
            <span>{h.label ?? locationById(h.locationId).name}</span>
          </li>
        ))}
      </ol>
      <p className="small muted">
        {r.band.connected
          ? 'Маяците отчитат само сигнала на гривната.'
          : 'Гривната е свалена – показва се последното отчетено местоположение.'}
      </p>
    </section>
  );
}

function RecentEvents({ r }: { r: Resident }) {
  const { alerts, privacy } = useStore();
  // Only alerts that carry this resident (band-sourced) can be linked to them.
  const fromAlerts: ResidentEvent[] = alerts
    .filter((a) => a.residentId === r.id)
    .map((a) => ({ t: a.openedAt, level: a.level, text: a.title }));
  const seeded = residentEvents[r.id] ?? [];
  const events = [...fromAlerts, ...seeded.filter((e) => !fromAlerts.some((f) => f.t === e.t))].sort((a, b) => b.t - a.t).slice(0, 6);
  return (
    <section className="card" aria-labelledby="ev-title">
      <h2 id="ev-title">Последни събития – {residentName(r, privacy)}</h2>
      {events.length === 0 ? (
        <p className="muted">Няма събития тази нощ.</p>
      ) : (
        <ul className="events">
          {events.map((e, i) => (
            <li key={i}>
              <LevelPill level={e.level} />
              <time>{hhmm(e.t)}</time>
              <span>{e.text}</span>
            </li>
          ))}
        </ul>
      )}
      <p className="small muted">Показателите показват отклонение от обичайното за този човек, а не диагноза.</p>
    </section>
  );
}
