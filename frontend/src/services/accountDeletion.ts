// Client for the account deletion API (#1634). The server checks every
// password; this module only forwards what the user typed.

const ACCOUNT_BASE = "/api/v1/accounts/me";

export interface DeletionRequest {
  requestId: number;
  status: "pending";
  requestedAt: string;
  expiresAt: string;
  confirmWith: string;
}

export interface DeletionResult {
  status: "deleted";
  requestId: number;
  deletedAt: string;
  auditTimestamp: string;
}

export interface AccountExport {
  exportedAt: string;
  account: { id: number; walletAddress: string | null; role: string } | null;
  paymentPreference: { walletAddress: string; paymentMethod: string; updatedAt: string } | null;
  emailDigestSubscription: { walletAddress: string; email: string; createdAt: string } | null;
}

export class AccountApiError extends Error {
  readonly status: number;
  readonly code: string | null;

  constructor(status: number, code: string | null, message: string) {
    super(message);
    this.name = "AccountApiError";
    this.status = status;
    this.code = code;
  }
}

async function accountRequest<T>(
  apiKey: string,
  method: "GET" | "PUT" | "POST" | "DELETE",
  path: string,
  body?: unknown,
): Promise<T> {
  if (!apiKey.trim()) {
    throw new AccountApiError(401, "api_key_required", "Enter your API key to continue");
  }
  const res = await fetch(`${ACCOUNT_BASE}${path}`, {
    method,
    headers: {
      "x-api-key": apiKey.trim(),
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }
  if (!res.ok) {
    // Backend errors are flat: { status, code, message, error }.
    const body = data as { code?: string; message?: string } | null;
    throw new AccountApiError(
      res.status,
      body?.code ?? null,
      body?.message ?? `Request failed with status ${res.status}`,
    );
  }
  return data as T;
}

export function setAccountPassword(
  apiKey: string,
  input: { newPassword: string; currentPassword?: string },
) {
  return accountRequest<{ status: "password_set" }>(apiKey, "PUT", "/password", input);
}

export function exportAccountData(apiKey: string) {
  return accountRequest<AccountExport>(apiKey, "GET", "/export");
}

export function requestAccountDeletion(apiKey: string, input: { password: string; reason?: string }) {
  return accountRequest<DeletionRequest>(apiKey, "DELETE", "", input);
}

export function confirmAccountDeletion(apiKey: string, password: string) {
  return accountRequest<DeletionResult>(apiKey, "POST", "/deletion/confirm", { password });
}

/** Save an export as a JSON file the user can keep before deleting. */
export function downloadAccountExport(data: AccountExport, doc: Document = document) {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = doc.createElement("a");
  link.href = url;
  link.download = `account-export-${data.exportedAt.slice(0, 10)}.json`;
  doc.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

/**
 * Remove everything this app stored in the browser after an account is
 * deleted. Clears localStorage and sessionStorage for the origin.
 */
export function clearLocalAccountData(win: Window = window) {
  try {
    win.localStorage.clear();
  } catch {
    // Storage can be unavailable (private mode, blocked cookies); nothing to clear then.
  }
  try {
    win.sessionStorage.clear();
  } catch {
    // Same as above.
  }
}
