import {
  assign,
  enqueueActions,
  setup,
  type ActorRefFrom,
  type SnapshotFrom,
} from 'xstate';

export const RECONNECT_BASE_MS = 1_000;
export const RECONNECT_MAX_MS = 30_000;

export const CONNECTION_STATUS = {
  Uninstantiated: 'uninstantiated',
  Connecting: 'connecting',
  Open: 'open',
  Closing: 'closing',
  Closed: 'closed',
  Disconnected: 'disconnected',
  Reconnecting: 'reconnecting',
} as const;

export type ConnectionStatus =
  (typeof CONNECTION_STATUS)[keyof typeof CONNECTION_STATUS];

export interface ConnectionHealthPatch {
  status: ConnectionStatus;
  reconnectAttempt: number;
  nextReconnectAt: number | null;
  isStale?: boolean;
}

/**
 * Socket and timer operations the connection machine drives. The manager owns
 * the socket, subscriptions and handlers; the machine owns the phase.
 */
export interface ConnectionPort {
  /** Creates and wires the socket; false when the factory throws. */
  openSocket: () => boolean;
  /** Detaches the active socket, then closes it. */
  closeSocket: (code?: number, reason?: string) => void;
  /** Abandons the active socket without closing it. */
  detachSocket: () => void;
  hasLiveSocket: () => boolean;
  resubscribe: () => void;
  hasSubscriptions: () => boolean;
  now: () => number;
  /** Schedules a single RECONNECT event after the delay. */
  scheduleReconnect: (delayMs: number) => void;
  cancelReconnect: () => void;
  armWatchdog: () => void;
  cancelWatchdog: () => void;
  publishStatus: (patch: ConnectionHealthPatch) => void;
}

interface ConnectionContext {
  reconnectAttempt: number;
  nextReconnectAt: number | null;
  reconnectDelayMs: number;
  stale: boolean;
}

export type ConnectionEvent =
  | { type: 'CONNECT' }
  | { type: 'DISCONNECT' }
  | { type: 'PAUSE' }
  | { type: 'RESUME' }
  | { type: 'OPEN' }
  | { type: 'CLOSE' }
  | { type: 'ERROR' }
  | { type: 'SOCKET_FAILED' }
  | { type: 'RECONNECT' }
  | { type: 'SCHEDULE_RECONNECT' }
  | { type: 'WATCHDOG' };

function patchFor(
  context: ConnectionContext,
  status: ConnectionStatus,
  isStale?: boolean,
): ConnectionHealthPatch {
  return {
    status,
    reconnectAttempt: context.reconnectAttempt,
    nextReconnectAt: context.nextReconnectAt,
    ...(isStale === undefined ? {} : { isStale }),
  };
}

const ENTER_BACKOFF = [
  'dropReconnectAt',
  'publishDisconnected',
  'scheduleReconnect',
  'armReconnect',
] as const;

const ENTER_STALE_BACKOFF = [
  'markStale',
  'cancelReconnectTimer',
  'closeTimedOutSocket',
  'publishDisconnected',
  'scheduleReconnect',
  'armReconnect',
] as const;

/**
 * Connection lifecycle: create a socket, expose open traffic, drop into a
 * capped exponential backoff on close/error/silence, and park on pause or an
 * intentional disconnect. Timers are scheduled through the port so the
 * manager keeps its injected clock.
 */
