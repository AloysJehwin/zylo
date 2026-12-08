import { describe, expect, it } from 'vitest';
import { getAddress, zeroAddress, type Address, type PublicClient } from 'viem';
import { isLogRangeError, scanCheckInKeySet, watchCheckInKeyRegistrations } from '../src/checkinKey.ts';

const BOOKING = getAddress('0x2958d89658ae279f985513616e3189f96b968e8d');
const KEY = getAddress('0x1234567890123456789012345678901234567890');
const OTHER_KEY = getAddress('0x9999999999999999999999999999999999999999');
const ALICE = getAddress('0x3300000000000000000000000000000000004c38');
const MALLORY = getAddress('0x00000000000000000000000000000000000bad01');
const NOW = 1_800_000_000;

interface Reg {
  block: bigint;
  wallet: Address;
  key: Address;
  expiresAt: number;
}

/**
 * A pretend chain: CheckInKeySet logs, checkInKeyOf state and a head block. getLogs refuses
 * ranges wider than `limit` with the error public BSC endpoints give, and records each page.
 */
function fakeChain(o: { head: bigint; limit?: bigint; logs?: Reg[]; keys?: Record<Address, [Address, number]> }) {
  const state = { head: o.head, logs: o.logs ?? [], keys: o.keys ?? {}, pages: [] as [bigint, bigint][], failNext: 0, failAtPage: -1 };
  const client = {
    async getBlock() {
      return { number: state.head, timestamp: BigInt(NOW) };
    },
    async getLogs(p: { address: Address; args: { key: Address }; fromBlock: bigint; toBlock: bigint }) {
      if (state.failNext > 0 || state.pages.length === state.failAtPage) {
        state.failNext = Math.max(0, state.failNext - 1);
        state.failAtPage = -1;
        throw new Error('HTTP request failed. Details: fetch failed');
      }
      if (o.limit !== undefined && p.toBlock - p.fromBlock + 1n > o.limit) {
        throw Object.assign(new Error('RPC Request failed.'), { details: `exceed maximum block range: ${o.limit}` });
      }
      state.pages.push([p.fromBlock, p.toBlock]);
      return state.logs
        .filter((l) => l.block >= p.fromBlock && l.block <= p.toBlock && l.key === p.args.key)
        .map((l) => ({
          address: BOOKING,
          blockNumber: l.block,
          transactionHash: `0x${l.block.toString(16).padStart(64, '0')}`,
          args: { wallet: l.wallet, key: l.key, expiresAt: BigInt(l.expiresAt) },
        }));
    },
    async readContract(p: { functionName: string; args: [Address] }) {
      if (p.functionName !== 'checkInKeyOf') throw new Error(`unexpected read ${p.functionName}`);
      return state.keys[p.args[0]] ? [state.keys[p.args[0]]![0], BigInt(state.keys[p.args[0]]![1])] : [zeroAddress, 0n];
    },
  };
  return { client: client as unknown as PublicClient, state };
}

