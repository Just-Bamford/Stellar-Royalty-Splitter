export const STROOPS_PER_XLM = 10_000_000n;
export const DEFAULT_MINIMUM_PAYMENT_THRESHOLD_XLM = 0.1;
export const DEFAULT_MINIMUM_PAYMENT_THRESHOLD_STROOPS =
  DEFAULT_MINIMUM_PAYMENT_THRESHOLD_XLM * Number(STROOPS_PER_XLM);
export const MINIMUM_PAYMENT_THRESHOLD_XLM = DEFAULT_MINIMUM_PAYMENT_THRESHOLD_XLM;
export const MINIMUM_PAYMENT_THRESHOLD_STROOPS = BigInt(DEFAULT_MINIMUM_PAYMENT_THRESHOLD_STROOPS);
export const DEFAULT_MIN_PAYMENT_THRESHOLD_STROOPS = DEFAULT_MINIMUM_PAYMENT_THRESHOLD_STROOPS;
export const DEFAULT_MIN_PAYMENT_THRESHOLD_XLM = DEFAULT_MINIMUM_PAYMENT_THRESHOLD_XLM;

const deferredByContract = new Map();

export function getMinimumPaymentThresholdStroops() {
  const raw = process.env.MINIMUM_PAYMENT_THRESHOLD_XLM
    ?? process.env.PAYMENT_MINIMUM_THRESHOLD_XLM;
  const xlm = Number(raw);
  if (Number.isFinite(xlm) && xlm >= 0) {
    return BigInt(Math.round(xlm * Number(STROOPS_PER_XLM)));
  }
  return BigInt(DEFAULT_MINIMUM_PAYMENT_THRESHOLD_STROOPS);
}

export function getMinimumPaymentThreshold() {
  return Number(getMinimumPaymentThresholdStroops()) / Number(STROOPS_PER_XLM);
}

export function parsePaymentAmountStroops(amount) {
  try {
    if (typeof amount === "number") {
      if (!Number.isSafeInteger(amount) || amount < 0) return null;
      return BigInt(amount);
    }
    if (typeof amount === "string" && /^\d+$/.test(amount.trim())) {
      return BigInt(amount.trim());
    }
  } catch {
    return null;
  }
  return null;
}

export function isPaymentBelowThreshold(amount, threshold = getMinimumPaymentThresholdStroops()) {
  const parsed = parsePaymentAmountStroops(amount);
  if (parsed === null) return false;
  const thresholdBigInt = typeof threshold === "bigint"
    ? threshold
    : BigInt(threshold);
  return parsed < thresholdBigInt;
}

export function deferPayment(contractId, collaboratorAddress, amount) {
  const parsed = parsePaymentAmountStroops(amount);
  if (!contractId || !collaboratorAddress || parsed === null) return null;

  if (!deferredByContract.has(contractId)) {
    deferredByContract.set(contractId, new Map());
  }
  const contractDeferred = deferredByContract.get(contractId);
  const key = collaboratorAddress.toUpperCase();
  const deferred = (contractDeferred.get(key) ?? 0n) + parsed;
  contractDeferred.set(key, deferred);
  return deferred;
}

export function getDeferredPayment(contractId, collaboratorAddress) {
  return deferredByContract.get(contractId)?.get(collaboratorAddress.toUpperCase()) ?? 0n;
}

export function getDeferredPayments(contractId) {
  const contractDeferred = deferredByContract.get(contractId);
  if (!contractDeferred) return [];
  return [...contractDeferred.entries()]
    .filter(([, amount]) => amount > 0n)
    .map(([address, amount]) => ({ address, amountStroops: amount.toString() }));
}

export function clearDeferredPayment(contractId, collaboratorAddress) {
  const contractDeferred = deferredByContract.get(contractId);
  if (!contractDeferred) return;
  contractDeferred.delete(collaboratorAddress.toUpperCase());
  if (contractDeferred.size === 0) deferredByContract.delete(contractId);
}

export function resetDeferredPayments() {
  deferredByContract.clear();
}

export function getDeferredAmount(contractId, collaboratorAddress) {
  return getDeferredPayment(contractId, collaboratorAddress);
}

export function clearDeferredAmount(contractId, collaboratorAddress) {
  clearDeferredPayment(contractId, collaboratorAddress);
}

export function evaluatePayments(contractId, payouts, threshold = getMinimumPaymentThresholdStroops()) {
  const thresholdBigInt = typeof threshold === "bigint"
    ? threshold
    : BigInt(threshold);
  const paid = [];
  const skipped = [];

  for (const payout of payouts ?? []) {
    const address = payout.address ?? payout.collaboratorAddress;
    const amount = parsePaymentAmountStroops(payout.amount ?? payout.amountStroops);
    if (!address || amount === null) continue;

    const combined = getDeferredPayment(contractId, address) + amount;
    clearDeferredPayment(contractId, address);

    if (combined < thresholdBigInt) {
      deferPayment(contractId, address, combined);
      skipped.push({
        address,
        amountStroops: amount.toString(),
        deferredAmountStroops: combined.toString(),
        reason: `Payment is below the minimum threshold of ${Number(thresholdBigInt) / Number(STROOPS_PER_XLM)} XLM`,
      });
    } else {
      paid.push({
        address,
        amountStroops: combined.toString(),
      });
    }
  }

  return {
    paid,
    skipped,
    deferred: getDeferredPayments(contractId),
  };
}
