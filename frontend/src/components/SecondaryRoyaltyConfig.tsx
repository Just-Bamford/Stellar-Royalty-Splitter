import { useState, useEffect } from "react";
import { api } from "../api";
import { signAndSubmitTransaction } from "../stellar";
import { useNetwork } from "../context/NetworkContext";
import RoyaltyRateEditor from "./RoyaltyRateEditor";
import { getPercentageValidationError } from "../lib/formValidation";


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
    initialRoyaltyRate === undefined
      ? "5"
      : (initialRoyaltyRate / 100).toString()
  );
  const [status, setStatus] = useState<{
    type: "ok" | "error" | "info";
    msg: string;
  } | null>(null);
  const [loading, setLoading] = useState(false);
  const [rateValid, setRateValid] = useState(true);
  const percentageError = getPercentageValidationError(royaltyRate);
  const isRateValid = percentageError === null;

  // Sync with initialRoyaltyRate when it changes from parent
  useEffect(() => {
    if (initialRoyaltyRate !== undefined) {
      setRoyaltyRate((initialRoyaltyRate / 100).toString());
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

    const percentage = Number(royaltyRate);
    if (
      royaltyRate.trim() === "" ||
      !Number.isFinite(percentage) ||
      percentage < 0 ||
      percentage > 100
    ) {
      return setStatus({
        type: "error",
        msg: "Rate must be between 0 and 100%",
      });
    }
    const rate = Math.round(percentage * 100);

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

  return (
    <div className="card">
      <h3>Set Secondary Royalty Rate</h3>
      <p className="description">
        Configure the percentage of resale proceeds to distribute to
        collaborators.
      </p>

      <RoyaltyRateEditor
        value={royaltyRate}
        onChange={setRoyaltyRate}
        onValidityChange={setRateValid}
        disabled={loading}
        label="Royalty Rate (%)"
      />

      {networkMismatch && (
        <div className="message error">
          Your wallet is on the wrong network. Switch it to {network === "mainnet" ? "Mainnet" : "Testnet"} to set the royalty rate.
        </div>
      )}
      {status && <div className={`message ${status.type}`}>{status.msg}</div>}

      <button onClick={submit} disabled={loading || networkMismatch || !isRateValid || !rateValid} className="btn-primary">
        {loading ? "Processing..." : "Set Royalty Rate"}
      </button>
    </div>
  );
}
