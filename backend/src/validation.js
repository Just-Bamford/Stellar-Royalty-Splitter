import { z } from "zod";
import { sendError, sendValidationError } from "./error-response.js";
import { isValidStellarAccountAddress } from "../../shared/stellar-address.js";

// ÔöÇÔöÇ Size limits ÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇ
// Soroban instance storage limit is 64 KB. These caps prevent single large
// requests from bloating on-chain storage or exhausting backend processing.
export const MAX_COLLABORATORS = 10;
export const MAX_NFT_ID_LENGTH = 256; // raised to 256 in a later migration
export const MAX_BODY_BYTES = 8_192; // 8 KB hard cap on any JSON request body
export const MAX_SALE_PRICE = 9_007_199_254_740_991; // Number.MAX_SAFE_INTEGER

export const stellarAddress = z
  .string("Validation failed: walletAddress must be a string")
  .refine(isValidStellarAccountAddress, "Validation failed: Invalid Stellar address");

export function isValidStellarAddress(addr) {
  return isValidStellarAccountAddress(addr);
}

export const contractAddress = z
  .string("Validation failed: contractId must be a string")
  .regex(/^C[A-Z2-7]{55}$/, "Validation failed: Invalid contract address");

export const basisPoints = z.number().int().min(0).max(10000);

export const initializeSchema = z
  .object({
    contractId: contractAddress,
    walletAddress: stellarAddress,
    collaborators: z
      .array(stellarAddress)
      .min(1, "at least one collaborator required")
      .max(MAX_COLLABORATORS, `maximum ${MAX_COLLABORATORS} collaborators allowed`),
    shares: z
      .array(basisPoints)
      .min(1, "at least one share required")
      .max(MAX_COLLABORATORS, `maximum ${MAX_COLLABORATORS} shares allowed`),
  })
  .refine((d) => d.collaborators.length === d.shares.length, {
    message: "collaborators and shares must be the same length",
  })
  .superRefine((d, ctx) => {
    const actual = d.shares.reduce((a, b) => a + b, 0);
    if (actual !== 10000) {
      ctx.addIssue({
        code: "custom",
        path: ["shares"],
        message: `shares must sum to 10000 basis points (got ${actual}, expected 10000)`,
      });
    }
  });

export const INITIALIZE_PAYLOAD_LIMIT_BYTES = 10 * 1024;
export const INITIALIZE_COLLABORATORS_PAYLOAD_LIMIT_BYTES = 8 * 1024;

// `.finite()` is load-bearing, not defensive: z.number().positive() is a plain
// `> 0` test, and Infinity satisfies it. Without this the schema accepts
// Infinity as a distribution amount, which then reaches BigInt() in
// i128ToScVal and throws deep in transaction construction rather than being
// rejected at the API boundary. Found by the property-based fuzz suite (#866).
export const amountSchema = z.union([
  z
    .number()
    .finite("Distribution amount must be a finite number")
    .positive("Distribution amount must be positive"),
  z.string().regex(/^[1-9]\d*$/, "Distribution amount must be a positive integer"),
]);

export const distributeSchema = z.object({
  contractId: contractAddress,
  walletAddress: stellarAddress,
  tokenId: contractAddress,
  amount: amountSchema.optional(),
});

// Soroban simulation footprint limits the practical size of a single ledger
// entry write set ÔÇö 50 operations per batch keeps each request well within
// that limit (#759).
export const MAX_BATCH_OPERATIONS = 50;

export const batchDistributeSchema = z.object({
  walletAddress: stellarAddress,
  operations: z
    .array(
      z.object({
        contractId: contractAddress,
        tokenId: contractAddress,
        amount: amountSchema.optional(),
      })
    )
    .min(1, "operations array must be non-empty")
    .max(
      MAX_BATCH_OPERATIONS,
      `operations array must not exceed ${MAX_BATCH_OPERATIONS} entries`
    ),
});

export const setRoyaltyRateSchema = z.object({
  contractId: contractAddress,
  walletAddress: stellarAddress,
  royaltyRate: basisPoints,
});

export const setSecondaryPoolLimitSchema = z.object({
  contractId: contractAddress,
  walletAddress: stellarAddress,
  maxPoolSize: z.number().int().positive(),
});

