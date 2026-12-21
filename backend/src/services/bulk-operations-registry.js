import { createOperationRegistry } from "./bulk-operations.js";

/** Process-wide registry shared by bulk routes and the admin progress endpoint. */
export const defaultOperationRegistry = createOperationRegistry();
