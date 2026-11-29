/**
 * Link to the YOLO fall detector container. It pushes Server-Sent Events: `fall` once per confirmed
 * fall, `clear` when nobody is down any more. In Docker, nginx proxies /detector/* to the detector;
 * in `npm run dev`, Vite does the same for a detector on localhost:8081.
 */

export const DETECTOR_URL: string = import.meta.env.VITE_DETECTOR_URL ?? '/detector';
export const DETECTOR_EVENTS_URL = `${DETECTOR_URL}/events`;
export const DETECTOR_STATUS_URL = `${DETECTOR_URL}/status`;
export const DETECTOR_RESET_URL = `${DETECTOR_URL}/reset`;

/** The room the detector's camera watches, and the alert it raises there. */
export const DETECTOR_LOCATION_ID = 'hackathon';
export const DETECTOR_FALL_TITLE = 'ULSIT Student has fallen in Hackathon Room';

export const RETRY_MS = 3000;

/**
 * Calls `onFall` (with the detector's incident id) for every fall the detector reports, reconnecting
 * for as long as the subscription lives. Returns an unsubscribe function. A no-op where EventSource
 * does not exist (e.g. tests).
 *
 * The detector sends only one fall alert, then ignores falls until it is re-armed (`resetDetector`).
 * `onArmed` follows that: false after a fall, true after a reset, and the detector's current state
 * on every (re)connect.
 */
export function subscribeToDetector(
  onFall: (incident?: string) => void,
  onArmed: (armed: boolean) => void = () => {},
  url = DETECTOR_EVENTS_URL,
): () => void {
  if (typeof EventSource === 'undefined') return () => {};
  let es: EventSource | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;

  const connect = () => {
    es = new EventSource(url);
    es.addEventListener('open', () => {
      fetchArmed().then((armed) => {
        if (armed !== undefined && !stopped) onArmed(armed);
      });
    });
    es.addEventListener('fall', (e) => {
      onFall(incidentOf(e as MessageEvent));
      onArmed(false);
    });
    es.addEventListener('armed', () => onArmed(true));
    es.onerror = () => {
      // The browser retries dropped connections by itself, but gives up for good on an HTTP
      // error (e.g. 502 while the detector container is down), so retry those here.
      if (es?.readyState === EventSource.CLOSED && !stopped) {
        es.close();
        retry = setTimeout(connect, RETRY_MS);
      }
    };
  };

  connect();
  return () => {
    stopped = true;
    clearTimeout(retry);
    es?.close();
  };
}

function incidentOf(e: MessageEvent | undefined): string | undefined {
  try {
    const id = JSON.parse(e?.data ?? '{}').id;
    return typeof id === 'string' ? id : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Tell the detector someone responded to this fall, so it does not send the phone alert.
 * Fire-and-forget: if the detector is unreachable, the phone alert going out is the safe outcome.
 */
export function ackDetectorIncident(incident: string): void {
  if (typeof fetch === 'undefined') return;
  fetch(`${DETECTOR_URL}/ack`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ incident }),
  }).catch(() => {});
}

/** Whether the detector will send the next fall; undefined if it can't be reached. */
async function fetchArmed(): Promise<boolean | undefined> {
  if (typeof fetch === 'undefined') return undefined;
  try {
    const res = await fetch(DETECTOR_STATUS_URL, { cache: 'no-store' });
    if (!res.ok) return undefined;
    const { armed } = await res.json();
    return typeof armed === 'boolean' ? armed : undefined;
  } catch {
    return undefined;
  }
}

/** Re-arm the detector's one-time fall alert. Resolves to whether the detector confirmed it. */
export async function resetDetector(): Promise<boolean> {
  if (typeof fetch === 'undefined') return false;
  try {
    return (await fetch(DETECTOR_RESET_URL, { method: 'POST' })).ok;
  } catch {
    return false;
  }
}
