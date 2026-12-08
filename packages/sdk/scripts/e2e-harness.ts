/**
 * Shared pieces of the local end-to-end run (e2e-local.ts, e2e-v03.ts): well-known anvil test
 * accounts (never hold real funds), the step counter and a harness that sends exactly the
 * SDK-prepared calls, the way the user's wallet would after confirmation.
 */
import { createTestClient, createWalletClient, http, type Address, type WalletClient } from 'viem';
import { privateKeyToAccount, type PrivateKeyAccount } from 'viem/accounts';
import { simulateCall, waitForZyloReceipt, type getNetwork, type PreparedCall, type publicClientFor, type ZyloReceipt } from '../src/index.ts';

export const PORT = 8547;
export const RPC = `http://127.0.0.1:${PORT}`;

// Well-known public anvil test keys (never hold real funds).
export const DEPLOYER_PK = '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80';
export const ORGANIZER = privateKeyToAccount(DEPLOYER_PK); // #0: deployer, registry owner, organizer
export const HOLDER = privateKeyToAccount('0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d'); // #1
export const HOLDER_B = privateKeyToAccount('0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a'); // #2
export const HOLDER_C = privateKeyToAccount('0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6'); // #3
export const HOLDER_D = privateKeyToAccount('0x47e179ec197488593b187f80a00eb0da91f1b9d0b13f8733639f19c30a34926a'); // #4
export const ORDINARY = privateKeyToAccount('0x8b3a350cf5c34c9194ca85829a2df0ec3153be0318b5e2d3348e872092edffba'); // #5
export const SCANNER = privateKeyToAccount('0x92db14e403b83dfe3df233f83dfa3a0d7096f21ca9b0d6d6b8d88b2b4ec1564e'); // #6
export const HOLDER_E = privateKeyToAccount('0x4bbbf85ce3377467afe5d46f804f221813b2bb87f24d81f60f1fcdbf7cbf4356'); // #7
export const HOLDER_F = privateKeyToAccount('0xdbda1821b80551c9d65939329250298aa3472ba22feea921c0cf5d620ea67b97'); // #8
export const MOCK_HOLDERS = [HOLDER, HOLDER_B, HOLDER_C, HOLDER_D, HOLDER_E, HOLDER_F];

let step = 0;
export const steps = () => step;
export const ok = (msg: string) => console.log(`  ✔ ${++step}. ${msg}`);
export function check(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(`FAILED: ${msg}`);
  ok(msg);
}

export type Cfg = ReturnType<typeof getNetwork>;
export type Client = ReturnType<typeof publicClientFor>;

export interface Harness {
  walletOf: (a: PrivateKeyAccount) => WalletClient;
  send: (from: PrivateKeyAccount, c: PreparedCall) => Promise<ZyloReceipt>;
  sendUnchecked: (from: PrivateKeyAccount, c: PreparedCall) => Promise<ZyloReceipt>;
  rejectedWith: (from: Address, c: PreparedCall, name: string) => Promise<string | null>;
  travel: (seconds: number) => Promise<void>;
  nextBlockAt: (timestamp: number) => Promise<void>;
}

export function makeHarness(cfg: Cfg, client: Client): Harness {
  const testClient = createTestClient({ mode: 'anvil', chain: cfg.chain, transport: http(RPC) });
  const wallets = new Map<Address, WalletClient>();
  const walletOf = (a: PrivateKeyAccount): WalletClient => {
    let w = wallets.get(a.address);
    if (!w) wallets.set(a.address, (w = createWalletClient({ account: a, chain: cfg.chain, transport: http(RPC) })));
    return w;
  };
  /** What the user's wallet does after confirmation: pre-flight, then send exactly the prepared call. */
  const send = async (from: PrivateKeyAccount, c: PreparedCall): Promise<ZyloReceipt> => {
    const pre = await simulateCall(client, c, from.address);
    if (!pre.ok) throw new Error(`preflight failed for ${c.summary}: ${pre.error?.name} ${pre.error?.message}`);
    const h = await walletOf(from).sendTransaction({ account: from, chain: cfg.chain, to: c.to, data: c.data, value: c.value });
    const rc = await waitForZyloReceipt(client, h);
    if (rc.status !== 'success') throw new Error(`transaction reverted: ${c.summary}`);
    return rc;
  };
  /** Sends without a pre-flight (fixed gas) and returns the mined receipt, success or not. */
  const sendUnchecked = async (from: PrivateKeyAccount, c: PreparedCall): Promise<ZyloReceipt> => {
    const h = await walletOf(from).sendTransaction({ account: from, chain: cfg.chain, to: c.to, data: c.data, value: c.value, gas: 1_000_000n });
    return waitForZyloReceipt(client, h);
  };
  /** The decoded error message when the pre-flight fails with exactly `name`, else null. */
  const rejectedWith = async (from: Address, c: PreparedCall, name: string) => {
    const res = await simulateCall(client, c, from);
    return !res.ok && res.error?.name === name ? res.error.message : null;
  };
  const travel = async (seconds: number) => {
    await testClient.increaseTime({ seconds });
    await testClient.mine({ blocks: 1 });
  };
  /** The next mined block (e.g. the next transaction) gets exactly this timestamp. */
  const nextBlockAt = (timestamp: number) => testClient.setNextBlockTimestamp({ timestamp: BigInt(timestamp) });
  return { walletOf, send, sendUnchecked, rejectedWith, travel, nextBlockAt };
}
