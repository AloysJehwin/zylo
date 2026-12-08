import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  assertDevModeActive,
  BawError,
  bawRead,
  bawWalletAddress,
  executeContractCall,
  previewContractCall,
  summarizeRisks,
  type ContractCallPreview,
  type WalletSettings,
} from '../src/baw.ts';
import { bawPreviewArgs, bawPreviewCommand, type PreparedCall } from '../src/calls.ts';

const FAKE = join(fileURLToPath(new URL('.', import.meta.url)), 'fixtures/fake-baw.mjs');
const call: PreparedCall = {
  chainId: 56,
  bawChainId: '56',
  to: '0x2222222222222222222222222222222222222222',
  data: '0xdeadbeef',
  value: 0n,
  summary: 'test',
};
const from = '0x3300d14b39a2181476987DaEFa5C8ce181Dd4c38';

beforeAll(() => {
  process.env.BAW_BIN = FAKE;
});
afterEach(() => {
  delete process.env.FAKE_BAW_MODE;
});

describe('baw bridge', () => {
  it('parses successful JSON', async () => {
    expect(await bawRead.status()).toEqual({ status: 'CONNECTED' });
  });

  it('finds the BSC address and checksums it', async () => {
    expect(await bawWalletAddress('56')).toBe(from);
  });

  it('surfaces CLI errors verbatim as BawError', async () => {
    process.env.FAKE_BAW_MODE = 'devmode-off';
    const err = await previewContractCall(call, from).catch((e) => e);
    expect(err).toBeInstanceOf(BawError);
    expect(err.code).toBe(351802);
    expect(err.errorName).toBe('AGENT_DEV_MODE_EXPIRED');
    expect(err.message).toBe('Developer mode has expired');
  });

  it('reports non-JSON output instead of guessing', async () => {
    process.env.FAKE_BAW_MODE = 'garbage';
    await expect(bawRead.status()).rejects.toThrow(/non-JSON/);
  });

  it('passes exactly the preview arguments the official skill documents', async () => {
    const preview = (await previewContractCall(call, from)) as ContractCallPreview & { echoedArgs: string[] };
    expect(preview.echoedArgs).toEqual(['contract-call', 'preview', '--binanceChainId', '56', '--from', from, '--to', call.to, '--value', '0', '--inputData', '0xdeadbeef']);
    expect(summarizeRisks(preview.risks)).toEqual(['CAUTION: New contract — First interaction']);
  });

  it('refuses to execute without explicit confirmation', async () => {
    const preview = await previewContractCall(call, from);
    // @ts-expect-error confirmation is mandatory
    expect(() => executeContractCall(preview)).toThrow(/confirmation/);
    // @ts-expect-error must be literally true
    expect(() => executeContractCall(preview, { userConfirmed: false })).toThrow(/confirmation/);
    const res = await executeContractCall(preview, { userConfirmed: true });
    expect(res.status).toBe('BROADCASTED');
  });

  it('refuses to execute an intercepted preview', () => {
    const intercepted = { requestId: '' } as ContractCallPreview;
    expect(() => executeContractCall(intercepted, { userConfirmed: true })).toThrow(/requestId/);
  });

  it('reports a missing baw binary with install instructions', async () => {
    process.env.BAW_BIN = '/nonexistent/baw';
    await expect(bawRead.status()).rejects.toThrow(/npm install -g @binance\/agentic-wallet/);
    process.env.BAW_BIN = FAKE;
  });
});

describe('preview args', () => {
  it('rejects chains the Agentic Wallet does not support', () => {
    expect(() => bawPreviewArgs({ ...call, chainId: 97, bawChainId: null }, from)).toThrow(/mainnet only/);
  });

  it('renders a copyable command', () => {
    expect(bawPreviewCommand(call, from)).toBe(
      `baw contract-call preview --binanceChainId 56 --from ${from} --to ${call.to} --value 0 --inputData 0xdeadbeef --json`,
    );
  });
});