export const recordSecondarySaleSchema = z.object({
  contractId: contractAddress,
  walletAddress: stellarAddress,
  nftId: z
    .string()
    .min(1, "nftId is required")
    .max(MAX_NFT_ID_LENGTH, `nftId must be at most ${MAX_NFT_ID_LENGTH} characters`),
  previousOwner: stellarAddress,
  newOwner: stellarAddress,
  salePrice: z
    .number()
    .int("salePrice must be an integer")
    .positive("salePrice must be positive")
    .max(MAX_SALE_PRICE, "salePrice exceeds maximum safe integer"),
  saleToken: contractAddress,
  royaltyRate: basisPoints,
});

export const distributeSecondarySchema = z.object({
  contractId: contractAddress,
  walletAddress: stellarAddress,
  tokenId: contractAddress,
  amount: amountSchema.optional(),
});

export const emailDigestSubscribeSchema = z.object({
  walletAddress: stellarAddress,
  email: z.string().email("Invalid email address"),
  timezone: z.string().min(1).max(50).optional().default("UTC"),
  dayOfWeek: z.number().int().min(0).max(6).optional().default(0),
  hourOfDay: z.number().int().min(0).max(23).optional().default(9),
});

export const emailDigestPreferencesSchema = z.object({
  walletAddress: stellarAddress,
  email: z.string().email("Invalid email address").optional(),
  timezone: z.string().min(1).max(50).optional(),
  dayOfWeek: z.number().int().min(0).max(6).optional(),
  hourOfDay: z.number().int().min(0).max(23).optional(),
});

export const WEBHOOK_EVENT_NAMES = [
  "distribution.completed",
  "distribute.confirmed",
  "dispute.created",
  "dispute.resolved",
  "governance.vote.started",
  "governance.vote.ended",
  "contract.status.changed",
];

export const webhookEventsSchema = z
  .array(z.enum(WEBHOOK_EVENT_NAMES))
  .min(1, "events must contain at least one event name")
  .max(WEBHOOK_EVENT_NAMES.length, "events contains duplicate or unknown entries");

export const webhookRegisterSchema = z.object({
  url: z
    .string()
    .url("Invalid webhook URL")
    .refine((value) => value.startsWith("https://"), {
      message: "Webhook URL must use HTTPS",
    }),
  // #1059: optional per-webhook event subscription. Omitted (or empty) =
  // subscribe to all events (legacy behavior preserved).
  events: z.array(z.enum(WEBHOOK_EVENT_NAMES)).optional(),
});

export const webhookEmitSchema = z.object({
  event: z.enum(WEBHOOK_EVENT_NAMES),
  data: z.record(z.any()).optional().default({}),
});

/**
 * Query params for GET /webhooks/:contractId/deliveries (#1059).
 * Extends the standard pagination shape with optional delivery filters.
 * NOTE: a dedicated schema (rather than `paginationSchema`) is required
 * because validateQuery() replaces req.query with the parsed value and
 * zod strips unknown keys — using paginationSchema here would silently
 * drop webhookId/event/status.
 */
export const webhookDeliveriesQuerySchema = z.object({
  limit: z.coerce
    .number({ invalid_type_error: "limit must be a number" })
    .int("limit must be an integer")
    .min(1, "limit must be at least 1")
    .max(100, "limit must be at most 100")
    .default(10),
  offset: z.coerce
    .number({ invalid_type_error: "offset must be a number" })
    .int("offset must be an integer")
    .min(0, "offset must be >= 0")
    .default(0),
  webhookId: z.coerce
    .number({ invalid_type_error: "webhookId must be a number" })
    .int("webhookId must be an integer")
    .positive("webhookId must be positive")
    .optional(),
  event: z
    .enum([...WEBHOOK_EVENT_NAMES, "webhook.test"], {
      errorMap: () => ({ message: "Invalid event filter" }),
    })
    .optional(),
  status: z
    .enum(["pending", "delivered", "failed", "exhausted"], {
      errorMap: () => ({ message: "status must be one of: pending, delivered, failed, exhausted" }),
    })
    .optional(),
});

export const transactionConfirmSchema = z.object({
  transactionId: z.number().int().positive().optional(),
  blockTime: z.string().optional(),
  errorMessage: z.string().optional(),
  status: z.enum(["pending", "confirmed", "failed"]).optional(),
});

// ─── Carbon tracking schemas (#1064) ─────────────────────────────────────────

export const carbonRecordSchema = z.object({
  contractId: contractAddress,
  walletAddress: stellarAddress,
  txHash: z
    .string()
    .regex(/^[0-9a-fA-F]{64}$/, "txHash must be 64 hexadecimal characters")
    .optional(),
  transactionId: z.number().int().positive().optional(),
  operationCount: z.number().int().min(1).max(1000).optional().default(1),
});

