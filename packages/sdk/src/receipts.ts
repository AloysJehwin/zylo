/** Receipt decoding for Zylo contracts. Browser-safe (viem only). */
import { decodeEventLog, erc20Abi, getAddress, TransactionReceiptNotFoundError, zeroAddress, type Abi, type Address, type Hex, type PublicClient, type TransactionReceipt } from 'viem';
import { agentIdProbeAbi, operatorRegistryAbi, zyloBookingAbi, zyloRoomsAbi } from './generated/abis.ts';

const KNOWN_ABIS: Abi[] = [zyloBookingAbi as Abi, zyloRoomsAbi as Abi, operatorRegistryAbi as Abi, agentIdProbeAbi as Abi];

export interface DecodedEvent {
  address: Hex;
  eventName: string;
  /**
   * The decoded log arguments. RoomLeft and RoomRefunded logs do not name their coin: for them
   * `paymentToken` is added from the ERC-20 Transfer of the refund in the same transaction
   * (address(0) when the share was BNB).
   */
  args: Record<string, unknown>;
}

interface Erc20Transfer {
  token: Address;
  from: Address;
  to: Address;
  value: bigint;
}

function erc20Transfers(logs: TransactionReceipt['logs']): Erc20Transfer[] {
  const out: Erc20Transfer[] = [];
  for (const log of logs) {
    if (log.topics.length !== 3) continue;
    try {
      const ev = decodeEventLog({ abi: erc20Abi, eventName: 'Transfer', data: log.data, topics: log.topics });
      out.push({ token: getAddress(log.address), from: ev.args.from, to: ev.args.to, value: ev.args.value });
    } catch {
      /* not an ERC-20 Transfer */
    }
  }
  return out;
}

/** Adds the refund coin to room refund logs (see DecodedEvent.args). */
function withRoomRefundCoins(events: DecodedEvent[], transfers: readonly Erc20Transfer[]): DecodedEvent[] {
  return events.map((ev) => {
    if (ev.eventName !== 'RoomLeft' && ev.eventName !== 'RoomRefunded') return ev;
    const member = ev.args.member;
    const amount = ev.eventName === 'RoomLeft' ? ev.args.refund : ev.args.amount;
    if (typeof member !== 'string' || typeof amount !== 'bigint') return ev;
    const hit = transfers.find(
      (t) => t.from.toLowerCase() === ev.address.toLowerCase() && t.to.toLowerCase() === member.toLowerCase() && t.value === amount,
    );
    return { ...ev, args: { ...ev.args, paymentToken: hit ? hit.token : zeroAddress } };
  });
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
  return withRoomRefundCoins(out, erc20Transfers(receipt.logs));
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
