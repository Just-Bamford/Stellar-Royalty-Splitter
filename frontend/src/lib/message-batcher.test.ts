import { describe, test, expect, vi, beforeEach, afterEach } from "vitest";
import { createMessageBatcher } from "./message-batcher";

describe("createMessageBatcher (#1602)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  test("delivers queued messages as one batch", () => {
    const onFlush = vi.fn();
    const b = createMessageBatcher<number>({ onFlush });
    b.push(1);
    b.push(2);
    b.push(3);
    expect(onFlush).not.toHaveBeenCalled();

    vi.advanceTimersByTime(0);
    expect(onFlush).toHaveBeenCalledTimes(1);
    expect(onFlush).toHaveBeenCalledWith([1, 2, 3]);
  });

  test("flushes at most once per interval under a sustained stream", () => {
    const onFlush = vi.fn();
    const b = createMessageBatcher<number>({ onFlush, flushIntervalMs: 100 });

    // 1000 messages/second for 10 seconds.
    for (let ms = 0; ms < 10_000; ms++) {
      b.push(ms);
      vi.advanceTimersByTime(1);
    }
    vi.advanceTimersByTime(100);

    const delivered = onFlush.mock.calls.reduce((n, [batch]) => n + batch.length, 0);
    expect(delivered).toBe(10_000);
    // ≤ 10 updates per second (+1 for the leading flush).
    expect(onFlush.mock.calls.length).toBeLessThanOrEqual(101);
    expect(onFlush.mock.calls.length).toBeGreaterThanOrEqual(95);
  });

  test("keeps the queue bounded and drops the oldest messages", () => {
    const onFlush = vi.fn();
    const b = createMessageBatcher<number>({ onFlush, maxQueueSize: 100 });
    for (let i = 0; i < 1000; i++) b.push(i);

    expect(b.size).toBe(100);
    expect(b.dropped).toBe(900);

    vi.advanceTimersByTime(0);
    const [batch] = onFlush.mock.calls[0];
    expect(batch[0]).toBe(900);
    expect(batch.at(-1)).toBe(999);
    expect(b.size).toBe(0);
  });

  test("flush() delivers immediately and resets the throttle window", () => {
    const onFlush = vi.fn();
    const b = createMessageBatcher<string>({ onFlush, flushIntervalMs: 100 });
    b.push("a");
    b.flush();
    expect(onFlush).toHaveBeenCalledWith(["a"]);

    b.push("b");
    vi.advanceTimersByTime(99);
    expect(onFlush).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    expect(onFlush).toHaveBeenLastCalledWith(["b"]);
  });

  test("dispose() cancels pending work and ignores later messages", () => {
    const onFlush = vi.fn();
    const b = createMessageBatcher<number>({ onFlush });
    b.push(1);
    b.dispose();
    b.push(2);
    vi.runAllTimers();

    expect(onFlush).not.toHaveBeenCalled();
    expect(b.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });
});