export const CARBON_OFFSET_PROJECTS = [
  "forest",
  "ocean",
  "mixed",
  "amazon-reforestation",
  "congo-basin-conservation",
  "pacific-blue-carbon",
  "kelp-restoration",
];

export const carbonOffsetSchema = z
  .object({
    walletAddress: stellarAddress,
    contractId: contractAddress.optional(),
    tonnes: z.number().finite().positive("tonnes must be positive").optional(),
    amountUsdCents: z.number().int().positive("amountUsdCents must be positive").optional(),
    project: z.enum(CARBON_OFFSET_PROJECTS).optional().default("mixed"),
    provider: z.string().min(1).max(64).optional(),
  })
  .refine((d) => d.tonnes != null || d.amountUsdCents != null, {
    message: "Provide tonnes or amountUsdCents",
  });

export const carbonSettingsSchema = z.object({
  autoOffsetEnabled: z.boolean(),
  offsetPercentage: z.number().finite().min(0).max(100),
});

// ÔöÇÔöÇÔöÇ Dispute / ticket schemas (#607) ÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇ

export const DISPUTE_CATEGORIES = ["wrong_amount", "missing_payment", "other"];
export const DISPUTE_STATUSES = ["open", "under_review", "resolved", "closed"];

/** Submitted by a contributor to open a new dispute ticket. */
export const disputeSubmitSchema = z.object({
  walletAddress: stellarAddress,
  contractId: contractAddress.optional(),
  category: z.enum(["wrong_amount", "missing_payment", "other"], {
    errorMap: () => ({
      message: `category must be one of: ${DISPUTE_CATEGORIES.join(", ")}`,
    }),
  }),
  description: z
    .string()
    .min(10, "description must be at least 10 characters")
    .max(2000, "description must not exceed 2000 characters"),
});

/** Submitted by a contributor to append a comment to their own ticket. */
export const disputeContributorCommentSchema = z.object({
  walletAddress: stellarAddress,
  message: z
    .string()
    .min(1, "message must not be empty")
    .max(2000, "message must not exceed 2000 characters"),
});

/** Admin: update the status of a dispute, with an optional note. */
export const disputeAdminReviewSchema = z.object({
  status: z.enum(["open", "under_review", "resolved", "closed"], {
    errorMap: () => ({
      message: `status must be one of: ${DISPUTE_STATUSES.join(", ")}`,
    }),
  }),
  adminNote: z.string().max(2000, "adminNote must not exceed 2000 characters").optional(),
});

/** Admin: post a comment on any dispute. */
export const disputeAdminCommentSchema = z.object({
  message: z
    .string()
    .min(1, "message must not be empty")
    .max(2000, "message must not exceed 2000 characters"),
});

// ÔöÇÔöÇÔöÇ Referral schemas (#603) ÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇ

/**
 * Referral code format: "REF-" followed by 12 uppercase hex characters.
 * e.g. "REF-3A9F21B04C7E"
 */
export const referralCode = z
  .string()
  .regex(/^REF-[0-9A-F]{12}$/, "Invalid referral code format");

/** Generate (or retrieve) a referral link for a wallet. */
export const referralGenerateLinkSchema = z.object({
  walletAddress: stellarAddress,
});

/** Register a new contributor via a referral code. */
export const referralRegisterSchema = z.object({
  referralCode,
  referredAddress: stellarAddress,
});

/** Activate a referral and award a bonus once the referred contributor qualifies. */
export const referralActivateSchema = z.object({
  referredAddress: stellarAddress,
  bonusAmountStroops: z
    .number()
    .int()
    .positive("bonusAmountStroops must be a positive integer")
    .optional(),
  reason: z.string().min(1).max(500).optional(),
});

/** Admin: manually award an additional bonus to a referrer. */
export const referralAwardBonusSchema = z.object({
  referralId: z.number().int().positive(),
  referrerAddress: stellarAddress,
  bonusAmountStroops: z.number().int().positive("bonusAmountStroops must be a positive integer"),
  reason: z
    .string()
    .min(1, "reason must not be empty")
    .max(500, "reason must not exceed 500 characters"),
});

/**
 * The complete, closed set of audit actions the app itself ever emits via
 * addAuditLog(). Keep in sync with the auditAction/action values passed at
 * each call site (routes/initialize.js, routes/distribute.js,
 * routes/secondary-royalty.js). Used to reject forged/unknown audit entries
 * on the public read-only-adjacent surface.
 */
