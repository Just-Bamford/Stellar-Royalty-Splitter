import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "./api";

function mockFetchOnce(body: unknown, status = 200) {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue({
      ok: status >= 200 && status < 300,
      status,
      headers: { get: () => null },
      text: async () => JSON.stringify(body),
    })
  );
}

const validHealthResponse = {
  ok: true,
  dbVersion: 1,
  dbOk: true,
  network: "testnet",
  horizon: { connected: true, url: "https://horizon.example.org", latencyMs: 42 },
  contract: {
    configured: true,
    contractId: "C123",
    deployed: true,
    initialized: true,
    status: "active",
  },
  components: {
    database: { status: "ok", color: "green" as const },
    horizon: { status: "ok", color: "green" as const },
    contract: { status: "ok", color: "green" as const },
  },
  timestamp: "2026-01-01T00:00:00.000Z",
};

describe("API response schema validation (#1590)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("returns a valid health response unchanged", async () => {
    mockFetchOnce(validHealthResponse);
    const result = await api.getHealth();
    expect(result).toEqual(validHealthResponse);
  });

  it("rejects a health response missing a required field", async () => {
    const { timestamp, ...withoutTimestamp } = validHealthResponse;
    void timestamp;
    mockFetchOnce(withoutTimestamp);
    await expect(api.getHealth()).rejects.toThrow(/unexpected response shape/i);
  });

  it("rejects a health response with a type mismatch and logs the validation failure", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    mockFetchOnce({ ...validHealthResponse, dbOk: "yes" });

    await expect(api.getHealth()).rejects.toThrow(/unexpected response shape/i);
    expect(consoleError).toHaveBeenCalledWith(
      expect.stringContaining("/health"),
      expect.anything()
    );
  });

  it("rejects an unexpectedly nested/malformed structure", async () => {
    mockFetchOnce({ ...validHealthResponse, horizon: "not-an-object" });
    await expect(api.getHealth()).rejects.toThrow(/unexpected response shape/i);
  });

  it("returns a valid collaborators list unchanged", async () => {
    const collaborators = [{ address: "GABC", basisPoints: 5000 }];
    mockFetchOnce(collaborators);
    const result = await api.getCollaborators("C123");
    expect(result).toEqual(collaborators);
  });

  it("rejects a collaborators response with the wrong element type", async () => {
    mockFetchOnce([{ address: "GABC", basisPoints: "5000" }]);
    await expect(api.getCollaborators("C123")).rejects.toThrow(/unexpected response shape/i);
  });

  it("passes through responses with no schema configured, unchanged", async () => {
    mockFetchOnce({ anything: "goes", here: 1 });
    const result = await api.getContractVersion("C123");
    expect(result).toEqual({ anything: "goes", here: 1 });
  });
});
