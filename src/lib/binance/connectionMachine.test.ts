import { afterEach, describe, expect, it, vi } from 'vitest';
import { createActor } from 'xstate';

import {
  CONNECTION_STATUS,
  createConnectionMachine,
  RECONNECT_BASE_MS,
  RECONNECT_MAX_MS,
  toConnectionStatus,
  type ConnectionActor,
  type ConnectionHealthPatch,
  type ConnectionPort,
} from './connectionMachine';

interface HarnessOptions {
  hasSubscriptions?: () => boolean;
  hasLiveSocket?: () => boolean;
}

function createHarness(options: HarnessOptions = {}) {
  let currentTime = 0;
  let openResult = true;
  let socketLive = false;
  const published: ConnectionHealthPatch[] = [];
  const reconnectDelays: number[] = [];

  const port = {
    openSocket: vi.fn(() => openResult),
    closeSocket: vi.fn(),
    detachSocket: vi.fn(),
    hasLiveSocket: vi.fn(() => socketLive),
    resubscribe: vi.fn(),
    hasSubscriptions: vi.fn(options.hasSubscriptions ?? (() => true)),
    now: () => currentTime,
    scheduleReconnect: vi.fn((delayMs: number) => {
      reconnectDelays.push(delayMs);
    }),
    cancelReconnect: vi.fn(),
    armWatchdog: vi.fn(),
    cancelWatchdog: vi.fn(),
    publishStatus: vi.fn((patch: ConnectionHealthPatch) => {
      published.push(patch);
    }),
  } satisfies ConnectionPort;

  const actor: ConnectionActor = createActor(createConnectionMachine(port));
  actor.start();
  actors.add(actor);

  return {
    actor,
    port,
    published,
    reconnectDelays,
    phase: () => actor.getSnapshot().value,
    context: () => actor.getSnapshot().context,
    status: () => toConnectionStatus(actor.getSnapshot().value),
    publishedStatuses: () => published.map((patch) => patch.status),
    setOpenResult(value: boolean) {
      openResult = value;
    },
    setSocketLive(value: boolean) {
      socketLive = value;
    },
    advance(ms: number) {
      currentTime += ms;
    },
  };
}

const actors = new Set<ConnectionActor>();

afterEach(() => {
  for (const actor of actors) actor.stop();
  actors.clear();
});

