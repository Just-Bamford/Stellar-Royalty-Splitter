/**
 * CQRS Command: InitializeContract (#1066)
 */
import { appendEvent, EventTypes, AggregateTypes } from "../events/event-store.js";
import { buildAndRecordTransaction } from "../routes/_shared.js";
import { addressToScVal, vecToScVal, u32ToScVal } from "../stellar.js";
import { normalizeStellarAccountAddress } from "../../../shared/stellar-address.js";

export async function handleInitializeCommand({ contractId, walletAddress, collaborators, shares, metadata = {} }) {
  const normalizedWalletAddress = normalizeStellarAccountAddress(walletAddress);
  const normalizedCollaborators = collaborators.map(normalizeStellarAccountAddress);
  const seen = new Set();
  for (const address of normalizedCollaborators) {
    if (seen.has(address)) {
      const error = new Error(`Duplicate collaborator: ${address}`);
      error.status = 400;
      error.code = "duplicate_collaborator";
      throw error;
    }
    seen.add(address);
  }

  const scvlArgs = [
    vecToScVal(normalizedCollaborators.map(addressToScVal)),
    vecToScVal(shares.map(u32ToScVal)),
  ];

  const { xdr, transactionId } = await buildAndRecordTransaction({
    contractId,
    walletAddress: normalizedWalletAddress,
    transactionType: "initialize",
    scvlArgs,
    auditAction: "contract_initialized",
    auditMetadata: { collaborators: normalizedCollaborators, shares },
    transactionMetadata: {},
  });

  await appendEvent({
    eventType: EventTypes.CONTRACT_INITIALIZED,
    aggregateType: AggregateTypes.CONTRACT,
    aggregateId: contractId,
    contractId,
    actor: normalizedWalletAddress,
    payload: { transactionId, collaborators: normalizedCollaborators, shares },
    metadata,
  });

  return { xdr, transactionId };
}
