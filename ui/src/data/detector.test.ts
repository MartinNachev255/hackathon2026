import { afterEach, describe, expect, it, vi } from 'vitest';
import { FakeEventSource } from '../test/fakeEventSource';
import { DETECTOR_EVENTS_URL, RETRY_MS, ackDetectorIncident, subscribeToDetector } from './detector';

describe('detector link', () => {
  afterEach(() => {
    FakeEventSource.instances = [];
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('calls onFall for each fall event, and ignores clear', () => {
    vi.stubGlobal('EventSource', FakeEventSource);
    const onFall = vi.fn();
    const stop = subscribeToDetector(onFall);

    const [es] = FakeEventSource.instances;
    expect(es.url).toBe(DETECTOR_EVENTS_URL);
    expect(DETECTOR_EVENTS_URL).toBe('/detector/events');
    es.emit('fall', { type: 'fall', id: '1795-1' });
    es.emit('clear', { type: 'clear', id: '1795-2' });
    es.emit('fall', {});
    expect(onFall.mock.calls).toEqual([['1795-1'], [undefined]]);

    stop();
    expect(es.closed).toBe(true);
  });

  it('reconnects after an HTTP error (detector down), but not after unsubscribing', () => {
    vi.useFakeTimers();
    vi.stubGlobal('EventSource', FakeEventSource);
    const stop = subscribeToDetector(() => {});

    // Transient error the browser handles itself: no extra connection
    FakeEventSource.instances[0].onerror!();
    vi.advanceTimersByTime(RETRY_MS);
    expect(FakeEventSource.instances).toHaveLength(1);

    // Browser gave up (e.g. 502): we open a new connection after RETRY_MS
    const first = FakeEventSource.instances[0];
    first.readyState = FakeEventSource.CLOSED;
    first.onerror!();
    vi.advanceTimersByTime(RETRY_MS - 1);
    expect(FakeEventSource.instances).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(FakeEventSource.instances).toHaveLength(2);

    // Pending retry is cancelled on unsubscribe
    const second = FakeEventSource.instances[1];
    second.readyState = FakeEventSource.CLOSED;
    second.onerror!();
    stop();
    vi.advanceTimersByTime(RETRY_MS * 2);
    expect(FakeEventSource.instances).toHaveLength(2);
  });

  it('ackDetectorIncident POSTs the incident and swallows network errors', async () => {
    const fetchMock = vi.fn().mockRejectedValue(new Error('detector down'));
    vi.stubGlobal('fetch', fetchMock);
    ackDetectorIncident('1795-1');
    expect(fetchMock).toHaveBeenCalledWith('/detector/ack', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{"incident":"1795-1"}',
    });
    await Promise.resolve(); // rejection handled, no unhandled error
  });

  it('is a no-op where EventSource does not exist', () => {
    vi.stubGlobal('EventSource', undefined);
    const stop = subscribeToDetector(() => {});
    expect(stop).not.toThrow();
  });
});