describe('scanCheckInKeySet', () => {
  it('pages through the range and finds only logs for this key', async () => {
    const { client, state } = fakeChain({
      head: 3_500n,
      logs: [
        { block: 2_700n, wallet: ALICE, key: KEY, expiresAt: NOW + 86_400 },
        { block: 2_800n, wallet: MALLORY, key: OTHER_KEY, expiresAt: NOW + 86_400 },
      ],
    });
    const scan = await scanCheckInKeySet(client, BOOKING, KEY, { fromBlock: 1_000n, toBlock: 3_500n, range: 1_000n });
    expect(state.pages).toEqual([
      [1_000n, 1_999n],
      [2_000n, 2_999n],
      [3_000n, 3_500n],
    ]);
    expect(scan.scannedTo).toBe(3_500n);
    expect(scan.registrations).toEqual([
      { wallet: ALICE, key: KEY, expiresAt: NOW + 86_400, blockNumber: 2_700n, transactionHash: `0x${(2_700).toString(16).padStart(64, '0')}` },
    ]);
  });

  it('halves the page when the RPC refuses the block range', async () => {
    const { client, state } = fakeChain({ head: 1_000n, limit: 300n, logs: [{ block: 999n, wallet: ALICE, key: KEY, expiresAt: NOW + 60 }] });
    const scan = await scanCheckInKeySet(client, BOOKING, KEY, { fromBlock: 1n, toBlock: 1_000n, range: 1_000n });
    expect(scan.range).toBe(250n);
    expect(state.pages.every(([a, b]) => b - a + 1n <= 300n)).toBe(true);
    expect(state.pages.at(-1)).toEqual([751n, 1_000n]);
    expect(scan.registrations.map((r) => r.wallet)).toEqual([ALICE]);
  });

  it('does not keep a page size shrunk by an endpoint that refuses logs at any size', async () => {
    const { client, state } = fakeChain({ head: 5_000n });
    let refuse = false;
    const getLogs = (client as unknown as { getLogs: (p: unknown) => Promise<unknown> }).getLogs;
    (client as unknown as { getLogs: (p: unknown) => Promise<unknown> }).getLogs = async (p) => {
      if (refuse) throw Object.assign(new Error('RPC Request failed.'), { details: 'limit exceeded', code: -32005 });
      if (state.pages.length === 2) refuse = true;
      return getLogs(p);
    };
    const scan = await scanCheckInKeySet(client, BOOKING, KEY, { fromBlock: 1n, toBlock: 5_000n, range: 1_000n });
    expect(scan.scannedTo).toBe(3_000n);
    expect(scan.range).toBe(1_000n);
  });

  it('stops after maxPages and reports how far it got', async () => {
    const { client } = fakeChain({ head: 10_000n });
    const scan = await scanCheckInKeySet(client, BOOKING, KEY, { fromBlock: 1n, toBlock: 10_000n, range: 1_000n, maxPages: 3 });
    expect(scan.scannedTo).toBe(3_000n);
  });

  it('throws other RPC errors when nothing was scanned, keeps progress when some was', async () => {
    const { client, state } = fakeChain({ head: 5_000n });
    state.failNext = 1;
    await expect(scanCheckInKeySet(client, BOOKING, KEY, { fromBlock: 1n, toBlock: 5_000n })).rejects.toThrow(/fetch failed/);
    state.failAtPage = 2;
    const scan = await scanCheckInKeySet(client, BOOKING, KEY, { fromBlock: 1n, toBlock: 5_000n });
    expect(scan.scannedTo).toBe(2_000n);
    expect(scan.range).toBe(1_000n);
  });
});

describe('isLogRangeError', () => {
  it('recognises range limits but not rate limits or network errors', () => {
    expect(isLogRangeError(new Error('block range too large'))).toBe(true);
    expect(isLogRangeError({ shortMessage: 'RPC Request failed.', cause: { details: 'query returned more than 10000 results' } })).toBe(true);
    expect(isLogRangeError(new Error('exceed maximum block range: 5000'))).toBe(true);
    expect(isLogRangeError(new Error('rate limit exceeded'))).toBe(false);
    expect(isLogRangeError(new Error('HTTP request failed. Status: 429 Too Many Requests'))).toBe(false);
    expect(isLogRangeError(new Error('HTTP request failed. Details: fetch failed'))).toBe(false);
  });
});

