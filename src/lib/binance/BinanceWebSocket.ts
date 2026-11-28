import { createActor } from 'xstate';

import { useMarketHealthStore } from '../../stores/marketHealth';
import {
  createConnectionMachine,
  toConnectionStatus,
  type ConnectionActor,
  type ConnectionHealthPatch,
  type ConnectionPort,
  type ConnectionStatus,
} from './connectionMachine';

export {
  CONNECTION_STATUS,
  type ConnectionHealthPatch,
  type ConnectionStatus,
} from './connectionMachine';

// single multiplexed combined-stream endpoint
const STREAM_URL = 'wss://stream.binance.com:9443/stream';
const DEFAULT_WATCHDOG_MS = 30_000;
const MESSAGE_WINDOW_MS = 1_000;
const MESSAGE_WINDOW_CAPACITY = 2_048;

// numeric readyState values keep module import safe where WebSocket is absent
const SOCKET_CONNECTING = 0;
const SOCKET_OPEN = 1;

type MessageHandler = (data: unknown) => void;
type StatusHandler = (status: ConnectionStatus) => void;

export type SocketFactory = (url: string) => WebSocket;
type TimeoutHandle = unknown;

export interface BinanceWebSocketTimers {
  setTimeout?: (callback: () => void, delay: number) => TimeoutHandle;
  clearTimeout?: (handle: TimeoutHandle) => void;
}

export interface BinanceWebSocketOptions extends BinanceWebSocketTimers {
  socketFactory?: SocketFactory;
  now?: () => number;
  watchdogMs?: number;
  publishHealth?: (patch: ConnectionHealthPatch) => void;
}

export interface ConnectionMetrics {
  status: ConnectionStatus;
  messagesPerSecond: number;
  lastMessageAt: number | null;
  reconnectAttempt: number;
  nextReconnectAt: number | null;
}

type TimerGlobal = {
  setTimeout: (callback: () => void, delay: number) => TimeoutHandle;
  clearTimeout: (handle: TimeoutHandle) => void;
};

type WebSocketGlobal = {
  WebSocket?: new (url: string) => WebSocket;
};

function defaultSocketFactory(url: string): WebSocket {
  const socketCtor = (globalThis as unknown as WebSocketGlobal).WebSocket;
  if (typeof socketCtor !== 'function') {
    throw new TypeError('WebSocket is unavailable');
  }
  return new socketCtor(url);
}

function defaultSetTimeout(callback: () => void, delay: number): TimeoutHandle {
  return (globalThis as unknown as TimerGlobal).setTimeout(callback, delay);
}

