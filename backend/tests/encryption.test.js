// Encryption of sensitive data at rest (#1625).
//
//   ✓ QuickBooks OAuth tokens are stored as AES-256-GCM envelopes, not plaintext
//   ✓ Tokens are decrypted transparently when the service reads them
//   ✓ Tokens stored in plaintext before this change are encrypted in place
//   ✓ Ciphertext is bound to its column (can't be swapped between fields)

import { jest, describe, test, expect } from "@jest/globals";

// Minimal in-memory stand-in for the quickbooks_connection table, so the test
// can read exactly what the persistence layer writes to the database.
const table = { row: null };
const norm = (sql) => sql.replace(/\s+/g, " ").trim().toLowerCase();

function prepare(sql) {
  const q = norm(sql);
  const stmt = { run: () => ({ changes: 0 }), get: () => undefined, all: () => [] };
  if (q.startsWith("select id from quickbooks_connection")) {
    stmt.get = () => (table.row ? { id: table.row.id } : undefined);
  } else if (q.startsWith("insert into quickbooks_connection")) {
    stmt.run = (realm_id, access_token, refresh_token, token_expires_at, status, connected_at) => {
      table.row = { id: 1, realm_id, access_token, refresh_token, token_expires_at, status, connected_at };
      return { changes: 1, lastInsertRowid: 1 };
    };
  } else if (q.startsWith("update quickbooks_connection set realm_id")) {
    stmt.run = (realm_id, access_token, refresh_token, token_expires_at, status) => {
      const r = table.row;
      r.realm_id = realm_id ?? r.realm_id;
      r.access_token = access_token ?? r.access_token;
      r.refresh_token = refresh_token ?? r.refresh_token;
      r.token_expires_at = token_expires_at ?? r.token_expires_at;
      r.status = status ?? r.status;
      return { changes: 1 };
    };
  } else if (q.startsWith("update quickbooks_connection set access_token = ?, token_expires_at")) {
    stmt.run = (access_token, token_expires_at) => {
      if (!table.row) return { changes: 0 };
      Object.assign(table.row, { access_token, token_expires_at });
      return { changes: 1 };
    };
  } else if (q.startsWith("update quickbooks_connection set access_token = ?, refresh_token = ? where id")) {
    stmt.run = (access_token, refresh_token) => {
      Object.assign(table.row, { access_token, refresh_token });
      return { changes: 1 };
    };
  } else if (q.startsWith("select id, access_token, refresh_token from quickbooks_connection")) {
    stmt.all = () => (table.row ? [{ ...table.row }] : []);
  } else if (q.startsWith("select id, realm_id, access_token")) {
    stmt.get = () => (table.row ? { ...table.row } : undefined);
  } else if (q.startsWith("select id, realm_id, token_expires_at")) {
    stmt.get = () => {
      if (!table.row) return undefined;
      const { id, realm_id, token_expires_at, status, connected_at } = table.row;
      return { id, realm_id, token_expires_at, status, connected_at };
    };
  }
  return stmt;
}

await jest.unstable_mockModule("../src/database/core.js", () => ({
  db: { exec: () => {}, prepare },
  countWrite: () => {},
}));

const {
  saveQuickBooksConnection,
  getQuickBooksTokens,
  getQuickBooksConnection,
  updateQuickBooksAccessToken,
  encryptLegacyQuickBooksTokens,
} = await import("../src/database/accounting-sync.js");
const { decryptField, isEncryptedField } = await import("../src/crypto/encryption.js");

const ACCESS = "qb-access-token-PLAINTEXT-123";
const REFRESH = "qb-refresh-token-PLAINTEXT-456";

describe("QuickBooks OAuth tokens at rest (#1625)", () => {
  test("encrypts tokens stored in plaintext before this change on first use", () => {
    table.row = { id: 1, realm_id: "realm-1", access_token: "legacy-access", refresh_token: "legacy-refresh", status: "connected" };

    const tokens = getQuickBooksTokens();

    expect(isEncryptedField(table.row.access_token)).toBe(true);
    expect(isEncryptedField(table.row.refresh_token)).toBe(true);
    expect(table.row.access_token).not.toContain("legacy-access");
    expect(tokens).toMatchObject({ access_token: "legacy-access", refresh_token: "legacy-refresh" });
    // Idempotent: nothing left to migrate.
    expect(encryptLegacyQuickBooksTokens()).toBe(0);
  });

  test("stores new tokens encrypted (AES-256-GCM envelope), never as plaintext", () => {
    table.row = null;
    saveQuickBooksConnection({ realmId: "realm-2", accessToken: ACCESS, refreshToken: REFRESH, expiresAt: "2027-01-01T00:00:00Z" });

    const stored = JSON.stringify(table.row);
    expect(stored).not.toContain(ACCESS);
    expect(stored).not.toContain(REFRESH);
    expect(table.row.access_token).toMatch(/^enc:v1:/);
    expect(table.row.refresh_token).toMatch(/^enc:v1:/);

    const envelope = JSON.parse(Buffer.from(table.row.access_token.slice("enc:v1:".length), "base64url").toString());
    expect(envelope).toEqual({ keyVersion: expect.any(Number), iv: expect.any(String), tag: expect.any(String), data: expect.any(String) });
  });

  test("decrypts transparently on read and keeps tokens out of the public view", () => {
    expect(getQuickBooksTokens()).toMatchObject({ realm_id: "realm-2", access_token: ACCESS, refresh_token: REFRESH });
    const publicView = getQuickBooksConnection();
    expect(publicView).not.toHaveProperty("access_token");
    expect(publicView).not.toHaveProperty("refresh_token");
  });

  test("re-encrypts on update with a fresh IV each time", () => {
    saveQuickBooksConnection({ accessToken: ACCESS });
    const first = table.row.access_token;
    updateQuickBooksAccessToken(ACCESS, "2027-02-01T00:00:00Z");
    const second = table.row.access_token;
    expect(second).not.toBe(first);
    expect(second).not.toContain(ACCESS);
    expect(getQuickBooksTokens().access_token).toBe(ACCESS);
    // Refresh token untouched by an access-token refresh.
    expect(getQuickBooksTokens().refresh_token).toBe(REFRESH);
  });

  test("binds ciphertext to its column", () => {
    expect(() =>
      decryptField(table.row.access_token, "integration:quickbooks", "quickbooks_connection.refresh_token"),
    ).toThrow(/authentication failed/);
  });
});
