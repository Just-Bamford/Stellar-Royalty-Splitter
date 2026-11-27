import { useState, useEffect } from "react";
import { api } from "../api";
import { signAndSubmitTransaction } from "../stellar";
import { useNetwork } from "../context/NetworkContext";


interface Props {
  contractId: string;
  walletAddress: string;
  onSuccess: () => void;
  onRateUpdate?: (rate: number) => void;
  initialRoyaltyRate?: number;
}

export default function SecondaryRoyaltyConfig({
  contractId,
  walletAddress,
  onSuccess,
  onRateUpdate,
  initialRoyaltyRate,
}: Props) {
  const { network, networkMismatch } = useNetwork();
  const [royaltyRate, setRoyaltyRate] = useState<string>(
    initialRoyaltyRate?.toString() ?? "500"
  );
  const [status, setStatus] = useState<{
    type: "ok" | "error" | "info";
    msg: string;
  } | null>(null);
  const [loading, setLoading] = useState(false);

  // Sync with initialRoyaltyRate when it changes from parent
  useEffect(() => {
    if (initialRoyaltyRate !== undefined) {
      setRoyaltyRate(initialRoyaltyRate.toString());
    }
  }, [initialRoyaltyRate]);

  async function submit() {
    if (networkMismatch) {
      return setStatus({
        type: "error",
        msg: "Your wallet is on the wrong network. Switch it before submitting.",
      });
    }
    if (!contractId) {
      return setStatus({ type: "error", msg: "Enter a contract ID first." });
    }

    const rate = parseInt(royaltyRate);
    if (isNaN(rate) || rate < 0 || rate > 10000) {
      return setStatus({
        type: "error",
        msg: "Royalty rate must be between 0 and 10000 basis points (0-100%).",
      });
    }

    setLoading(true);
    setStatus({ type: "info", msg: "Building transaction..." });

    try {
      const { xdr } = await api.setRoyaltyRate({
        contractId,
        walletAddress,
        royaltyRate: rate,
      });

      setStatus({ type: "info", msg: "Please sign the transaction..." });

      const result = await signAndSubmitTransaction(xdr, network);
      
      setStatus({ type: "info", msg: "Waiting for confirmation..." });
      await api.confirmTransaction(result, {
        status: "confirmed",
        blockTime: new Date().toISOString(),
      });

      setStatus({
        type: "ok",
        msg: `Royalty rate set to ${(rate / 100).toFixed(2)}%! TX: ${result}`,
      });


      onSuccess();
      // Update parent component with new rate
      if (onRateUpdate) {
        onRateUpdate(rate);
      }
    } catch (err) {
      setStatus({
        type: "error",
        msg: `Error: ${err instanceof Error ? err.message : "Unknown error"}`,
      });
    } finally {
      setLoading(false);
    }
  }

  // Empty or non-numeric input must not render "NaN%".
  const rateNum = parseInt(royaltyRate);
  const percentage = Number.isNaN(rateNum) ? "0.00" : (rateNum / 100).toFixed(2);

  return (
    <div className="card">
      <h3>Set Secondary Royalty Rate</h3>
      <p className="description">
        Configure the percentage of resale proceeds to distribute to
        collaborators.
      </p>

      <div className="form-group">
        <label>Royalty Rate (basis points)</label>
        <div className="input-with-label">
          <input
            type="number"
            value={royaltyRate}
            onChange={(e) => setRoyaltyRate(e.target.value)}
            min="0"
            max="10000"
            step="100"
            disabled={loading}
          />
          <span className="rate-display">{percentage}%</span>
        </div>
        <small>1 bp = 0.01%, max 10000 bp (100%)</small>
      </div>

      {networkMismatch && (
        <div className="message error">
          Your wallet is on the wrong network. Switch it to {network === "mainnet" ? "Mainnet" : "Testnet"} to set the royalty rate.
        </div>
      )}
      {status && <div className={`message ${status.type}`}>{status.msg}</div>}

      <button onClick={submit} disabled={loading || networkMismatch} className="btn-primary">
        {loading ? "Processing..." : "Set Royalty Rate"}
      </button>
    </div>
  );
}
