import { Link, useParams } from 'react-router-dom';
import { LevelPill } from '../components/Level';
import { staff } from '../data/mock';
import { isOutside } from '../data/simulator';
import { ESCALATION_LADDER, OUTCOME_LABEL, useStore } from '../data/store';
import type { Alert } from '../data/types';
import { locationById, residentName, sourcesLabel } from '../lib/alerts';
import { hhmm, hhmmss, mss } from '../lib/time';

export default function AlertDetailPage() {
  const { id } = useParams();
  const { alerts, residents, privacy, now, ack, resolve, escalate } = useStore();
  const a = alerts.find((x) => x.id === id);

  if (!a)
    return (
      <div className="page">
        <h1 className="page-title">Тревогата не е намерена</h1>
        <Link to="/alerts" className="btn outline" style={{ alignSelf: 'start' }}>Към тревогите</Link>
      </div>
    );

  const loc = locationById(a.locationId);
  const r = a.residentId ? residents[a.residentId] : undefined;
  const end = a.resolvedAt ?? now;

  return (
    <div className="page">
      <h1 className="page-title">Детайл на тревога</h1>

      <section className={`card detail-head ${a.level}`}>
        <div>
          <LevelPill level={a.level} className="tag" />
          <h2 className="detail-title">{a.title}</h2>
        </div>
        <div className="detail-subject">
          {r ? (
            <Link to={`/residents/${r.id}`}>
              {residentName(r, privacy)} {!privacy && `(${r.id})`} – {loc.name}
            </Link>
          ) : (
            <>
              <strong>{loc.name}</strong>
              <div className="small muted">Само камера – обитателят не е идентифициран. Проверете на място.</div>
            </>
          )}
        </div>
        <div className="detail-opened">
          <div className="small muted">Отворена в</div>
          <div className={`detail-time ${a.level}`}>{hhmmss(a.openedAt)}</div>
        </div>
      </section>

      <div className="detail-grid">
        <section className="card" aria-labelledby="pv-title">
          <h2 id="pv-title">Изглед за поверителност</h2>
          {a.sources.includes('camera') ? (
            <>
              <Skeleton />
              <p className="small muted">Само ключови точки. Без видео.</p>
            </>
          ) : (
            <div className="no-camera">Няма камера в помещението.<br />Данни само от гривната.</div>
          )}
          <dl className="kv">
            {a.torsoAngle !== undefined && (
              <>
                <dt>Наклон на торса</dt>
                <dd className={`kv-val ${a.level}`}>{a.torsoAngle}°</dd>
              </>
            )}
            {a.stillSince !== undefined && (
              <>
                <dt>Продължителност</dt>
                <dd className={`kv-val ${a.level}`}>{Math.round((end - a.stillSince) / 1000)} s</dd>
              </>
            )}
            <dt>Източник</dt>
            <dd>{sourcesLabel(a)}</dd>
          </dl>
        </section>

        <section className="card" aria-labelledby="tl-title">
          <h2 id="tl-title">Хронология на събитието</h2>
          <ol className="timeline">
            {a.timeline.map((e, i) => (
              <li key={i}>
                <time>{hhmmss(e.t)}</time>
                <span>
                  {e.text} {e.emphasis && <strong className={`emph ${a.level}`}>{e.emphasis}</strong>}
                </span>
              </li>
            ))}
          </ol>
        </section>

        <section className="card" aria-labelledby="cv-title">
          <h2 id="cv-title">Текущи показатели</h2>
          {r ? <CurrentVitals residentId={r.id} /> : <p className="muted">Няма свързана гривна – показателите не са налични, докато обитателят не бъде идентифициран.</p>}
        </section>
      </div>

      <section className="card actions-card" aria-labelledby="act-title">
        {a.state === 'resolved' ? (
          <div className="row">
            <h2 id="act-title" style={{ margin: 0 }}>Затворена</h2>
            <span className={`pill ${a.outcome === 'ok' ? 'norm' : a.outcome === 'needed_help' ? 'medium' : 'info'}`}>{OUTCOME_LABEL[a.outcome!]}</span>
            <span className="muted">
              от {staff.find((s) => s.id === a.resolvedBy)?.short} в {hhmm(a.resolvedAt!)}
            </span>
          </div>
        ) : (
          <>
            <div className="row">
              <h2 id="act-title" style={{ margin: 0 }}>Потвърждението е задължително</h2>
              <span className="spacer" />
              <EscalationStatus a={a} now={now} />
            </div>
            <div className="action-buttons">
              {a.state === 'open' && <button className="btn" onClick={() => ack(a.id)}>Отивам</button>}
              <button className="btn ok" onClick={() => resolve(a.id, 'ok')}>{OUTCOME_LABEL.ok}</button>
              <button className="btn help" onClick={() => resolve(a.id, 'needed_help')}>{OUTCOME_LABEL.needed_help}</button>
              <button className="btn false" onClick={() => resolve(a.id, 'false_alarm')}>{OUTCOME_LABEL.false_alarm}</button>
              <button className="btn ghost" onClick={() => escalate(a.id)} disabled={a.escalationStep >= 3}>Ескалирай сега</button>
            </div>
          </>
        )}
      </section>
    </div>
  );
}

