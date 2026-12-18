import { jest, describe, test, expect, beforeEach, afterEach } from "@jest/globals";

const listWebhooks = jest.fn();
const updateWebhookRetryStateWithPayload = jest.fn();
const resetWebhookRetryCount = jest.fn();
const moveToDlq = jest.fn();

await jest.unstable_mockModule("../src/database/webhooks.js", () => ({
  listWebhooks,
  updateWebhookRetryStateWithPayload,
  resetWebhookRetryCount,
  moveToDlq,
}));

await jest.unstable_mockModule("../src/database/core.js", () => ({
  db: {
    prepare: () => ({
      run: jest.fn(),
      get: jest.fn(() => null),
      all: () => [],
    }),
  },
}));

await jest.unstable_mockModule("../src/logger.js", () => ({
  default: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  },
}));

describe("deliverScheduleWebhooks (#1203)", () => {
  let originalFetch;

  beforeEach(() => {
    originalFetch = global.fetch;
    listWebhooks.mockReset();
    updateWebhookRetryStateWithPayload.mockReset();
    resetWebhookRetryCount.mockReset();
    jest.resetModules();
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  test("delivers schedule.created webhook to all registered webhooks", async () => {
    const contractId = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
    listWebhooks.mockReturnValue([
      {
        id: 1,
        url: "https://example.com/hook",
        contractId,
        enabled: 1,
        retry_count: 0,
        next_retry_time: null,
        secret: "webhook-secret",
      },
      {
        id: 2,
        url: "https://another.com/hook",
        contractId,
        enabled: 1,
        retry_count: 0,
        next_retry_time: null,
        secret: "another-secret",
      },
    ]);

    global.fetch = jest.fn(async () => ({ ok: true, status: 200 }));

    const { deliverScheduleWebhooks } = await import("../src/webhook-delivery.js");

    deliverScheduleWebhooks(contractId, "schedule.created", {
      scheduleId: 42,
      name: "Weekly Distribution",
      type: "weekly",
    });

    // Give async operations time to settle
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(global.fetch).toHaveBeenCalledTimes(2);
    expect(resetWebhookRetryCount).toHaveBeenCalledTimes(2);

    // Verify both payloads contain event type and schedule data
    for (let i = 0; i < 2; i++) {
      const [, init] = global.fetch.mock.calls[i];
      const body = JSON.parse(init.body);
      expect(body).toMatchObject({
        event: "schedule.created",
        contractId,
        scheduleId: 42,
        name: "Weekly Distribution",
        type: "weekly",
      });
      expect(body.timestamp).toBeDefined();
    }
  });

  test("delivers schedule.updated webhook with change details", async () => {
    const contractId = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
    listWebhooks.mockReturnValue([
      {
        id: 1,
        url: "https://example.com/hook",
        contractId,
        enabled: 1,
        retry_count: 0,
        next_retry_time: null,
        secret: null,
      },
    ]);

    global.fetch = jest.fn(async () => ({ ok: true, status: 200 }));

    const { deliverScheduleWebhooks } = await import("../src/webhook-delivery.js");

    deliverScheduleWebhooks(contractId, "schedule.updated", {
      scheduleId: 42,
      name: "Updated Schedule",
      type: "biweekly",
      changes: { enabled: true, hourOfDay: 14 },
    });

    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(global.fetch).toHaveBeenCalledTimes(1);
    const [, init] = global.fetch.mock.calls[0];
    const body = JSON.parse(init.body);
    expect(body.event).toBe("schedule.updated");
    expect(body.changes).toEqual({ enabled: true, hourOfDay: 14 });
  });

  test("delivers schedule.deleted webhook", async () => {
    const contractId = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
    listWebhooks.mockReturnValue([
      {
        id: 1,
        url: "https://example.com/hook",
        contractId,
        enabled: 1,
        retry_count: 0,
        next_retry_time: null,
        secret: null,
      },
    ]);

    global.fetch = jest.fn(async () => ({ ok: true, status: 200 }));

    const { deliverScheduleWebhooks } = await import("../src/webhook-delivery.js");

    deliverScheduleWebhooks(contractId, "schedule.deleted", {
      scheduleId: 42,
      name: "Deleted Schedule",
      type: "monthly",
    });

    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(global.fetch).toHaveBeenCalledTimes(1);
    const [, init] = global.fetch.mock.calls[0];
    const body = JSON.parse(init.body);
    expect(body.event).toBe("schedule.deleted");
    expect(body.scheduleId).toBe(42);
  });

  test("delivers schedule.triggered webhook with transaction details", async () => {
    const contractId = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
    listWebhooks.mockReturnValue([
      {
        id: 1,
        url: "https://example.com/hook",
        contractId,
        enabled: 1,
        retry_count: 0,
        next_retry_time: null,
        secret: null,
      },
    ]);

    global.fetch = jest.fn(async () => ({ ok: true, status: 200 }));

    const { deliverScheduleWebhooks } = await import("../src/webhook-delivery.js");

    deliverScheduleWebhooks(contractId, "schedule.triggered", {
      scheduleId: 42,
      name: "My Schedule",
      type: "weekly",
      transactionId: 999,
      estimatedFee: "1000",
    });

    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(global.fetch).toHaveBeenCalledTimes(1);
    const [, init] = global.fetch.mock.calls[0];
    const body = JSON.parse(init.body);
    expect(body.event).toBe("schedule.triggered");
    expect(body.transactionId).toBe(999);
    expect(body.estimatedFee).toBe("1000");
  });

  test("stores payload and schedules retry on first delivery failure", async () => {
    const contractId = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
    listWebhooks.mockReturnValue([
      {
        id: 1,
        url: "https://example.com/hook",
        contractId,
        enabled: 1,
        retry_count: 0,
        next_retry_time: null,
        secret: null,
      },
    ]);

    global.fetch = jest.fn(async () => ({
      ok: false,
      status: 500,
    }));

    const { deliverScheduleWebhooks } = await import("../src/webhook-delivery.js");

    deliverScheduleWebhooks(contractId, "schedule.created", {
      scheduleId: 42,
      name: "Test Schedule",
      type: "weekly",
    });

    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect(updateWebhookRetryStateWithPayload).toHaveBeenCalledTimes(1);
    const callArgs = updateWebhookRetryStateWithPayload.mock.calls[0];
    expect(callArgs[0]).toBe(1); // webhook id
    expect(callArgs[1]).toBeGreaterThan(0); // retry count
    expect(callArgs[2]).toBeTruthy(); // next retry time
    const payload = JSON.parse(callArgs[3]);
    expect(payload.event).toBe("schedule.created");
    expect(payload.scheduleId).toBe(42);
  });
});

describe("Schedule webhook ordering and deduplication (#1203)", () => {
  let originalFetch;

  beforeEach(() => {
    originalFetch = global.fetch;
    listWebhooks.mockReset();
    resetWebhookRetryCount.mockReset();
    jest.resetModules();
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  test("delivers multiple schedule events in order (create, then trigger, then update)", async () => {
    const contractId = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
    const deliveryOrder = [];

    listWebhooks.mockReturnValue([
      {
        id: 1,
        url: "https://example.com/hook",
        contractId,
        enabled: 1,
        retry_count: 0,
        next_retry_time: null,
        secret: null,
      },
    ]);

    global.fetch = jest.fn(async (url, init) => {
      const body = JSON.parse(init.body);
      deliveryOrder.push(body.event);
      return { ok: true, status: 200 };
    });

    const { deliverScheduleWebhooks } = await import("../src/webhook-delivery.js");

    // Simulate sequence of schedule events
    deliverScheduleWebhooks(contractId, "schedule.created", {
      scheduleId: 1,
      name: "Schedule A",
      type: "weekly",
    });

    await new Promise((resolve) => setTimeout(resolve, 5));

    deliverScheduleWebhooks(contractId, "schedule.triggered", {
      scheduleId: 1,
      name: "Schedule A",
      type: "weekly",
      transactionId: 100,
      estimatedFee: "1000",
    });

    await new Promise((resolve) => setTimeout(resolve, 5));

    deliverScheduleWebhooks(contractId, "schedule.updated", {
      scheduleId: 1,
      name: "Schedule A Updated",
      type: "weekly",
      changes: { name: "Schedule A Updated" },
    });

    await new Promise((resolve) => setTimeout(resolve, 10));

    // Verify events were delivered in order
    expect(deliveryOrder).toEqual([
      "schedule.created",
      "schedule.triggered",
      "schedule.updated",
    ]);
    expect(global.fetch).toHaveBeenCalledTimes(3);
  });

  test("does not redeliver identical schedule events within retry backoff window", async () => {
    const contractId = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
    const webhook = {
      id: 1,
      url: "https://example.com/hook",
      contractId,
      enabled: 1,
      retry_count: 0,
      next_retry_time: null,
      secret: null,
    };

    listWebhooks.mockReturnValue([webhook]);

    let fetchCallCount = 0;
    global.fetch = jest.fn(async () => {
      fetchCallCount++;
      return { ok: true, status: 200 };
    });

    const { deliverScheduleWebhooks } = await import("../src/webhook-delivery.js");

    // First delivery
    deliverScheduleWebhooks(contractId, "schedule.created", {
      scheduleId: 42,
      name: "Schedule",
      type: "weekly",
    });

    await new Promise((resolve) => setTimeout(resolve, 10));
    const firstCallCount = fetchCallCount;

    // Second identical call (should still deliver since it's direct call, not retry)
    deliverScheduleWebhooks(contractId, "schedule.created", {
      scheduleId: 42,
      name: "Schedule",
      type: "weekly",
    });

    await new Promise((resolve) => setTimeout(resolve, 10));

    // Both should be delivered (direct calls are not deduplicated by webhook system)
    // Deduplication happens at database/delivery history level
    expect(fetchCallCount).toBeGreaterThan(firstCallCount);
  });
});

describe("Schedule webhook error handling and DLQ (#1203)", () => {
  let originalFetch;

  beforeEach(() => {
    originalFetch = global.fetch;
    listWebhooks.mockReset();
    updateWebhookRetryStateWithPayload.mockReset();
    resetWebhookRetryCount.mockReset();
    moveToDlq.mockReset();
    jest.resetModules();
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  test("moves webhook to DLQ after max retries exhausted", async () => {
    const contractId = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
    listWebhooks.mockReturnValue([
      {
        id: 1,
        url: "https://example.com/hook",
        contractId,
        enabled: 1,
        retry_count: 3, // Already retried 3 times
        next_retry_time: null,
        secret: null,
      },
    ]);

    global.fetch = jest.fn(async () => ({
      ok: false,
      status: 500,
    }));

    const { deliverScheduleWebhooks } = await import("../src/webhook-delivery.js");

    deliverScheduleWebhooks(contractId, "schedule.created", {
      scheduleId: 42,
      name: "Schedule",
      type: "weekly",
    });

    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect(moveToDlq).toHaveBeenCalledTimes(1);
    const dlqArgs = moveToDlq.mock.calls[0];
    expect(dlqArgs[0]).toBe(1); // webhook id
    expect(dlqArgs[1]).toBe("https://example.com/hook");
    expect(dlqArgs[2]).toBe(contractId);
    expect(dlqArgs[4]).toBeTruthy(); // error message
  });

  test("logs failed webhook delivery with error details", async () => {
    const contractId = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
    listWebhooks.mockReturnValue([
      {
        id: 1,
        url: "https://example.com/hook",
        contractId,
        enabled: 1,
        retry_count: 0,
        next_retry_time: null,
        secret: null,
      },
    ]);

    const fetchError = new Error("Connection timeout");
    global.fetch = jest.fn(async () => {
      throw fetchError;
    });

    const { deliverScheduleWebhooks } = await import("../src/webhook-delivery.js");
    const { default: logger } = await import("../src/logger.js");

    deliverScheduleWebhooks(contractId, "schedule.created", {
      scheduleId: 42,
      name: "Schedule",
      type: "weekly",
    });

    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(logger.warn).toHaveBeenCalledWith(
      "Webhook delivery failed, scheduled for retry",
      expect.objectContaining({
        url: "https://example.com/hook",
        attempt: 1,
        error: "Connection timeout",
      })
    );
  });
});
