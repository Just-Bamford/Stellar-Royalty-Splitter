import { useMemo, useState } from "react";
import type { Dispute, DisputeStatus } from "../hooks/queries/useDisputes";
import { DisputeTimeline } from "./DisputeTimeline";
import { useDisputeStatusTransition } from "../hooks/useDisputeStatusTransition";

interface DisputeDetailProps {
  dispute: Dispute;
  onClose: () => void;
  onStatusChange: (disputeId: string, nextStatus: DisputeStatus, adminResponse?: string) => Promise<void>;
}

export function DisputeDetail({
  dispute,
  onClose,
  onStatusChange,
}: DisputeDetailProps) {
  const [response, setResponse] = useState(dispute.adminResponse ?? "");
  const [pendingAction, setPendingAction] = useState<DisputeStatus | null>(null);
  const { isLoading, error, transition } = useDisputeStatusTransition(onStatusChange);

  const handleStatusChange = async (nextStatus: DisputeStatus) => {
    setPendingAction(nextStatus);
    const succeeded = await transition(dispute.id, nextStatus, response || dispute.adminResponse);
    if (succeeded) {
      onClose();
    } else {
      setPendingAction(null);
    }
  };

  const statusLabel = useMemo(() => {
    return dispute.status === "clawed-back"
      ? "Clawed back"
      : dispute.status === "resolved"
        ? "Resolved"
        : "Open";
  }, [dispute.status]);

  return (
    <div className="dispute-modal-backdrop" onClick={onClose}>
      <div className="dispute-modal" onClick={(event) => event.stopPropagation()}>
        <div className="dispute-modal-header">
          <div>
            <div className="modal-kicker">Dispute case</div>
            <h3>{dispute.title}</h3>
          </div>
          <button type="button" className="modal-close" onClick={onClose} aria-label="Close dispute detail">
            ×
          </button>
        </div>

        <div className="dispute-modal-grid">
          <div>
            <div className="dispute-meta-row">
              <span className={`status-badge status-${dispute.status}`}>{statusLabel}</span>
              <span className="dispute-id">{dispute.id}</span>
            </div>
            <p className="dispute-modal-description">{dispute.description}</p>

            <div className="info-grid">
              <div>
                <span className="info-label">Collaborator</span>
                <strong>{dispute.collaborator}</strong>
              </div>
              <div>
                <span className="info-label">Amount</span>
                <strong>${dispute.amount.toLocaleString()}</strong>
              </div>
              <div>
                <span className="info-label">Category</span>
                <strong>{dispute.category}</strong>
              </div>
              <div>
                <span className="info-label">Created</span>
                <strong>{new Date(dispute.createdAt).toLocaleString()}</strong>
              </div>
            </div>

            <label className="field-label" htmlFor="admin-response">
              Admin response
            </label>
            <textarea
              id="admin-response"
              className="dispute-response"
              value={response}
              onChange={(event) => setResponse(event.target.value)}
              rows={4}
              placeholder="Add the admin response or resolution note"
            />

            <div className="urgent-actions">
              <button
                type="button"
                className="action-btn primary"
                onClick={() => handleStatusChange("resolved")}
                disabled={isLoading}
              >
                {isLoading && pendingAction === "resolved" ? "Resolving\u2026" : "Resolve"}
              </button>
              <button
                type="button"
                className="action-btn warn"
                onClick={() => handleStatusChange("clawed-back")}
                disabled={isLoading}
              >
                {isLoading && pendingAction === "clawed-back" ? "Clawing back\u2026" : "Clawback"}
              </button>
              <button
                type="button"
                className="action-btn secondary"
                onClick={() => handleStatusChange("open")}
                disabled={isLoading}
              >
                {isLoading && pendingAction === "open" ? "Reopening\u2026" : "Reopen"}
              </button>
            </div>

            {error && (
              <p role="alert" className="dispute-transition-error">
                {error}
              </p>
            )}
          </div>

          <div className="dispute-modal-sidebar">
            <h4>Lifecycle</h4>
            <DisputeTimeline dispute={dispute} />
            <div className="note-stack">
              <h4>History</h4>
              {dispute.notes.map((note) => (
                <div key={note.id} className="note-card">
                  <div className="note-card-header">
                    <strong>{note.author}</strong>
                    <span>{new Date(note.timestamp).toLocaleString()}</span>
                  </div>
                  <p>{note.message}</p>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

export default DisputeDetail;
