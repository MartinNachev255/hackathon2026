/** Alert / status level. Colour is never the only signal – always paired with text. */
export type Level = 'norm' | 'low' | 'medium' | 'high' | 'info';

export type AlertSource = 'camera' | 'band';

export type Outcome = 'ok' | 'needed_help' | 'false_alarm';

export type AlertState = 'open' | 'acknowledged' | 'resolved';

export interface Location {
  id: string;
  /** Label shown on the map, e.g. "Стая 104". */
  name: string;
  /** Short label used in tables, e.g. "Стая 104", "Баня". */
  short: string;
  /** Bluetooth beacon id in this location, if any. */
  beacon?: string;
  hasCamera: boolean;
}

export interface Range {
  min: number;
  max: number;
}

export interface Baseline {
  pulse: Range;
  spo2: Range;
  temp: Range;
}

/** Values the simulator drifts towards while a resident is in an abnormal scenario. */
export interface VitalsOverride {
  pulse?: number;
  spo2?: number;
  temp?: number;
  activity?: number;
}

export interface Resident {
  /** Pseudonymous id, e.g. "R04". */
  id: string;
  initials: string;
  homeRoom: string;
  locationId: string;
  /** Who is responsible for this resident on the current shift. */
  assignedTo: string;
  band: { connected: boolean; battery: number };
  baseline: Baseline;
  override?: VitalsOverride;
  /** Usual night-time movement description. */
  usualMovement: string;
}

export interface VitalsSample {
  t: number;
  pulse: number;
  spo2: number;
  temp: number;
  /** 0 = still, 1 = vigorous movement. */
  activity: number;
}

export interface TimelineEntry {
  t: number;
  text: string;
  /** Highlighted part (e.g. level name) rendered after text. */
  emphasis?: string;
}

export interface Alert {
  id: string;
  level: Level;
  /** Observation, never a diagnosis, e.g. "Вероятно падане". */
  title: string;
  /** Extra observation lines shown on the card. */
  details: string[];
  /** Present only when a wristband was a source – cameras cannot identify people. */
  residentId?: string;
  locationId: string;
  sources: AlertSource[];
  confidence: number;
  openedAt: number;
  /** When the person was first seen still / on the floor (for duration). */
  stillSince?: number;
  torsoAngle?: number;
  state: AlertState;
  acknowledgedBy?: string;
  acknowledgedAt?: number;
  resolvedBy?: string;
  resolvedAt?: number;
  outcome?: Outcome;
  /** 1 = on-duty nurse, 2 = second staff member, 3 = senior shift / doctor. */
  escalationStep: 1 | 2 | 3;
  /** When the next escalation step fires if nobody acknowledges. */
  escalateAt: number;
  timeline: TimelineEntry[];
}

export interface ResidentEvent {
  t: number;
  level: Level;
  text: string;
}

export interface LocationHop {
  t: number;
  locationId: string;
  label?: string;
}

export interface Staff {
  id: string;
  name: string;
  short: string;
  initials: string;
  role: string;
}