function defaultClearTimeout(handle: TimeoutHandle): void {
  (globalThis as unknown as TimerGlobal).clearTimeout(handle);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

// SUBSCRIBE/UNSUBSCRIBE acks carry result:null and an id (which may be 0);
// error replies carry code/msg. Neither is market data.
function isControlResponse(parsed: Record<string, unknown>): boolean {
  if (!('id' in parsed)) return false;
  return 'result' in parsed || 'error' in parsed || 'code' in parsed;
}

export class BinanceWebSocketManager {
  private socket: WebSocket | null = null;
  // incremented whenever the active socket is replaced or invalidated, so
  // late open/message/close/error events from an old socket can be ignored
  private socketGeneration = 0;
  // stream -> handler -> registration count, so the same callback can be
  // registered twice and still only receive one call per frame
  private subscriptions: Map<string, Map<MessageHandler, number>> = new Map();
  private statusHandlers: Set<StatusHandler> = new Set();
  private messageId = 1;

  private reconnectTimer: TimeoutHandle | null = null;
  private watchdogTimer: TimeoutHandle | null = null;
  private lastMessageAt: number | null = null;
  private messageWindow: number[] = [];
  private visibilityHandler: (() => void) | null = null;
  private visibilityCleanup: (() => void) | null = null;

  private readonly actor: ConnectionActor;
  // status visible to handlers while an action is publishing; at rest the
  // actor snapshot is the source of truth
  private publishing: ConnectionHealthPatch | null = null;

  private readonly socketFactory: SocketFactory;
  private readonly scheduleTimeout: (
    callback: () => void,
    delay: number,
  ) => TimeoutHandle;
  private readonly cancelTimeout: (handle: TimeoutHandle) => void;
  private readonly now: () => number;
  private readonly watchdogMs: number;
  private readonly healthPublisher: (patch: ConnectionHealthPatch) => void;

  constructor(options: BinanceWebSocketOptions = {}) {
    this.socketFactory = options.socketFactory ?? defaultSocketFactory;
    this.scheduleTimeout = options.setTimeout ?? defaultSetTimeout;
    this.cancelTimeout = options.clearTimeout ?? defaultClearTimeout;
    this.now = options.now ?? (() => Date.now());
    this.watchdogMs = options.watchdogMs ?? DEFAULT_WATCHDOG_MS;
    this.healthPublisher = options.publishHealth ?? (() => {});

    this.actor = createActor(
      createConnectionMachine(this.createConnectionPort()),
    );
    this.actor.start();
  }

  connect(): void {
    this.actor.send({ type: 'CONNECT' });
  }

  private createConnectionPort(): ConnectionPort {
    return {
      openSocket: () => this.openSocket(),
      closeSocket: (code, reason) => this.closeSocket(code, reason),
      detachSocket: () => this.detachSocket(),
      hasLiveSocket: () => this.hasLiveSocket(),
      resubscribe: () => this.resubscribeAll(),
      hasSubscriptions: () => this.subscriptions.size > 0,
      now: () => this.now(),
      scheduleReconnect: (delayMs) => this.scheduleReconnectTimer(delayMs),
      cancelReconnect: () => this.clearReconnectTimer(),
      armWatchdog: () => this.armWatchdogForActiveSocket(),
      cancelWatchdog: () => this.clearWatchdogTimer(),
      publishStatus: (patch) => this.publishStatus(patch),
    };
  }

  private openSocket(): boolean {
    let socket: WebSocket;
    try {
      socket = this.socketFactory(STREAM_URL);
    } catch {
      return false;
    }

    const generation = this.socketGeneration + 1;
    this.socketGeneration = generation;
    this.socket = socket;

    socket.addEventListener('open', () => {
      this.handleOpen(socket, generation);
    });

    socket.addEventListener('message', (event) => {
      this.handleMessage(socket, generation, event);
    });

    socket.addEventListener('close', () => {
      this.handleClose(socket, generation);
    });

    socket.addEventListener('error', () => {
      this.handleError(socket, generation);
    });

    return true;
  }

  private handleOpen(socket: WebSocket, generation: number): void {
    if (!this.isActiveSocket(socket, generation)) return;
    this.actor.send({ type: 'OPEN' });
  }

  private handleMessage(
    socket: WebSocket,
    generation: number,
    event: MessageEvent,
  ): void {
    if (!this.isActiveSocket(socket, generation)) return;

    const timestamp = this.now();
    this.lastMessageAt = timestamp;
    this.recordMessage(timestamp);
    // any traffic proves liveness, so the idle window restarts here
    this.armWatchdog(socket, generation);

    let parsed: unknown;
    try {
      parsed = JSON.parse(String(event.data));
    } catch {
      return;
    }

    if (!isRecord(parsed)) return;

    if (parsed.ping !== undefined) {
      if (this.isOpenSocket()) {
        socket.send(JSON.stringify({ pong: parsed.ping }));
      }
      return;
    }

    if (isControlResponse(parsed)) return;

    if (typeof parsed.stream === 'string' && 'data' in parsed) {
      const handlers = this.subscriptions.get(parsed.stream);
      if (!handlers) return;
      // iterate keys: a handler registered twice still runs once per frame
      for (const handler of handlers.keys()) handler(parsed.data);
    }
  }

  private handleClose(socket: WebSocket, generation: number): void {
    if (!this.isActiveSocket(socket, generation)) return;

    this.socket = null;
    this.socketGeneration += 1;
    this.clearWatchdogTimer();
    this.actor.send({ type: 'CLOSE' });
  }

  private handleError(socket: WebSocket, generation: number): void {
    if (!this.isActiveSocket(socket, generation)) return;
    // the close event drives reconnection; wait for it (watchdog covers hangs)
    this.actor.send({ type: 'ERROR' });
  }

  disconnect(): void {
    this.actor.send({ type: 'DISCONNECT' });
  }

  forceDisconnect(): void {
    this.socket?.close(1000, 'forced test disconnect');
  }

  scheduleReconnect(): void {
    this.actor.send({ type: 'SCHEDULE_RECONNECT' });
  }

  subscribe(streamName: string, handler: MessageHandler): () => void {
    let handlers = this.subscriptions.get(streamName);
    if (!handlers) {
      handlers = new Map();
      this.subscriptions.set(streamName, handlers);
      // only the first registration opens the stream
      this.sendSubscribe(streamName);
    }
    handlers.set(handler, (handlers.get(handler) ?? 0) + 1);

    let active = true;
    return () => {
      if (!active) return;
      active = false;

      const current = this.subscriptions.get(streamName);
      const count = current?.get(handler);
      if (!current || count === undefined) return;

      if (count > 1) {
        current.set(handler, count - 1);
        return;
      }

      current.delete(handler);
      if (current.size === 0) {
        this.subscriptions.delete(streamName);
        // only the final removal closes the stream
        this.sendUnsubscribe(streamName);
      }
    };
  }

  sendSubscribe(streamName: string): void {
    if (!this.isOpenSocket()) return;
    this.sendRaw({
      method: 'SUBSCRIBE',
      params: [streamName],
      id: this.messageId++,
    });
  }

  sendUnsubscribe(streamName: string): void {
    if (!this.isOpenSocket()) return;
    this.sendRaw({
      method: 'UNSUBSCRIBE',
      params: [streamName],
      id: this.messageId++,
    });
  }

  private resubscribeAll(): void {
    const streams = Array.from(this.subscriptions.keys());
    if (streams.length === 0) return;

    this.sendRaw({
      method: 'SUBSCRIBE',
      params: streams,
      id: this.messageId++,
    });
  }

  private sendRaw(payload: unknown): void {
    const socket = this.socket;
    if (!socket || socket.readyState !== SOCKET_OPEN) return;
    socket.send(JSON.stringify(payload));
  }

  pause(): void {
    this.actor.send({ type: 'PAUSE' });
  }

  resume(): void {
    this.actor.send({ type: 'RESUME' });
  }

  onStatusChange(handler: StatusHandler): () => void {
    this.statusHandlers.add(handler);
    return () => this.statusHandlers.delete(handler);
  }

  getStatus(): ConnectionStatus {
    return (
      this.publishing?.status ??
      toConnectionStatus(this.actor.getSnapshot().value)
    );
  }

  getConnectionMetrics(): ConnectionMetrics {
    const timestamp = this.now();
    const cutoff = timestamp - MESSAGE_WINDOW_MS;

    let kept = 0;
    for (let index = 0; index < this.messageWindow.length; index += 1) {
      const messageAt = this.messageWindow[index];
      if (messageAt > cutoff) {
        this.messageWindow[kept] = messageAt;
        kept += 1;
      }
    }
    this.messageWindow.length = kept;

    const snapshot = this.actor.getSnapshot();
    const published = this.publishing;

    return {
      status: published ? published.status : toConnectionStatus(snapshot.value),
      messagesPerSecond: kept,
      lastMessageAt: this.lastMessageAt,
      reconnectAttempt: published
        ? published.reconnectAttempt
        : snapshot.context.reconnectAttempt,
      nextReconnectAt: published
        ? published.nextReconnectAt
        : snapshot.context.nextReconnectAt,
    };
  }

  setupVisibilityHandler(): () => void {
    if (typeof document === 'undefined') return () => {};
    if (this.visibilityCleanup) return this.visibilityCleanup;

    const handler = () => {
      if (typeof document === 'undefined') return;
      const phase = this.actor.getSnapshot().value;
      if (document.hidden) {
        // an intentional disconnect stays in charge; hiding must not re-arm it
        if (phase !== 'closed') this.pause();
        return;
      }
      // resume only a visibility pause, never an intentional disconnect
      if (phase === 'paused') this.resume();
    };

    document.addEventListener('visibilitychange', handler);

    const cleanup = () => {
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handler);
      }
      if (this.visibilityHandler === handler) {
        this.visibilityHandler = null;
        this.visibilityCleanup = null;
      }
    };

    this.visibilityHandler = handler;
    this.visibilityCleanup = cleanup;
    return cleanup;
  }

  private publishStatus(patch: ConnectionHealthPatch): void {
    const previous = this.publishing;
    this.publishing = patch;
    try {
      this.statusHandlers.forEach((handler) => handler(patch.status));
      this.healthPublisher(patch);
    } catch (error) {
      // a throwing subscriber must not error the connection actor
      globalThis.reportError?.(error);
    } finally {
      this.publishing = previous;
    }
  }

  private isActiveSocket(socket: WebSocket, generation: number): boolean {
    return this.socket === socket && this.socketGeneration === generation;
  }

  private isOpenSocket(): boolean {
    return this.socket !== null && this.socket.readyState === SOCKET_OPEN;
  }

  private hasLiveSocket(): boolean {
    const readyState = this.socket?.readyState;
    return readyState === SOCKET_CONNECTING || readyState === SOCKET_OPEN;
  }

  private recordMessage(timestamp: number): void {
    if (this.messageWindow.length >= MESSAGE_WINDOW_CAPACITY) {
      this.messageWindow.shift();
    }
    this.messageWindow.push(timestamp);
  }

  private armWatchdogForActiveSocket(): void {
    const socket = this.socket;
    if (!socket) return;
    this.armWatchdog(socket, this.socketGeneration);
  }

  private armWatchdog(socket: WebSocket, generation: number): void {
    this.clearWatchdogTimer();
    this.watchdogTimer = this.scheduleTimeout(() => {
      this.watchdogTimer = null;
      if (!this.isActiveSocket(socket, generation)) return;
      this.actor.send({ type: 'WATCHDOG' });
    }, this.watchdogMs);
  }

  private scheduleReconnectTimer(delayMs: number): void {
    this.reconnectTimer = this.scheduleTimeout(() => {
      this.reconnectTimer = null;
      this.actor.send({ type: 'RECONNECT' });
    }, delayMs);
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) {
      this.cancelTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private clearWatchdogTimer(): void {
    if (this.watchdogTimer !== null) {
      this.cancelTimeout(this.watchdogTimer);
      this.watchdogTimer = null;
    }
  }

  private detachSocket(): void {
    if (!this.socket) return;
    this.socket = null;
    this.socketGeneration += 1;
  }

  private closeSocket(code?: number, reason?: string): void {
    const socket = this.socket;
    this.socket = null;
    if (!socket) return;
    this.socketGeneration += 1;
    try {
      socket.close(code, reason);
    } catch {
      // already closed sockets can throw in some runtimes
    }
  }
}

export const wsManager = new BinanceWebSocketManager({
  publishHealth(patch) {
    useMarketHealthStore.getState().updateGlobal(patch);
  },
});

wsManager.setupVisibilityHandler();
