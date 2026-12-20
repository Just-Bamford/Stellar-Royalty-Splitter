import { describe, test, expect, beforeEach } from "@jest/globals";
import {
  DEFAULT_MINIMUM_PAYMENT_THRESHOLD_STROOPS,
  getMinimumPaymentThresholdStroops,
  isPaymentBelowThreshold,
  evaluatePayments,
  resetDeferredPayments,
  getDeferredPayments,
} from "../src/services/minimum-payment-threshold.js";

describe("minimum payment threshold", () => {
  beforeEach(() => resetDeferredPayments());

  test("defaults to 0.1 XLM in stroops", () => {
    delete process.env.MINIMUM_PAYMENT_THRESHOLD_XLM;
    delete process.env.PAYMENT_MINIMUM_THRESHOLD_XLM;
    expect(DEFAULT_MINIMUM_PAYMENT_THRESHOLD_STROOPS).toBe(1_000_000);
    expect(getMinimumPaymentThresholdStroops()).toBe(1_000_000n);
  });

  test("skips payments below threshold", () => {
    expect(isPaymentBelowThreshold("999999")).toBe(true);
    expect(isPaymentBelowThreshold("1000000")).toBe(false);
  });

  test("defers small payments and carries them into the next distribution", () => {
    const contractId = "CONTRACT";
    const first = evaluatePayments(contractId, [{
      address: "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
      amount: "600000",
    }]);
    expect(first.skipped).toHaveLength(1);

    const second = evaluatePayments(contractId, [{
      address: "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
      amount: "500000",
    }]);
    expect(second.paid).toHaveLength(1);
    expect(second.paid[0].amountStroops).toBe("1100000");
  });

  test("reports no deferred payments after a successful combined payout", () => {
    evaluatePayments("CONTRACT", [{
      address: "G1",
      amount: "400000",
    }]);
    const result = evaluatePayments("CONTRACT", [{
      address: "G1",
      amount: "700000",
    }]);
    expect(result.paid).toHaveLength(1);
    expect(getDeferredPayments("CONTRACT")).toEqual([]);
  });
});