describe('watchCheckInKeyRegistrations', () => {
  it('finds the wallet that registered the key and still holds it', async () => {
    const { client, state } = fakeChain({ head: 100n });
    const w = watchCheckInKeyRegistrations(client, BOOKING, KEY, { fromBlock: 90n });
    expect(await w.poll()).toEqual([]);

    state.head = 104n;
    state.logs.push({ block: 103n, wallet: ALICE, key: KEY, expiresAt: NOW + 30 * 86_400 });
    state.keys[ALICE] = [KEY, NOW + 30 * 86_400];
    const found = await w.poll();
    expect(found.map((m) => m.wallet)).toEqual([ALICE]);
    expect(found[0]!.status).toMatchObject({ key: KEY, active: true, expiresAt: NOW + 30 * 86_400 });
  });

  it('never scans before the block the key was made', async () => {
    const { client, state } = fakeChain({ head: 50n, logs: [{ block: 10n, wallet: MALLORY, key: KEY, expiresAt: NOW + 60 }] });
    state.keys[MALLORY] = [KEY, NOW + 60];
    const w = watchCheckInKeyRegistrations(client, BOOKING, KEY, { fromBlock: 40n });
    expect(await w.poll()).toEqual([]);
    expect(state.pages.every(([a]) => a >= 40n)).toBe(true);
  });

  it('drops a wallet that replaced, revoked or let the key expire since its log', async () => {
    const { client, state } = fakeChain({
      head: 20n,
      logs: [
        { block: 11n, wallet: ALICE, key: KEY, expiresAt: NOW + 60 },
        { block: 12n, wallet: MALLORY, key: KEY, expiresAt: NOW + 60 },
      ],
      keys: { [ALICE]: [OTHER_KEY, NOW + 60] },
    });
    const w = watchCheckInKeyRegistrations(client, BOOKING, KEY, { fromBlock: 10n });
    expect(await w.poll()).toEqual([]); // Alice moved on, Mallory revoked

    state.keys[MALLORY] = [KEY, NOW - 1];
    expect(await w.poll()).toEqual([]); // expired

    state.keys[ALICE] = [KEY, NOW + 600];
    expect((await w.poll()).map((m) => m.wallet)).toEqual([ALICE]);
  });

  it('reports every wallet that holds the key, latest registration first', async () => {
    const { client } = fakeChain({
      head: 30n,
      logs: [
        { block: 21n, wallet: ALICE, key: KEY, expiresAt: NOW + 60 },
        { block: 25n, wallet: MALLORY, key: KEY, expiresAt: NOW + 60 },
      ],
      keys: { [ALICE]: [KEY, NOW + 60], [MALLORY]: [KEY, NOW + 60] },
    });
    const w = watchCheckInKeyRegistrations(client, BOOKING, KEY, { fromBlock: 20n });
    expect((await w.poll()).map((m) => m.wallet)).toEqual([MALLORY, ALICE]);
  });

  it('catches up a long gap over several polls, then rescans only a few recent blocks', async () => {
    const { client, state } = fakeChain({ head: 12_000n, limit: 1_000n, logs: [{ block: 11_500n, wallet: ALICE, key: KEY, expiresAt: NOW + 60 }] });
    state.keys[ALICE] = [KEY, NOW + 60];
    const w = watchCheckInKeyRegistrations(client, BOOKING, KEY, { fromBlock: 1n, maxPages: 5 });
    expect(await w.poll()).toEqual([]);
    expect(w.nextBlock).toBe(5_001n);
    expect(await w.poll()).toEqual([]);
    expect((await w.poll()).map((m) => m.wallet)).toEqual([ALICE]);
    expect(w.nextBlock).toBe(12_000n - 5n + 1n);

    state.pages = [];
    state.head = 12_002n;
    expect((await w.poll()).map((m) => m.wallet)).toEqual([ALICE]);
    expect(state.pages).toEqual([[11_996n, 12_002n]]);
  });

  it('survives an RPC error and picks up where it stopped', async () => {
    const { client, state } = fakeChain({ head: 10n, logs: [{ block: 5n, wallet: ALICE, key: KEY, expiresAt: NOW + 60 }], keys: { [ALICE]: [KEY, NOW + 60] } });
    const w = watchCheckInKeyRegistrations(client, BOOKING, KEY, { fromBlock: 1n });
    state.failNext = 1;
    await expect(w.poll()).rejects.toThrow(/fetch failed/);
    expect(w.nextBlock).toBe(1n);
    expect((await w.poll()).map((m) => m.wallet)).toEqual([ALICE]);
  });
});