describe('assertDevModeActive', () => {
  const base = { devMode: { enabled: true, expiresAt: '2026-12-14T11:40:36+05:30', dailyLimit: 1000, balanceExceeded: false } } as WalletSettings;
  it('passes when enabled and unexpired', () => {
    expect(() => assertDevModeActive(base, Date.parse('2026-12-08T00:00:00Z'))).not.toThrow();
  });
  it('fails when expired, including unix-seconds expiries', () => {
    expect(() => assertDevModeActive(base, Date.parse('2026-12-15T00:00:00Z'))).toThrow(/Developer Mode/);
    const secs = { devMode: { ...base.devMode, expiresAt: 1_700_000_000 } } as WalletSettings;
    expect(() => assertDevModeActive(secs, Date.parse('2026-12-08T00:00:00Z'))).toThrow(/Developer Mode/);
  });
  it('fails when disabled', () => {
    expect(() => assertDevModeActive({ devMode: { ...base.devMode, enabled: false } } as WalletSettings)).toThrow();
  });
});

describe('baw sign-message (EIP-712 check-in)', () => {
  it('previews with exactly the documented arguments and only executes with confirmation', async () => {
    const { privateKeyToAccount } = await import('viem/accounts');
    const { parseSignature } = await import('viem');
    const { bookingDomain, buildCheckInIntent, checkInTypedData, encodeCheckInProof, proofFromSignedIntent, decodeCheckInProof } = await import('../src/checkin.ts');
    const { bawSignMessageArg, normalizeAndVerify } = await import('../src/intents.ts');
    const { previewSignTypedData, executeSignMessage } = await import('../src/baw.ts');

    const holder = privateKeyToAccount('0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d');
    const booking = '0xa513E6E4b8f2a923D98304ec87F64353C4D5C853';
    const ch = `0x${'0f'.repeat(32)}` as const;
    const domain = bookingDomain(56, booking);
    const intent = buildCheckInIntent({ signer: holder.address, eventId: 3n, ticketId: 12n, challenge: ch });
    const arg = bawSignMessageArg(domain, intent);

    const preview = (await previewSignTypedData('56', arg)) as Awaited<ReturnType<typeof previewSignTypedData>> & { echoedArgs: string[] };
    expect(preview.echoedArgs).toEqual(['sign-message', 'preview', '--binanceChainId', '56', '--signType', 'EIP712', '--message', arg]);
    expect(JSON.parse(preview.parsedMessage.message).params[1].message.action).toBe('CHECK_IN');
    // @ts-expect-error confirmation is mandatory
    expect(() => executeSignMessage(preview)).toThrow(/confirmation/);

    const { r, s, yParity } = parseSignature(await holder.signTypedData(checkInTypedData(domain, intent)));
    process.env.FAKE_BAW_SIGNATURE = `${r.slice(2)}${s.slice(2)}`; // baw style: no 0x, r||s only
    process.env.FAKE_BAW_RECOVERY = `0${yParity}`;
    try {
      const res = await executeSignMessage(preview, { userConfirmed: true });
      expect(res.status).toBe('COMPLETED');
      const { signature } = await normalizeAndVerify(domain, intent, { signature: res.signature as string, signatureRecovery: res.signatureRecovery });
      const text = encodeCheckInProof(proofFromSignedIntent({ chainId: 56, booking, eventId: 3n, ticketId: 12n, challenge: ch, intent, signature }));
      expect(decodeCheckInProof(text).signer).toBe(holder.address);
    } finally {
      delete process.env.FAKE_BAW_SIGNATURE;
      delete process.env.FAKE_BAW_RECOVERY;
    }
  });

  it('reports a pending approval instead of a signature', async () => {
    const { previewSignTypedData, executeSignMessage } = await import('../src/baw.ts');
    process.env.FAKE_BAW_MODE = 'sign-pending';
    const preview = await previewSignTypedData('56', '{}');
    const res = await executeSignMessage(preview, { userConfirmed: true });
    expect(res.status).toBe('PENDING_CONFIRMATION');
    expect(res.signature).toBeNull();
  });
});