export const AUDIT_ACTIONS = [
  "contract_initialized",
  "distribution_initiated",
  "secondary_sale_recorded",
  "royalty_rate_set",
  "secondary_distribution_initiated",
  "quickbooks_connected",
  "quickbooks_distributions_synced",
  "quickbooks_invoice_paid",
  // Event sourcing (#1066)
  "ContractInitialized",
  "DistributionInitiated",
  "DistributionConfirmed",
  "DistributionFailed",
  "SecondarySaleRecorded",
  "SecondaryRoyaltyDistributed",
  "DisputeOpened",
  "DisputeResolved",
  "DisputeEscalated",
  "CollaboratorAdded",
  "CollaboratorStatusChanged",
  "CommandRejected",
];

export function validate(schema) {
  return (req, res, next) => {
    const result = schema.safeParse(req.body);
    if (!result.success) {
      return sendValidationError(
        res,
        result.error.issues.map((e) => ({
          field: e.path.join("."),
          message: e.message,
        }))
      );
    }
    req.body = result.data;
    next();
  };
}

function getJsonByteLength(value) {
  return Buffer.byteLength(JSON.stringify(value ?? ""), "utf8");
}

export function validateInitializePayloadSize(req, res, next) {
  const totalBodyBytes = getJsonByteLength(req.body);

  if (totalBodyBytes > INITIALIZE_PAYLOAD_LIMIT_BYTES) {
    return sendError(res, 413, "payload_too_large", "Payload too large");
  }

  if (Array.isArray(req.body?.collaborators)) {
    const collaboratorsBytes = getJsonByteLength(req.body.collaborators);

    if (collaboratorsBytes > INITIALIZE_COLLABORATORS_PAYLOAD_LIMIT_BYTES) {
      return sendError(res, 413, "payload_too_large", "Collaborators payload too large");
    }
  }

  next();
}

/**
 * Express middleware that validates :contractId route param.
 * Returns 400 { error: "Invalid contract ID format" } if invalid.
 */
export function validateContractIdMiddleware(req, res, next) {
  const contractId = req.params.contractId;
  // Guard on the type before the regex: RegExp.test() coerces its argument to
  // a string, and that coercion throws a TypeError for a symbol. Any throw
  // here would surface as a 500 for what is really a malformed request (#866).
  if (typeof contractId !== "string" || !/^C[A-Z2-7]{55}$/.test(contractId)) {
    return sendError(res, 400, "invalid_contract_id", "Invalid contract ID format");
  }
  next();
}

/**
 * Validate a Stellar contract ID path param.
 * Returns true if valid, otherwise sends a 400 and returns false.
 */
export function validateContractId(contractId, res) {
  // Same type guard as validateContractIdMiddleware ÔÇö the two must agree, or
  // whichever route uses the looser one becomes a validation bypass (#866).
  if (typeof contractId !== "string" || !/^C[A-Z2-7]{55}$/.test(contractId)) {
    sendError(res, 400, "invalid_contract_id", "Invalid contract ID format");
    return false;
  }
  return true;
}

/**
 * Validate a Stellar public key (G...) address.
 * Returns true if valid, otherwise sends a 400 and returns false.
 */
export function validateStellarAddress(address, res) {
  if (typeof address !== "string" || !isValidStellarAccountAddress(address)) {
    sendError(res, 400, "invalid_stellar_address", "Invalid Stellar address format");
    return false;
  }
  return true;
}

/**
 * Zod schema for paginated query params.
 * limit: integer 1ÔÇô100, defaults to 10.
 * offset: non-negative integer, defaults to 0.
 *
 * Query strings arrive as plain strings, so coerce with z.coerce.number().
 */
export const paginationSchema = z.object({
  limit: z.coerce
    .number({ invalid_type_error: "limit must be a number" })
    .int("limit must be an integer")
    .min(1, "limit must be at least 1")
    .max(100, "limit must be at most 100")
    .default(10),
  offset: z.coerce
    .number({ invalid_type_error: "offset must be a number" })
    .int("offset must be an integer")
    .min(0, "offset must be >= 0")
    .default(0),
});

/**
 * Zod schema for analytics date-range query params.
 * start / end: optional ISO 8601 date strings.
 * topLimit: integer 1ÔÇô100, defaults to 10 (caps the topEarners list).
 */
