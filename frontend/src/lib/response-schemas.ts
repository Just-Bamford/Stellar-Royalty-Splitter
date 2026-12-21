// Zod schemas for validating backend API responses at the API client layer (#1590).
//
// Backend responses are validated against these schemas before being handed
// to UI components, so a missing field or a type mismatch surfaces as a
// clear client error instead of corrupting application state silently.

import { z } from "zod";

export const healthComponentSchema = z.object({
  status: z.string(),
  color: z.enum(["green", "yellow", "red", "gray"]),
  latencyMs: z.number().optional(),
});

export const healthResponseSchema = z.object({
  ok: z.boolean(),
  dbVersion: z.number(),
  dbOk: z.boolean(),
  network: z.string(),
  horizon: z.object({
    connected: z.boolean(),
    url: z.string(),
    latencyMs: z.number(),
  }),
  contract: z.object({
    configured: z.boolean(),
    contractId: z.string().nullable(),
    deployed: z.boolean(),
    initialized: z.boolean(),
    status: z.string(),
  }),
  components: z.object({
    database: healthComponentSchema,
    horizon: healthComponentSchema,
    contract: healthComponentSchema,
  }),
  dbMetrics: z
    .object({
      transactions: z.object({
        total: z.number(),
        failed: z.number(),
        pending: z.number(),
        lastActivity: z.string().nullable(),
      }),
    })
    .optional(),
  generatedAt: z.string().optional(),
  timestamp: z.string(),
});

export const collaboratorSchema = z.object({
  address: z.string(),
  basisPoints: z.number(),
});

export const collaboratorsResponseSchema = z.array(collaboratorSchema);