describe('connection machine', () => {
  it('starts uninstantiated and publishes nothing', () => {
    const h = createHarness();

    expect(h.phase()).toBe('idle');
    expect(h.status()).toBe(CONNECTION_STATUS.Uninstantiated);
    expect(h.published).toHaveLength(0);
    expect(h.port.openSocket).not.toHaveBeenCalled();
  });

  it('opens a socket and publishes connecting', () => {
    const h = createHarness();

    h.actor.send({ type: 'CONNECT' });

    expect(h.phase()).toBe('connecting');
    expect(h.port.openSocket).toHaveBeenCalledTimes(1);
    expect(h.published).toEqual([
      {
        status: CONNECTION_STATUS.Connecting,
        reconnectAttempt: 0,
        nextReconnectAt: null,
      },
    ]);
    expect(h.port.armWatchdog).toHaveBeenCalledTimes(1);
  });

  it('enters backoff when the socket factory throws', () => {
    const h = createHarness();
    h.setOpenResult(false);

    h.actor.send({ type: 'CONNECT' });

    expect(h.phase()).toBe('reconnecting');
    expect(h.publishedStatuses()).toEqual([
      CONNECTION_STATUS.Disconnected,
      CONNECTION_STATUS.Reconnecting,
    ]);
    expect(h.published[0]).toMatchObject({
      reconnectAttempt: 0,
      nextReconnectAt: null,
    });
    expect(h.published[1]).toMatchObject({
      reconnectAttempt: 1,
      nextReconnectAt: RECONNECT_BASE_MS,
    });
    expect(h.reconnectDelays).toEqual([RECONNECT_BASE_MS]);
  });

  it('exposes an open socket and resubscribes once', () => {
    const h = createHarness();
    h.actor.send({ type: 'CONNECT' });

    h.actor.send({ type: 'OPEN' });

    expect(h.phase()).toBe('open');
    expect(h.status()).toBe(CONNECTION_STATUS.Open);
    expect(h.port.resubscribe).toHaveBeenCalledTimes(1);
    expect(h.port.armWatchdog).toHaveBeenCalledTimes(2);
    expect(h.published.at(-1)).toEqual({
      status: CONNECTION_STATUS.Open,
      reconnectAttempt: 0,
      nextReconnectAt: null,
      isStale: false,
    });
  });

  it('grows the backoff exponentially and caps it', () => {
    const h = createHarness();
    h.actor.send({ type: 'CONNECT' });

    const expected = [
      [1000, 1],
      [2000, 2],
      [4000, 3],
      [8000, 4],
      [16_000, 5],
      [30_000, 6],
      [30_000, 7],
    ] as const;

    const seen: number[] = [];
    for (const [delay, attempt] of expected) {
      h.actor.send({ type: 'CLOSE' });

      expect(h.phase()).toBe('reconnecting');
      expect(h.publishedStatuses().slice(-2)).toEqual([
        CONNECTION_STATUS.Disconnected,
        CONNECTION_STATUS.Reconnecting,
      ]);
      expect(h.published.at(-2)).toMatchObject({
        status: CONNECTION_STATUS.Disconnected,
        reconnectAttempt: attempt - 1,
        nextReconnectAt: null,
      });
      expect(h.published.at(-1)).toMatchObject({
        reconnectAttempt: attempt,
        nextReconnectAt: delay,
      });
      expect(h.reconnectDelays.at(-1)).toBe(delay);
      seen.push(delay);

      h.actor.send({ type: 'RECONNECT' });
      expect(h.phase()).toBe('connecting');
    }

    expect(seen).toEqual([1000, 2000, 4000, 8000, 16_000, 30_000, 30_000]);
    expect(Math.max(...seen)).toBe(RECONNECT_MAX_MS);
  });

  it('resets the attempt when the socket opens', () => {
    const h = createHarness();
    h.actor.send({ type: 'CONNECT' });
    h.actor.send({ type: 'CLOSE' });
    h.actor.send({ type: 'RECONNECT' });

    h.actor.send({ type: 'OPEN' });

    expect(h.context().reconnectAttempt).toBe(0);
    expect(h.context().nextReconnectAt).toBeNull();
    expect(h.published.at(-1)).toEqual({
      status: CONNECTION_STATUS.Open,
      reconnectAttempt: 0,
      nextReconnectAt: null,
      isStale: false,
    });

    h.actor.send({ type: 'CLOSE' });
    expect(h.published.at(-1)).toMatchObject({
      reconnectAttempt: 1,
      nextReconnectAt: RECONNECT_BASE_MS,
    });
  });

  it('closes a timed-out socket and reconnects as stale', () => {
    const h = createHarness();
    h.actor.send({ type: 'CONNECT' });
    h.actor.send({ type: 'OPEN' });
    h.port.cancelReconnect.mockClear();

    h.actor.send({ type: 'WATCHDOG' });

    expect(h.phase()).toBe('reconnecting');
    expect(h.port.closeSocket).toHaveBeenCalledWith(4000, 'heartbeat timeout');
    expect(h.port.cancelReconnect).toHaveBeenCalledTimes(1);
    expect(h.publishedStatuses().slice(-2)).toEqual([
      CONNECTION_STATUS.Disconnected,
      CONNECTION_STATUS.Reconnecting,
    ]);
    expect(h.published.at(-2)).toMatchObject({
      status: CONNECTION_STATUS.Disconnected,
      isStale: true,
    });
    expect(h.published.at(-1)).toMatchObject({
      reconnectAttempt: 1,
      nextReconnectAt: RECONNECT_BASE_MS,
    });
  });

  it('parks in error until the socket closes', () => {
    const h = createHarness();
    h.actor.send({ type: 'CONNECT' });

    h.actor.send({ type: 'ERROR' });

    expect(h.phase()).toBe('error');
    expect(h.status()).toBe(CONNECTION_STATUS.Disconnected);
    expect(h.port.closeSocket).not.toHaveBeenCalled();
    expect(h.published.at(-1)).toEqual({
      status: CONNECTION_STATUS.Disconnected,
      reconnectAttempt: 0,
      nextReconnectAt: null,
    });

    h.actor.send({ type: 'CLOSE' });
    expect(h.phase()).toBe('reconnecting');
    expect(h.published.at(-1)).toMatchObject({ reconnectAttempt: 1 });
  });

  it('ignores connect while the failed socket is still live', () => {
    const h = createHarness();
    h.setSocketLive(true);
    h.actor.send({ type: 'CONNECT' });
    h.actor.send({ type: 'ERROR' });
    h.port.detachSocket.mockClear();

    h.actor.send({ type: 'CONNECT' });

    expect(h.phase()).toBe('error');
    expect(h.port.detachSocket).not.toHaveBeenCalled();
    expect(h.port.openSocket).toHaveBeenCalledTimes(1);
  });

  it('reopens from error once the socket is no longer live', () => {
    const h = createHarness();
    h.actor.send({ type: 'CONNECT' });
    h.actor.send({ type: 'ERROR' });
    h.port.detachSocket.mockClear();

    h.actor.send({ type: 'CONNECT' });

    expect(h.phase()).toBe('connecting');
    expect(h.port.detachSocket).toHaveBeenCalledTimes(1);
    expect(h.port.openSocket).toHaveBeenCalledTimes(2);
  });

  it('pauses during backoff, closing the socket and cancelling the timer', () => {
    const h = createHarness();
    h.actor.send({ type: 'CONNECT' });
    h.actor.send({ type: 'CLOSE' });
    h.port.cancelReconnect.mockClear();
    h.port.cancelWatchdog.mockClear();
    h.port.closeSocket.mockClear();

    h.actor.send({ type: 'PAUSE' });

    expect(h.phase()).toBe('paused');
    expect(h.status()).toBe(CONNECTION_STATUS.Closed);
    expect(h.port.cancelReconnect).toHaveBeenCalledTimes(1);
    expect(h.port.cancelWatchdog).toHaveBeenCalledTimes(1);
    expect(h.port.closeSocket).toHaveBeenCalledTimes(1);
    expect(h.published.at(-1)?.status).toBe(CONNECTION_STATUS.Closed);

    h.actor.send({ type: 'RECONNECT' });
    expect(h.phase()).toBe('paused');
  });

  it('resumes a visibility pause with one socket', () => {
    const h = createHarness();
    h.actor.send({ type: 'CONNECT' });
    h.actor.send({ type: 'PAUSE' });

    h.actor.send({ type: 'RESUME' });

    expect(h.phase()).toBe('connecting');
    expect(h.port.openSocket).toHaveBeenCalledTimes(2);
    expect(h.published.at(-1)?.status).toBe(CONNECTION_STATUS.Connecting);
  });

  it('stays closed when resuming without subscriptions', () => {
    const h = createHarness({ hasSubscriptions: () => false });
    h.actor.send({ type: 'CONNECT' });
    h.actor.send({ type: 'PAUSE' });
    h.published.length = 0;

    h.actor.send({ type: 'RESUME' });

    expect(h.phase()).toBe('dormant');
    expect(h.status()).toBe(CONNECTION_STATUS.Closed);
    expect(h.published).toHaveLength(0);
    expect(h.port.openSocket).toHaveBeenCalledTimes(1);

    // a later hide still pauses, matching an explicit resume
    h.actor.send({ type: 'PAUSE' });
    expect(h.phase()).toBe('paused');
    expect(h.published.at(-1)?.status).toBe(CONNECTION_STATUS.Closed);
  });

  it('disconnects while connecting without reconnecting', () => {
    const h = createHarness();
    h.actor.send({ type: 'CONNECT' });
    h.port.cancelReconnect.mockClear();
    h.port.cancelWatchdog.mockClear();
    h.port.closeSocket.mockClear();

    h.actor.send({ type: 'DISCONNECT' });

    expect(h.phase()).toBe('closed');
    expect(h.status()).toBe(CONNECTION_STATUS.Closed);
    expect(h.port.closeSocket).toHaveBeenCalledTimes(1);
    expect(h.port.cancelReconnect).toHaveBeenCalledTimes(1);
    expect(h.port.cancelWatchdog).toHaveBeenCalledTimes(1);
    expect(h.published.at(-1)?.status).toBe(CONNECTION_STATUS.Closed);
  });

  it('cancels backoff on an intentional disconnect', () => {
    const h = createHarness();
    h.actor.send({ type: 'CONNECT' });
    h.actor.send({ type: 'CLOSE' });
    h.port.cancelReconnect.mockClear();

    h.actor.send({ type: 'DISCONNECT' });

    expect(h.phase()).toBe('closed');
    expect(h.port.cancelReconnect).toHaveBeenCalledTimes(1);
    expect(h.context().nextReconnectAt).toBeNull();
    expect(h.published.at(-1)?.status).toBe(CONNECTION_STATUS.Closed);
  });

  it('ignores a late close once the connection has already dropped', () => {
    const h = createHarness();
    h.actor.send({ type: 'CONNECT' });
    h.actor.send({ type: 'CLOSE' });
    const scheduled = h.reconnectDelays.length;
    h.published.length = 0;

    h.actor.send({ type: 'CLOSE' });

    expect(h.phase()).toBe('reconnecting');
    expect(h.reconnectDelays).toHaveLength(scheduled);
    expect(h.published).toHaveLength(0);
    expect(h.context().reconnectAttempt).toBe(1);
  });

  it('counts the next close after a reconnect as a new attempt', () => {
    const h = createHarness();
    h.actor.send({ type: 'CONNECT' });
    h.actor.send({ type: 'CLOSE' });
    h.actor.send({ type: 'RECONNECT' });
    h.actor.send({ type: 'OPEN' });
    h.advance(5000);

    h.actor.send({ type: 'CLOSE' });

    expect(h.phase()).toBe('reconnecting');
    expect(h.published.at(-1)).toMatchObject({
      reconnectAttempt: 1,
      nextReconnectAt: 5000 + RECONNECT_BASE_MS,
    });
  });

  it('reconnects immediately when connect wins over a pending timer', () => {
    const h = createHarness();
    h.actor.send({ type: 'CONNECT' });
    h.actor.send({ type: 'CLOSE' });
    h.port.cancelReconnect.mockClear();

    h.actor.send({ type: 'CONNECT' });

    expect(h.phase()).toBe('connecting');
    expect(h.port.cancelReconnect).toHaveBeenCalledTimes(1);
    expect(h.context().nextReconnectAt).toBeNull();
    expect(h.port.openSocket).toHaveBeenCalledTimes(2);
  });

  it('schedules backoff on demand while uninstantiated', () => {
    const h = createHarness();
    h.advance(500);

    h.actor.send({ type: 'SCHEDULE_RECONNECT' });

    expect(h.phase()).toBe('reconnecting');
    expect(h.published).toEqual([
      {
        status: CONNECTION_STATUS.Reconnecting,
        reconnectAttempt: 1,
        nextReconnectAt: 500 + RECONNECT_BASE_MS,
      },
    ]);
    expect(h.port.openSocket).not.toHaveBeenCalled();
  });
});

describe('toConnectionStatus', () => {
  it.each([
    ['idle', 'uninstantiated'],
    ['connecting', 'connecting'],
    ['open', 'open'],
    ['error', 'disconnected'],
    ['reconnecting', 'reconnecting'],
    ['paused', 'closed'],
    ['dormant', 'closed'],
    ['closed', 'closed'],
  ] as const)('maps %s to %s', (phase, status) => {
    expect(toConnectionStatus(phase)).toBe(status);
  });
});