export const analyticsQuerySchema = z
  .object({
    start: z.string().optional(),
    end: z.string().optional(),
    topLimit: z.coerce
      .number({ invalid_type_error: "topLimit must be a number" })
      .int("topLimit must be an integer")
      .min(1, "topLimit must be at least 1")
      .max(100, "topLimit must be at most 100")
      .default(10),
  })
  .superRefine((d, ctx) => {
    if (d.start) {
      const t = new Date(d.start).getTime();
      if (isNaN(t)) {
        ctx.addIssue({ code: "custom", path: ["start"], message: "Invalid start date. Use ISO 8601 format." });
      }
    }
    if (d.end) {
      const t = new Date(d.end).getTime();
      if (isNaN(t)) {
        ctx.addIssue({ code: "custom", path: ["end"], message: "Invalid end date. Use ISO 8601 format." });
      }
    }
    if (d.start && d.end) {
      const s = new Date(d.start).getTime();
      const e = new Date(d.end).getTime();
      if (!isNaN(s) && !isNaN(e) && s > e) {
        ctx.addIssue({ code: "custom", path: ["start"], message: "start date must be before end date." });
      }
    }
  });

// ── Transaction history query validation (#1553) ───────────────────────────────

/**
 * Whitelisted columns accepted by the `sortBy` query parameter on transaction
 * history endpoints. Anything outside this list is rejected with a 400 so that
 * user input can never reach an ORDER BY clause unvalidated.
 */
export const ALLOWED_TRANSACTION_SORT_COLUMNS = [
  "date",
  "timestamp",
  "amount",
  "requestedAmount",
  "type",
  "status",
  "id",
];

/**
 * Maximum span (in days) allowed between `startDate` and `endDate` on
 * transaction history queries. Defaults to 365 days and can be overridden via
 * the TRANSACTION_MAX_DATE_RANGE_DAYS environment variable.
 */
export const MAX_TRANSACTION_DATE_RANGE_DAYS = (() => {
  const raw = Number(process.env.TRANSACTION_MAX_DATE_RANGE_DAYS);
  return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : 365;
})();

const ISO_8601_DATE_PATTERN =
  /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;

/**
 * Strictly parse an ISO 8601 date/datetime string.
 * Returns a Date on success, or null if the value is not a valid ISO 8601
 * string (e.g. "01/02/2024", "yesterday", "2024-13-45").
 */
function parseIso8601Date(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!ISO_8601_DATE_PATTERN.test(trimmed)) return null;
  const date = new Date(trimmed);
  if (Number.isNaN(date.getTime())) return null;
  return date;
}

/**
 * Validate a transaction history date range.
 *
 * - `startDate` / `endDate` must be ISO 8601 strings (YYYY-MM-DD or full
 *   ISO 8601 datetime, e.g. 2024-01-01T00:00:00Z).
 * - `endDate` must not be earlier than `startDate`.
 * - The span must not exceed MAX_TRANSACTION_DATE_RANGE_DAYS (default 365).
 *
 * Returns `{ valid: true }` or `{ valid: false, error }` with a descriptive
 * message explaining the expected format and limits.
 */
export function validateTransactionDateRange(startDate, endDate) {
  const start = startDate === undefined || startDate === null || startDate === "" ? null : startDate;
  const end = endDate === undefined || endDate === null || endDate === "" ? null : endDate;

  let startDateObj = null;
  let endDateObj = null;

  if (start !== null) {
    startDateObj = parseIso8601Date(start);
    if (!startDateObj) {
      return {
        valid: false,
        error:
          "Invalid startDate: must be a valid ISO 8601 date (e.g. 2024-01-01 or 2024-01-01T00:00:00Z).",
      };
    }
  }

  if (end !== null) {
    endDateObj = parseIso8601Date(end);
    if (!endDateObj) {
      return {
        valid: false,
        error:
          "Invalid endDate: must be a valid ISO 8601 date (e.g. 2024-01-02 or 2024-01-02T23:59:59Z).",
      };
    }
  }

  if (startDateObj && endDateObj) {
    if (endDateObj.getTime() < startDateObj.getTime()) {
      return {
        valid: false,
        error: "Invalid date range: endDate must be greater than or equal to startDate.",
      };
    }
    const rangeMs = endDateObj.getTime() - startDateObj.getTime();
    const rangeDays = rangeMs / (24 * 60 * 60 * 1000);
    if (rangeDays > MAX_TRANSACTION_DATE_RANGE_DAYS) {
      return {
        valid: false,
        error: `Invalid date range: the range between startDate and endDate must not exceed ${MAX_TRANSACTION_DATE_RANGE_DAYS} days.`,
      };
    }
  }

  return { valid: true };
}

