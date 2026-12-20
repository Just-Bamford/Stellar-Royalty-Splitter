/**
 * Throttled message batcher for high-volume real-time streams (#1602).
 *
 * Incoming messages are queued and handed to `onFlush` as one batch at most
 * once per `flushIntervalMs` (default 100 ms → ≤ 10 UI updates per second).
 * The queue is bounded: when it is full the oldest message is dropped, so a
 * stalled consumer can never grow memory without limit.
 */
export interface MessageBatcherOptions<T> {
  onFlush: (batch: T[]) => void;
  flushIntervalMs?: number;
  maxQueueSize?: number;
}

export interface MessageBatcher<T> {
  push(message: T): void;
  flush(): void;
  dispose(): void;
  readonly size: number;
  readonly dropped: number;
  readonly flushes: number;
}

export const DEFAULT_FLUSH_INTERVAL_MS = 100;
export const DEFAULT_MAX_QUEUE_SIZE = 500;

export function createMessageBatcher<T>({
  onFlush,
  flushIntervalMs = DEFAULT_FLUSH_INTERVAL_MS,
  maxQueueSize = DEFAULT_MAX_QUEUE_SIZE,
}: MessageBatcherOptions<T>): MessageBatcher<T> {
  let queue: T[] = [];
  let timer: ReturnType<typeof setTimeout> | null = null;
  let lastFlushAt = -Infinity;
  let dropped = 0;
  let flushes = 0;
  let disposed = false;

  function flush() {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    if (queue.length === 0) return;
    const batch = queue;
    queue = [];
    lastFlushAt = Date.now();
    flushes++;
    onFlush(batch);
  }

  function schedule() {
    if (timer !== null) return;
    const wait = Math.max(0, lastFlushAt + flushIntervalMs - Date.now());
    timer = setTimeout(flush, wait);
  }

  return {
    push(message: T) {
      if (disposed) return;
      if (queue.length >= maxQueueSize) {
        queue.shift();
        dropped++;
      }
      queue.push(message);
      schedule();
    },
    flush,
    dispose() {
      disposed = true;
      if (timer !== null) clearTimeout(timer);
      timer = null;
      queue = [];
    },
    get size() {
      return queue.length;
    },
    get dropped() {
      return dropped;
    },
    get flushes() {
      return flushes;
    },
  };
}