export function createConnectionMachine(port: ConnectionPort) {
  return setup({
    types: {
      context: {} as ConnectionContext,
      events: {} as ConnectionEvent,
    },
    guards: {
      hasSubscriptions: () => port.hasSubscriptions(),
      hasLiveSocket: () => port.hasLiveSocket(),
      canReconnect: () => port.hasSubscriptions() && !port.hasLiveSocket(),
    },
    actions: {
      startSocket: enqueueActions(({ context, enqueue }) => {
        if (!port.openSocket()) {
          enqueue.raise({ type: 'SOCKET_FAILED' });
          return;
        }
        port.publishStatus(patchFor(context, CONNECTION_STATUS.Connecting));
        port.armWatchdog();
      }),
      publishOpen: ({ context }) => {
        port.publishStatus(patchFor(context, CONNECTION_STATUS.Open, false));
      },
      publishDisconnected: ({ context }) => {
        port.publishStatus(
          patchFor(
            context,
            CONNECTION_STATUS.Disconnected,
            context.stale ? true : undefined,
          ),
        );
      },
      publishReconnecting: ({ context }) => {
        port.publishStatus(patchFor(context, CONNECTION_STATUS.Reconnecting));
      },
      publishClosed: ({ context }) => {
        port.publishStatus(patchFor(context, CONNECTION_STATUS.Closed));
      },
      resetReconnect: assign({
        reconnectAttempt: 0,
        nextReconnectAt: null,
        reconnectDelayMs: 0,
      }),
      dropReconnectAt: assign({ nextReconnectAt: null }),
      markStale: assign({ stale: true }),
      scheduleReconnect: assign(({ context }) => {
        const attempt = context.reconnectAttempt + 1;
        const delay = Math.min(
          RECONNECT_BASE_MS * 2 ** (attempt - 1),
          RECONNECT_MAX_MS,
        );
        return {
          reconnectAttempt: attempt,
          reconnectDelayMs: delay,
          nextReconnectAt: port.now() + delay,
          stale: false,
        };
      }),
      armReconnect: ({ context }) => {
        port.scheduleReconnect(context.reconnectDelayMs);
        port.publishStatus(patchFor(context, CONNECTION_STATUS.Reconnecting));
      },
      cancelReconnectTimer: () => port.cancelReconnect(),
      cancelWatchdog: () => port.cancelWatchdog(),
      closeSocket: () => port.closeSocket(),
      detachSocket: () => port.detachSocket(),
      closeTimedOutSocket: () => port.closeSocket(4000, 'heartbeat timeout'),
      resubscribe: () => port.resubscribe(),
      armWatchdog: () => port.armWatchdog(),
    },
  }).createMachine({
    id: 'connection',
    context: {
      reconnectAttempt: 0,
      nextReconnectAt: null,
      reconnectDelayMs: 0,
      stale: false,
    },
    initial: 'idle',
    on: {
      DISCONNECT: {
        target: '.closed',
        actions: [
          'dropReconnectAt',
          'cancelReconnectTimer',
          'cancelWatchdog',
          'closeSocket',
          'publishClosed',
        ],
      },
      PAUSE: {
        target: '.paused',
        actions: [
          'dropReconnectAt',
          'cancelReconnectTimer',
          'cancelWatchdog',
          'closeSocket',
          'publishClosed',
        ],
      },
    },
    states: {
      idle: {
        on: {
          CONNECT: 'connecting',
          RESUME: { guard: 'hasSubscriptions', target: 'connecting' },
          SCHEDULE_RECONNECT: {
            target: 'reconnecting',
            actions: ['scheduleReconnect', 'armReconnect'],
          },
        },
      },
      connecting: {
        entry: 'startSocket',
        on: {
          OPEN: 'open',
          SOCKET_FAILED: {
            target: 'reconnecting',
            actions: [...ENTER_BACKOFF],
          },
          CLOSE: {
            target: 'reconnecting',
            actions: [...ENTER_BACKOFF],
          },
          ERROR: {
            target: 'error',
            actions: 'publishDisconnected',
          },
          WATCHDOG: {
            target: 'reconnecting',
            actions: [...ENTER_STALE_BACKOFF],
          },
        },
      },
      open: {
        entry: [
          'resetReconnect',
          'cancelReconnectTimer',
          'publishOpen',
          'resubscribe',
          'armWatchdog',
        ],
        on: {
          CLOSE: {
            target: 'reconnecting',
            actions: [...ENTER_BACKOFF],
          },
          ERROR: {
            target: 'error',
            actions: 'publishDisconnected',
          },
          WATCHDOG: {
            target: 'reconnecting',
            actions: [...ENTER_STALE_BACKOFF],
          },
        },
      },
      // The socket failed but has not closed yet; the close event or the
      // watchdog moves the machine into backoff.
      error: {
        on: {
          OPEN: 'open',
          ERROR: { actions: 'publishDisconnected' },
          CONNECT: [
            { guard: 'hasLiveSocket', actions: [] },
            {
              target: 'connecting',
              actions: [
                'detachSocket',
                'dropReconnectAt',
                'cancelReconnectTimer',
              ],
            },
          ],
          RESUME: {
            guard: 'canReconnect',
            target: 'connecting',
            actions: [
              'detachSocket',
              'dropReconnectAt',
              'cancelReconnectTimer',
            ],
          },
          CLOSE: {
            target: 'reconnecting',
            actions: [...ENTER_BACKOFF],
          },
          WATCHDOG: {
            target: 'reconnecting',
            actions: [...ENTER_STALE_BACKOFF],
          },
        },
      },
      reconnecting: {
        on: {
          RECONNECT: {
            target: 'connecting',
            actions: ['dropReconnectAt', 'cancelReconnectTimer'],
          },
          CONNECT: {
            target: 'connecting',
            actions: ['dropReconnectAt', 'cancelReconnectTimer'],
          },
          RESUME: {
            guard: 'hasSubscriptions',
            target: 'connecting',
            actions: ['dropReconnectAt', 'cancelReconnectTimer'],
          },
        },
      },
      paused: {
        on: {
          CONNECT: 'connecting',
          RESUME: [
            { guard: 'hasSubscriptions', target: 'connecting' },
            { target: 'dormant' },
          ],
          PAUSE: { target: 'paused', actions: 'publishClosed' },
        },
      },
      // Closed without an intentional disconnect: a later hide may pause it.
      dormant: {
        on: {
          CONNECT: 'connecting',
          RESUME: { guard: 'hasSubscriptions', target: 'connecting' },
          SCHEDULE_RECONNECT: {
            target: 'reconnecting',
            actions: ['scheduleReconnect', 'armReconnect'],
          },
        },
      },
      closed: {
        on: {
          CONNECT: 'connecting',
          RESUME: [
            { guard: 'hasSubscriptions', target: 'connecting' },
            { target: 'dormant' },
          ],
          PAUSE: { target: 'closed', actions: 'publishClosed' },
        },
      },
    },
  });
}

export type ConnectionMachine = ReturnType<typeof createConnectionMachine>;
export type ConnectionActor = ActorRefFrom<ConnectionMachine>;
export type ConnectionPhase = SnapshotFrom<ConnectionMachine>['value'];

/** Maps the machine phase to the status the manager publishes. */
export function toConnectionStatus(phase: ConnectionPhase): ConnectionStatus {
  switch (phase) {
    case 'idle':
      return CONNECTION_STATUS.Uninstantiated;
    case 'connecting':
      return CONNECTION_STATUS.Connecting;
    case 'open':
      return CONNECTION_STATUS.Open;
    case 'error':
      return CONNECTION_STATUS.Disconnected;
    case 'reconnecting':
      return CONNECTION_STATUS.Reconnecting;
    case 'paused':
    case 'dormant':
    case 'closed':
      return CONNECTION_STATUS.Closed;
    default: {
      const unreachable: never = phase;
      return unreachable;
    }
  }
}