/**
 * Validate transaction history sort parameters.
 *
 * - `sortBy` must be one of ALLOWED_TRANSACTION_SORT_COLUMNS.
 * - `sortOrder` must be "asc" or "desc" (case-insensitive).
 *
 * Returns `{ valid: true }` or `{ valid: false, error }`.
 */
export function validateSortParams(sortBy, sortOrder) {
  if (sortBy !== undefined && sortBy !== null && sortBy !== "") {
    if (typeof sortBy !== "string" || !ALLOWED_TRANSACTION_SORT_COLUMNS.includes(sortBy)) {
      return {
        valid: false,
        error: `Invalid sortBy: must be one of ${ALLOWED_TRANSACTION_SORT_COLUMNS.join(", ")}.`,
      };
    }
  }

  if (sortOrder !== undefined && sortOrder !== null && sortOrder !== "") {
    if (typeof sortOrder !== "string") {
      return {
        valid: false,
        error: 'Invalid sortOrder: must be either "asc" or "desc".',
      };
    }
    const normalized = sortOrder.trim().toLowerCase();
    if (normalized !== "asc" && normalized !== "desc") {
      return {
        valid: false,
        error: 'Invalid sortOrder: must be either "asc" or "desc".',
      };
    }
  }

  return { valid: true };
}

/**
 * Zod schema for transaction history query params.
 * Validates ISO 8601 date range (endDate >= startDate, max span) and
 * whitelisted sortBy / sortOrder values.
 */
export const transactionHistoryQuerySchema = z
  .object({
    startDate: z.string().optional(),
    endDate: z.string().optional(),
    sortBy: z.string().optional(),
    sortOrder: z.string().optional(),
    limit: z.coerce
      .number({ invalid_type_error: "limit must be a number" })
      .int("limit must be an integer")
      .min(1, "limit must be at least 1")
      .max(100, "limit must be at most 100")
      .default(10),
    offset: z.coerce
      .number({ invalid_type_error: "offset must be a number" })
      .int("offset must be an integer")
      .min(0, "offset must be >= 0")
      .default(0),
  })
  .superRefine((d, ctx) => {
    const dateResult = validateTransactionDateRange(d.startDate, d.endDate);
    if (!dateResult.valid) {
      const field = dateResult.error.startsWith("Invalid startDate")
        ? "startDate"
        : dateResult.error.startsWith("Invalid endDate")
          ? "endDate"
          : "startDate";
      ctx.addIssue({ code: "custom", path: [field], message: dateResult.error });
    }

    const sortResult = validateSortParams(d.sortBy, d.sortOrder);
    if (!sortResult.valid) {
      const field = sortResult.error.startsWith("Invalid sortBy") ? "sortBy" : "sortOrder";
      ctx.addIssue({ code: "custom", path: [field], message: sortResult.error });
    }
  });

/**
 * Express middleware that validates query params against a Zod schema.
 * On success, req.query is replaced with the parsed (coerced + defaulted) value.
 * On failure, responds 400 with the standard validation-error shape.
 */
export function validateQuery(schema) {
  return (req, res, next) => {
    const result = schema.safeParse(req.query);
    if (!result.success) {
      return sendValidationError(
        res,
        result.error.issues.map((e) => ({
          field: e.path.join("."),
          message: e.message,
        }))
      );
    }
    req.query = result.data;
    next();
  };
}

/**
 * Parse and validate limit/offset query params.
 * Returns { limit, offset } on success, or sends a 400 and returns null.
 * @param {object} query - req.query
 * @param {object} res   - express response
 * @param {number} defaultLimit
 * @param {number} maxLimit
 */
export function parsePagination(query, res, defaultLimit = 50, maxLimit = 100) {
  if (query.limit !== undefined && isNaN(parseInt(query.limit))) {
    sendError(res, 400, "invalid_query_parameter", "limit must be a number");
    return null;
  }
  if (query.offset !== undefined && isNaN(parseInt(query.offset))) {
    sendError(res, 400, "invalid_query_parameter", "offset must be a number");
    return null;
  }
  const limit = Math.min(Math.max(parseInt(query.limit) || defaultLimit, 1), maxLimit);
  const offset = Math.max(parseInt(query.offset) || 0, 0);
  return { limit, offset };
}

/**
 * Parse cursor-based pagination params.
 * Accepts `cursor` (base64-encoded JSON {timestamp, id}) and `limit`.
 * Returns { limit, cursor: {timestamp, id} | null } or sends 400 and returns null.
 */
