import { locations } from '../data/mock';
import type { Alert, Level, Location, Resident } from '../data/types';

export const LEVELS: Record<Level, { label: string; hint: string }> = {
  norm: { label: 'НОРМА', hint: 'всичко е наред' },
  low: { label: 'НИСКО', hint: 'нужда от внимание' },
  medium: { label: 'СРЕДНО', hint: 'ескалация към втори служител' },
  high: { label: 'ВИСОКО', hint: 'незабавна проверка' },
  info: { label: 'ИНФО', hint: 'неактивна гривна' },
};

const SEVERITY: Record<Level, number> = { high: 4, medium: 3, low: 2, info: 1, norm: 0 };

export const bySeverity = (a: Alert, b: Alert) =>
  SEVERITY[b.level] - SEVERITY[a.level] || a.openedAt - b.openedAt;

export function locationById(id: string): Location {
  return locations.find((l) => l.id === id) ?? { id, name: id, short: id, hasCamera: false };
}

/** Initials, or the pseudonymous id when privacy mode is on. */
export function residentName(r: Resident, privacy: boolean): string {
  return privacy ? r.id : r.initials;
}

/**
 * Who/where an alert is about. Cameras cannot identify people, so a name is shown only when the
 * alert itself carries a resident (i.e. a wristband was one of its sources).
 */
export function alertSubject(a: Alert, residents: Record<string, Resident>, privacy: boolean): string {
  const loc = locationById(a.locationId);
  const r = a.residentId ? residents[a.residentId] : undefined;
  return r ? `${residentName(r, privacy)}, ${loc.short}` : loc.name;
}

export const isOpen = (a: Alert) => a.state !== 'resolved';

export function openAlerts(alerts: Alert[]): Alert[] {
  return alerts.filter(isOpen).sort(bySeverity);
}

export interface ResidentStatus {
  level: Level;
  label: string;
  alert?: Alert;
}

export function residentStatus(r: Resident, alerts: Alert[]): ResidentStatus {
  const alert = alerts.filter((a) => isOpen(a) && a.residentId === r.id).sort(bySeverity)[0];
  if (alert) return { level: alert.level, label: alert.title, alert };
  if (!r.band.connected) return { level: 'info', label: 'Гривната е свалена' };
  return { level: 'norm', label: 'в обичайното' };
}

export function sourcesLabel(a: Alert): string {
  const cam = a.sources.includes('camera');
  const band = a.sources.includes('band');
  if (cam && band) return 'Камера + гривна';
  return cam ? 'Само камера – обитателят не е идентифициран' : 'Само гривна, без камера';
}
