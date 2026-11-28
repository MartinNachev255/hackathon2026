/**
 * Link to the YOLO fall detector container. It pushes Server-Sent Events: `fall` once per confirmed
 * fall, `clear` when nobody is down any more. In Docker, nginx proxies /detector/* to the detector;
 * in `npm run dev`, Vite does the same for a detector on localhost:8081.
 */

export const DETECTOR_EVENTS_URL: string = import.meta.env.VITE_DETECTOR_EVENTS_URL ?? '/detector/events';

/** The room the detector's camera watches, and the alert it raises there. */
export const DETECTOR_LOCATION_ID = 'hackathon';
export const DETECTOR_FALL_TITLE = 'ULSIT Student has fallen in Hackathon Room';

export const RETRY_MS = 3000;

/**
 * Calls `onFall` for every fall the detector reports, reconnecting for as long as the subscription
 * lives. Returns an unsubscribe function. A no-op where EventSource does not exist (e.g. tests).
 */
export function subscribeToDetector(onFall: () => void, url = DETECTOR_EVENTS_URL): () => void {
  if (typeof EventSource === 'undefined') return () => {};
  let es: EventSource | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;

  const connect = () => {
    es = new EventSource(url);
    es.addEventListener('fall', () => onFall());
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