export function parseCursorPagination(query, res, defaultLimit = 50, maxLimit = 100) {
  if (query.limit !== undefined && isNaN(parseInt(query.limit))) {
    sendError(res, 400, "invalid_query_parameter", "limit must be a number");
    return null;
  }
  const limit = Math.min(Math.max(parseInt(query.limit) || defaultLimit, 1), maxLimit);

  let cursor = null;
  if (query.cursor) {
    try {
      const decoded = JSON.parse(Buffer.from(query.cursor, "base64").toString("utf8"));
      if (!decoded.timestamp || !decoded.id) {
        sendError(res, 400, "invalid_query_parameter", "Invalid cursor format");
        return null;
      }
      cursor = { timestamp: decoded.timestamp, id: decoded.id };
    } catch {
      sendError(res, 400, "invalid_query_parameter", "Invalid cursor format");
      return null;
    }
  }

  return { limit, cursor };
}

/**
 * Encode a cursor value from timestamp and id for the next page.
 */
export function encodeCursor(timestamp, id) {
  return Buffer.from(JSON.stringify({ timestamp, id })).toString("base64");
}

// ÔöÇÔöÇ Request Complexity Budgeting (#892) ÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇ
export {
  calculateComplexity,
  DEFAULT_COMPLEXITY_LIMIT,
  DEFAULT_COMPLEXITY_METHODS,
  getComplexityLimit,
  requestComplexityMiddleware,
} from "./request-complexity.js";

// ── Schedule schemas (#991) ────────────────────────────────────────────────────

function validateScheduleTiming(data, ctx) {
  if ((data.frequency === "weekly" || data.frequency === "biweekly") && data.dayOfWeek == null) {
    ctx.addIssue({ code: "custom", path: ["dayOfWeek"], message: "dayOfWeek (0-6) is required for weekly and biweekly schedules" });
  }
  if (data.frequency === "monthly" && data.dayOfMonth == null) {
    ctx.addIssue({ code: "custom", path: ["dayOfMonth"], message: "dayOfMonth (1-28) is required for monthly schedules" });
  }
}

export const createScheduleSchema = z.object({
  contractId: contractAddress,
  walletAddress: stellarAddress,
  tokenId: contractAddress,
  frequency: z.enum(["weekly", "biweekly", "monthly"]),
  dayOfWeek: z.number().int().min(0).max(6).optional().nullable(),
  dayOfMonth: z.number().int().min(1).max(28, "dayOfMonth must be 1–28 for monthly schedules to run reliably across all months").optional().nullable(),
  hourOfDay: z.number().int().min(0).max(23).optional().default(0),
  minuteOfHour: z.number().int().min(0).max(59).optional().default(0),
}).superRefine(validateScheduleTiming);

export const updateScheduleSchema = z.object({
  walletAddress: stellarAddress.optional(),
  frequency: z.enum(["weekly", "biweekly", "monthly"]).optional(),
  dayOfWeek: z.number().int().min(0).max(6).optional().nullable(),
  dayOfMonth: z.number().int().min(1).max(28, "dayOfMonth must be 1–28 for monthly schedules to run reliably across all months").optional().nullable(),
  hourOfDay: z.number().int().min(0).max(23).optional(),
  minuteOfHour: z.number().int().min(0).max(59).optional(),
  enabled: z.boolean().optional(),
}).superRefine((data, ctx) => { if (data.frequency != null) validateScheduleTiming(data, ctx); });

export const executeBatchSchema = z.object({
  items: z.array(z.object({
    contractId: contractAddress,
    walletAddress: stellarAddress,
    tokenId: contractAddress,
  })).min(1, "items array must contain at least one entry").max(50, "items array must not exceed 50 entries per batch"),
});

// ── Rights Management Schemas ──────────────────────────────────────────────────

export const createRightSchema = z.object({
  contractId: contractAddress,
  rightType: z.enum(["composition", "performance", "mechanical", "sync"]),
  ownerAddress: stellarAddress,
  percentage: z.number().min(0).max(100),
  licenseTerms: z.enum(["commercial", "personal", "non-commercial"]).optional().default("commercial"),
  effectiveDate: z.string().optional().nullable(),
  expirationDate: z.string().optional().nullable(),
});

