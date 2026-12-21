import { useState } from "react";
import {
  AccountApiError,
  DeletionRequest,
  clearLocalAccountData,
  confirmAccountDeletion,
  downloadAccountExport,
  exportAccountData,
  requestAccountDeletion,
  setAccountPassword,
} from "../services/accountDeletion";

export const MIN_NEW_PASSWORD_LENGTH = 12;

type Stage = "idle" | "pending" | "deleted";

interface AccountDeletionProps {
  onDeleted?: () => void;
}

function errorText(err: unknown): string {
  if (err instanceof AccountApiError) {
    if (err.code === "deletion_window_expired") {
      return "The 24-hour confirmation window has closed. Request deletion again.";
    }
    return err.message;
  }
  return err instanceof Error ? err.message : "Something went wrong. Try again.";
}

/**
 * Account deletion flow (#1634): export first, request deletion with a
 * password, then confirm within the 24-hour window. Every password check
 * happens on the server.
 */
export function AccountDeletion({ onDeleted }: AccountDeletionProps) {
  const [apiKey, setApiKey] = useState("");
  const [password, setPassword] = useState("");
  const [reason, setReason] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [needsPasswordSetup, setNeedsPasswordSetup] = useState(false);
  const [request, setRequest] = useState<DeletionRequest | null>(null);
  const [stage, setStage] = useState<Stage>("idle");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await action();
    } catch (err) {
      if (err instanceof AccountApiError && err.code === "password_not_set") {
        setNeedsPasswordSetup(true);
      }
      if (err instanceof AccountApiError && err.code === "deletion_window_expired") {
        setRequest(null);
        setStage("idle");
      }
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  const handleExport = () =>
    run(async () => {
      const data = await exportAccountData(apiKey);
      downloadAccountExport(data);
      setNotice("Your data was downloaded. Keep a copy before you delete the account.");
    });

  const handleSetPassword = () =>
    run(async () => {
      if (newPassword.length < MIN_NEW_PASSWORD_LENGTH) {
        throw new Error(`Password must be at least ${MIN_NEW_PASSWORD_LENGTH} characters`);
      }
      await setAccountPassword(apiKey, { newPassword });
      setNeedsPasswordSetup(false);
      setPassword(newPassword);
      setNewPassword("");
      setNotice("Password saved. You can now request deletion.");
    });

  const handleRequest = () =>
    run(async () => {
      const result = await requestAccountDeletion(apiKey, {
        password,
        reason: reason.trim() || undefined,
      });
      setRequest(result);
      setStage("pending");
      setNotice("Deletion requested. Confirm within 24 hours or the request expires.");
    });

  const handleConfirm = () =>
    run(async () => {
      await confirmAccountDeletion(apiKey, password);
      clearLocalAccountData();
      setStage("deleted");
      setRequest(null);
      setPassword("");
      setApiKey("");
      onDeleted?.();
    });

  if (stage === "deleted") {
    return (
      <section className="account-deletion" aria-labelledby="account-deletion-title">
        <h2 id="account-deletion-title">Account deleted</h2>
        <p role="status">
          Your account data was deleted and everything this app stored in this browser was cleared.
        </p>
      </section>
    );
  }

  const expiresLabel = request ? new Date(request.expiresAt).toLocaleString() : null;

  return (
    <section className="account-deletion" aria-labelledby="account-deletion-title">
      <h2 id="account-deletion-title">Delete account</h2>
      <p>
        Deleting your account removes your API access, payment preference and digest subscription.
        It cannot be undone after you confirm.
      </p>

      <div className="form-group">
        <label htmlFor="account-api-key">API key</label>
        <input
          id="account-api-key"
          type="password"
          autoComplete="off"
          value={apiKey}
          onChange={(e) => setApiKey(e.target.value)}
        />
      </div>

      <div className="form-group">
        <button type="button" className="btn-secondary" onClick={handleExport} disabled={busy || !apiKey}>
          Download my data first
        </button>
      </div>

      {needsPasswordSetup && (
        <div className="form-group">
          <label htmlFor="account-new-password">Set an account password (at least {MIN_NEW_PASSWORD_LENGTH} characters)</label>
          <input
            id="account-new-password"
            type="password"
            autoComplete="new-password"
            value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)}
          />
          <button type="button" className="btn-secondary" onClick={handleSetPassword} disabled={busy || !apiKey}>
            Save password
          </button>
        </div>
      )}

      {stage === "idle" && (
        <>
          <div className="form-group">
            <label htmlFor="account-password">Password</label>
            <input
              id="account-password"
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </div>
          <div className="form-group">
            <label htmlFor="account-reason">Reason (optional)</label>
            <textarea
              id="account-reason"
              maxLength={500}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
          </div>
          <button
            type="button"
            className="btn-danger"
            onClick={handleRequest}
            disabled={busy || !apiKey || !password}
          >
            Request account deletion
          </button>
        </>
      )}

      {stage === "pending" && request && (
        <div className="form-group">
          <p>
            Confirm before <strong>{expiresLabel}</strong>. If you do nothing, the request expires.
          </p>
          <label htmlFor="account-password-confirm">Password to confirm</label>
          <input
            id="account-password-confirm"
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
          <button
            type="button"
            className="btn-danger"
            onClick={handleConfirm}
            disabled={busy || !password}
          >
            Confirm permanent deletion
          </button>
        </div>
      )}

      {notice && <p role="status">{notice}</p>}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