function EscalationStatus({ a, now }: { a: Alert; now: number }) {
  if (a.state === 'acknowledged')
    return <span className="small">Пое: {staff.find((s) => s.id === a.acknowledgedBy)?.short} · ескалацията е спряна</span>;
  const current = ESCALATION_LADDER[a.escalationStep - 1];
  const next = ESCALATION_LADDER[a.escalationStep] as (typeof ESCALATION_LADDER)[number] | undefined;
  return (
    <span className="small">
      Ниво {a.escalationStep}: {current.label}
      {next && <> · към „{next.label}“ след <strong>{mss(a.escalateAt - now)}</strong></>}
    </span>
  );
}

function CurrentVitals({ residentId }: { residentId: string }) {
  const { residents, vitals } = useStore();
  const r = residents[residentId];
  const last = vitals[residentId]?.at(-1);
  if (!last) return <p className="muted">Гривната е свалена – няма данни.</p>;
  const pulseOut = isOutside(last.pulse, r.baseline.pulse);
  return (
    <dl className="kv vitals-kv">
      <dt>Пулс</dt>
      <dd>
        <span className={`kv-val ${pulseOut ? 'high' : ''}`}>{last.pulse}</span> <span className="small">уд/мин</span>
        <div className="small muted">
          Обичайно {r.baseline.pulse.min}–{r.baseline.pulse.max}
          {pulseOut && <span className="val-alert"> · Далеч от обичайното</span>}
        </div>
      </dd>
      <dt>SpO₂</dt>
      <dd><span className="kv-val">{last.spo2} %</span></dd>
      <dt>Температура</dt>
      <dd><span className="kv-val">{last.temp.toFixed(1)} °C</span></dd>
      <dt>Батерия</dt>
      <dd><span className="kv-val">{r.band.battery} %</span></dd>
      <dt>Местоположение</dt>
      <dd>{locationById(r.locationId).beacon}</dd>
    </dl>
  );
}

/** Keypoint-only privacy view: a stick figure lying on the floor. No video is ever shown. */
function Skeleton() {
  const pts = {
    head: [62, 96], neck: [82, 100], lsh: [84, 92], rsh: [84, 110], lel: [98, 82], rel: [100, 122],
    lwr: [112, 76], rwr: [116, 128], hip: [140, 104], lhip: [140, 96], rhip: [140, 112],
    lkn: [172, 90], rkn: [172, 116], lan: [204, 92], ran: [204, 120],
  } as const;
  const bones: [keyof typeof pts, keyof typeof pts][] = [
    ['neck', 'hip'], ['lsh', 'rsh'], ['lsh', 'lel'], ['lel', 'lwr'], ['rsh', 'rel'], ['rel', 'rwr'],
    ['lhip', 'rhip'], ['lhip', 'lkn'], ['lkn', 'lan'], ['rhip', 'rkn'], ['rkn', 'ran'],
  ];
  return (
    <svg viewBox="0 0 260 150" className="skeleton" role="img" aria-label="Схема от ключови точки: човек, легнал на пода">
      <rect x="0" y="0" width="260" height="150" rx="10" fill="var(--navy)" />
      <line x1="10" y1="138" x2="250" y2="138" stroke="#3b5582" strokeDasharray="4 4" />
      {bones.map(([a, b]) => (
        <line key={a + b} x1={pts[a][0]} y1={pts[a][1]} x2={pts[b][0]} y2={pts[b][1]} stroke="#8fb3ff" strokeWidth="3" strokeLinecap="round" />
      ))}
      <circle cx={pts.head[0]} cy={pts.head[1]} r="11" fill="none" stroke="#8fb3ff" strokeWidth="3" />
      {Object.entries(pts).map(([k, [x, y]]) => (k === 'head' ? null : <circle key={k} cx={x} cy={y} r="3.5" fill="#fff" />))}
    </svg>
  );
}