export const updateRightSchema = z.object({
  rightType: z.enum(["composition", "performance", "mechanical", "sync"]).optional(),
  percentage: z.number().min(0).max(100).optional(),
  licenseTerms: z.enum(["commercial", "personal", "non-commercial"]).optional(),
  effectiveDate: z.string().optional().nullable(),
  expirationDate: z.string().optional().nullable(),
});

export const setRightsMetadataSchema = z.object({
  ddex: z.object({
    iswc: z.string().optional().nullable(),
    isrc: z.string().optional().nullable(),
    partyId: z.string().optional().nullable(),
    territory: z.string().optional().nullable(),
    musicalWorkId: z.string().optional().nullable(),
    resourceType: z.string().optional().nullable(),
  }).optional().nullable(),
  iso20022: z.object({
    messageIdentifier: z.string().optional().nullable(),
    businessService: z.string().optional().nullable(),
    financialInstrument: z.string().optional().nullable(),
    paymentContext: z.string().optional().nullable(),
  }).optional().nullable(),
  customFields: z.record(z.any()).optional().nullable(),
});

export const submitProofSchema = z.object({
  documentName: z.string().min(1),
  documentType: z.enum(["contract", "copyright_cert", "split_sheet", "other"]),
  documentUrl: z.string().url("Must be a valid URL"),
  documentHash: z.string().optional().nullable(),
  ownerAddress: stellarAddress.optional(),
});

export const verifyOwnershipSchema = z.object({
  proofId: z.number().int().optional().nullable(),
  approved: z.boolean(),
  verifierAddress: z.string().optional().default("admin"),
  verifierNotes: z.string().optional(),
});

export const linkRightDisputeSchema = z.object({
  ticketId: z.string().min(1),
  notes: z.string().optional(),
});

// ── DAO Treasury Management Schemas (#1076) ───────────────────────────────────

export const treasuryCategorySchema = z.object({
  name: z.string().min(1).max(64),
  description: z.string().max(500).optional().nullable(),
  percentage: z.number().min(0).max(100),
});

export const treasurySetCategoriesSchema = z
  .object({
    categories: z.array(treasuryCategorySchema).min(1).max(50),
  })
  .superRefine((d, ctx) => {
    const total = d.categories.reduce((sum, category) => sum + category.percentage, 0);
    if (Math.abs(total - 100) > 0.01) {
      ctx.addIssue({
        code: "custom",
        path: ["categories"],
        message: `Category percentages must sum to 100 (got ${Math.round(total * 100) / 100})`,
      });
    }
    const names = d.categories.map((category) => category.name.trim().toLowerCase());
    if (new Set(names).size !== names.length) {
      ctx.addIssue({
        code: "custom",
        path: ["categories"],
        message: "Duplicate category names are not allowed",
      });
    }
  });

// Omit `category`/`categoryId` to contribute to the general treasury pool,
// which is split across categories by their configured percentages.
export const treasuryAllocationSchema = z.object({
  category: z.string().min(1).max(64).optional().nullable(),
  categoryId: z.number().int().positive().optional().nullable(),
  amount: z.number().finite().positive("Allocation amount must be positive"),
  period: z.string().min(1).max(32).optional().default("all-time"),
  note: z.string().max(500).optional().nullable(),
});

export const treasuryExpenseSchema = z
  .object({
    category: z.string().min(1).max(64).optional(),
    categoryId: z.number().int().positive().optional(),
    amount: z.number().finite().positive("Expense amount must be positive"),
    description: z.string().min(1).max(500),
    date: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/, "date must be formatted as YYYY-MM-DD")
      .optional(),
    requiresApproval: z.boolean().optional(),
    receiptCid: z.string().max(256).optional().nullable(),
    receiptUrl: z.string().url("receiptUrl must be a valid URL").optional().nullable(),
    receiptName: z.string().max(256).optional().nullable(),
    receiptHash: z.string().max(256).optional().nullable(),
  })
  .refine((d) => d.category != null || d.categoryId != null, {
    message: "Either category (name) or categoryId is required",
  });

export const treasuryApprovalSchema = z.object({
  approver: z.string().min(1).max(128).optional(),
  notes: z.string().max(500).optional().nullable(),
});

export const treasuryReceiptSchema = z
  .object({
    ipfsCid: z.string().min(1).max(256).optional().nullable(),
    url: z.string().url("url must be a valid URL").optional().nullable(),
    fileName: z.string().min(1).max(256).optional().nullable(),
    documentHash: z.string().max(256).optional().nullable(),
  })
  .refine((d) => d.ipfsCid != null || d.url != null, {
    message: "Either ipfsCid or url is required",
  });

