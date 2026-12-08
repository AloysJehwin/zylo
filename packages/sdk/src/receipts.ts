/** Receipt decoding for Zylo contracts. Browser-safe (viem only). */
import { decodeEventLog, TransactionReceiptNotFoundError, type Abi, type Hex, type PublicClient, type TransactionReceipt } from 'viem';
import { agentIdProbeAbi, operatorRegistryAbi, zyloBookingAbi, zyloRoomsAbi } from './generated/abis.ts';

const KNOWN_ABIS: Abi[] = [zyloBookingAbi as Abi, zyloRoomsAbi as Abi, operatorRegistryAbi as Abi, agentIdProbeAbi as Abi];

export interface DecodedEvent {
  address: Hex;
  eventName: string;
  args: Record<string, unknown>;
}

export interface ZyloReceipt {
  hash: Hex;
  status: 'success' | 'reverted';
  blockNumber: bigint;
  from: Hex;
  to: Hex | null;
  gasUsed: bigint;
  events: DecodedEvent[];
}

export function decodeZyloEvents(receipt: Pick<TransactionReceipt, 'logs'>): DecodedEvent[] {
  const out: DecodedEvent[] = [];
  for (const log of receipt.logs) {
    for (const abi of KNOWN_ABIS) {
      try {
        const ev = decodeEventLog({ abi, data: log.data, topics: log.topics });
        out.push({ address: log.address, eventName: ev.eventName ?? 'unknown', args: (ev.args ?? {}) as Record<string, unknown> });
        break;
      } catch {
        /* not this ABI */
      }
    }
  }
  return out;
}

function toZyloReceipt(hash: Hex, receipt: TransactionReceipt): ZyloReceipt {
  return {
    hash,
    status: receipt.status,
    blockNumber: receipt.blockNumber,
    from: receipt.from,
    to: receipt.to,
    gasUsed: receipt.gasUsed,
    events: decodeZyloEvents(receipt),
  };
}

/** Waits for on-chain confirmation. Never report success before this resolves with status=success. */
export async function waitForZyloReceipt(client: PublicClient, hash: Hex, confirmations = 1): Promise<ZyloReceipt> {
  return toZyloReceipt(hash, await client.waitForTransactionReceipt({ hash, confirmations }));
}

/** Reads a receipt without waiting: null while the transaction is pending or unknown. */
export async function getZyloReceipt(client: PublicClient, hash: Hex): Promise<ZyloReceipt | null> {
  try {
    return toZyloReceipt(hash, await client.getTransactionReceipt({ hash }));
  } catch (e) {
    if (e instanceof TransactionReceiptNotFoundError) return null;
    throw e;
  }
}
