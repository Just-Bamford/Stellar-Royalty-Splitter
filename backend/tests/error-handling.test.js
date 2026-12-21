import { jest, describe, test, expect, beforeEach } from "@jest/globals";
import { EventEmitter } from "node:events";
import express from "express";
import request from "supertest";
import { createProcessErrorHandlers } from "../src/process-error-handlers.js";
import { createGracefulShutdownHandler, resetShutdownStateForTests } from "../src/shutdown.js";
import { asyncHandler } from "../src/async-handler.js";
import { errorHandler, notFoundHandler } from "../src/error-response.js";

function makeLogger() {
  return { info: jest.fn(), warn: jest.fn(), error: jest.fn() };
}

describe("process error handlers (#1642)", () => {
  beforeEach(() => resetShutdownStateForTests());

  test("unhandled rejection is logged with stack and triggers non-zero shutdown without exiting the test process", () => {
    const fakeProcess = new EventEmitter();
    const logger = makeLogger();
    const shutdown = jest.fn();
    const exitSpy = jest.spyOn(process, "exit").mockImplementation(() => {});

    createProcessErrorHandlers({ processRef: fakeProcess, logger, shutdown }).register();
    const error = new Error("boom from promise");
    fakeProcess.emit("unhandledRejection", error, Promise.resolve());

    expect(logger.error).toHaveBeenCalledTimes(1);
    const [message, meta] = logger.error.mock.calls[0];
    expect(message).toMatch(/unhandledRejection/);
    expect(meta.kind).toBe("unhandledRejection");
    expect(meta.error.message).toBe("boom from promise");
    expect(meta.error.stack).toEqual(error.stack);
    expect(shutdown).toHaveBeenCalledWith("unhandledRejection", { exitCode: 1 });
    expect(exitSpy).not.toHaveBeenCalled();
    exitSpy.mockRestore();
  });

  test("uncaught exception is logged and triggers shutdown", () => {
    const fakeProcess = new EventEmitter();
    const logger = makeLogger();
    const shutdown = jest.fn();
    createProcessErrorHandlers({ processRef: fakeProcess, logger, shutdown }).register();

    fakeProcess.emit("uncaughtException", new TypeError("bad state"), "uncaughtException");

    expect(logger.error.mock.calls[0][1].kind).toBe("uncaughtException");
    expect(logger.error.mock.calls[0][1].error.name).toBe("TypeError");
    expect(shutdown).toHaveBeenCalledWith("uncaughtException", { exitCode: 1 });
  });

  test("fatal shutdown closes the server and exits with code 1 through the injected exit", () => {
    const fakeProcess = new EventEmitter();
    const logger = makeLogger();
    const exit = jest.fn();
    const closeDatabase = jest.fn();
    const server = { close: jest.fn((cb) => cb()) };
    const handleShutdown = createGracefulShutdownHandler({
      server,
      closeDatabase,
      logger,
      exit,
      timeoutMs: 0,
    });
    createProcessErrorHandlers({ processRef: fakeProcess, logger, shutdown: handleShutdown }).register();

    fakeProcess.emit("unhandledRejection", new Error("lost"), Promise.resolve());

    expect(server.close).toHaveBeenCalledTimes(1);
    expect(closeDatabase).toHaveBeenCalledTimes(1);
    expect(exit).toHaveBeenCalledWith(1);
  });

  test("unregister removes both listeners", () => {
    const fakeProcess = new EventEmitter();
    const handlers = createProcessErrorHandlers({
      processRef: fakeProcess,
      logger: makeLogger(),
      shutdown: jest.fn(),
    });
    handlers.register();
    handlers.unregister();
    expect(fakeProcess.listenerCount("unhandledRejection")).toBe(0);
    expect(fakeProcess.listenerCount("uncaughtException")).toBe(0);
  });
});

describe("async route errors (#1642)", () => {
  test("rejected async handler reaches the global error middleware", async () => {
    const app = express();
    app.get(
      "/boom",
      asyncHandler(async () => {
        await Promise.resolve();
        const err = new Error("db went away");
        err.status = 503;
        err.code = "db_unavailable";
        throw err;
      })
    );
    app.use(notFoundHandler);
    app.use(errorHandler);

    const res = await request(app).get("/boom");
    expect(res.status).toBe(503);
    expect(res.body.code).toBe("db_unavailable");
    expect(res.body.message).toBe("db went away");
  });

  test("plain async throw without status becomes a 500 JSON response", async () => {
    const app = express();
    app.get(
      "/plain",
      asyncHandler(async () => {
        throw new Error("unexpected");
      })
    );
    app.use(errorHandler);

    const res = await request(app).get("/plain");
    expect(res.status).toBe(500);
    expect(res.body.code).toBe("internal_server_error");
  });
});
