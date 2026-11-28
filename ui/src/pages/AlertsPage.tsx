import { useState } from 'react';
import { Link } from 'react-router-dom';
import { BandIcon, CameraIcon } from '../components/Icons';
import { LevelPill } from '../components/Level';
import { staff } from '../data/mock';
import { ESCALATION_LADDER, OUTCOME_LABEL, useStore } from '../data/store';
import type { Alert, Outcome } from '../data/types';
import { alertSubject, openAlerts, sourcesLabel } from '../lib/alerts';
import { hhmm, mss } from '../lib/time';

type Tab = 'open' | 'confirmed' | 'all';

export default function AlertsPage() {
  const { alerts } = useStore();
  const [tab, setTab] = useState<Tab>('open');
  const open = openAlerts(alerts);
  const confirmed = alerts.filter((a) => a.state === 'resolved').sort((a, b) => b.resolvedAt! - a.resolvedAt!);

  return (
    <div className="page">
      <h1 className="page-title">Тревоги – обзор</h1>
      <div className="tabs" role="tablist" aria-label="Тревоги">
        <button role="tab" aria-selected={tab === 'open'} onClick={() => setTab('open')}>Отворени ({open.length})</button>
        <button role="tab" aria-selected={tab === 'confirmed'} onClick={() => setTab('confirmed')}>Потвърдени тази нощ ({confirmed.length})</button>
        <button role="tab" aria-selected={tab === 'all'} onClick={() => setTab('all')}>Всички</button>
      </div>

      {tab !== 'confirmed' && (
        <section aria-label="Отворени тревоги" className="alert-cards">
          {open.length === 0 && <div className="card muted">Няма отворени тревоги.</div>}
          {open.map((a) => (
            <AlertCard key={a.id} a={a} />
          ))}
        </section>
      )}

      <div className="alerts-bottom">
        {tab !== 'open' || confirmed.length > 0 ? <ConfirmedList items={confirmed} /> : null}
        {tab !== 'confirmed' && <EscalationLadder />}
      </div>

      <p className="slogan">Системата наблюдава, човек решава. Проверете обитателя.</p>
    </div>
  );
}

function AlertCard({ a }: { a: Alert }) {
  const { residents, privacy, now, ack } = useStore();
  const next = ESCALATION_LADDER[a.escalationStep] as (typeof ESCALATION_LADDER)[number] | undefined;
  return (
    <article className={`card alert-card ${a.level}`} aria-labelledby={`t-${a.id}`}>
      <div className="alert-card-main">
        <LevelPill level={a.level} className="tag" />
        <h2 id={`t-${a.id}`} className="alert-title">
          {a.title} – {alertSubject(a, residents, privacy)}
        </h2>
        {a.details.map((d) => (
          <p key={d} className="alert-detail">{d}</p>
        ))}
        <div className="sources">
          {a.sources.includes('camera') && <span className="src"><CameraIcon /> Камера</span>}
          {a.sources.includes('band') && <span className="src"><BandIcon /> Гривна</span>}
          {!a.residentId && <span className="src unknown">Обитателят не е идентифициран</span>}
        </div>
      </div>
      <div className="alert-card-side">
        <div className="small muted">Увереност</div>
        <div className={`confidence ${a.level}`}>{a.confidence.toFixed(2)}</div>
        {a.state === 'acknowledged' ? (
          <div className="acked">
            Пое: {staff.find((s) => s.id === a.acknowledgedBy)?.short}, {hhmm(a.acknowledgedAt!)}
            <div className="small muted">Ескалацията е спряна</div>
          </div>
        ) : next ? (
          <>
            <div className="small esc-label">Ескалация към<br /><strong>{next.label.toLowerCase()}</strong> след</div>
            <div className={`countdown ${a.level}`} aria-live="off">{mss(a.escalateAt - now)}</div>
          </>
        ) : (
          <div className="small val-alert">Ескалирано до старша смяна / дежурен лекар</div>
        )}
      </div>
      <div className="alert-card-actions">
        <Link to={`/alerts/${a.id}`} className="btn outline">Отвори</Link>
        <button className="btn" onClick={() => ack(a.id)} disabled={a.state !== 'open'}>
          {a.state === 'open' ? 'Отивам' : 'Поета'}
        </button>
      </div>
    </article>
  );
}

const OUTCOME_LEVEL: Record<Outcome, string> = { ok: 'norm', needed_help: 'medium', false_alarm: 'info' };

function ConfirmedList({ items }: { items: Alert[] }) {
  const { residents, privacy } = useStore();
  return (
    <section className="card" aria-labelledby="confirmed-title">
      <h2 id="confirmed-title">Потвърдени тази нощ</h2>
      <table className="table">
        <thead>
          <tr>
            <th>Резултат</th>
            <th>Тревога</th>
            <th>Източник</th>
            <th>Служител</th>
            <th>Час</th>
          </tr>
        </thead>
        <tbody>
          {items.map((a) => (
            <tr key={a.id}>
              <td><span className={`pill ${OUTCOME_LEVEL[a.outcome!]}`}>{OUTCOME_LABEL[a.outcome!]}</span></td>
              <td><Link to={`/alerts/${a.id}`}>{a.title} – {alertSubject(a, residents, privacy)}</Link></td>
              <td className="small muted">{sourcesLabel(a)}</td>
              <td>{staff.find((s) => s.id === a.resolvedBy)?.initials}</td>
              <td>{hhmm(a.resolvedAt!)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

function EscalationLadder() {
  return (
    <section className="card" aria-labelledby="ladder-title">
      <h2 id="ladder-title">Ескалация на тревогите</h2>
      <ol className="ladder">
        {ESCALATION_LADDER.map((s) => (
          <li key={s.step}>
            <span className="ladder-num">{s.step}</span>
            <span>{s.label}</span>
          </li>
        ))}
      </ol>
      <p className="small muted">Ако никой не поеме тревогата, тя преминава автоматично към следващото ниво.</p>
    </section>
  );
}
