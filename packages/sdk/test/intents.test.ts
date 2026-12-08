import { describe, expect, it } from 'vitest';
import { privateKeyToAccount } from 'viem/accounts';
import { parseSignature, recoverAddress, type Hex } from 'viem';
import {
  actionIntentDigest,
  actionIntentTypedData,
  bawSignMessageArg,
  buildActionIntent,
  idOf,
  normalizeAndVerify,
  normalizeSignature,
  parseEip712Json,
  probeDomain,
  toEip712Json,
  verifyActionIntentOffchain,
} from '../src/intents.ts';

const account = privateKeyToAccount('0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d');
const domain = probeDomain(56, '0x1111111111111111111111111111111111111111');
const N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;

async function signedIntent() {
  const intent = buildActionIntent({ signer: account.address, action: 'PROBE', scope: 'event:demo', payload: 'ticket:1', nowSeconds: 1_800_000_000 });
  const sig = await account.signTypedData(actionIntentTypedData(domain, intent));
  return { intent, sig };
}

describe('buildActionIntent', () => {
  it('hashes labels to bytes32 and sets the deadline from ttl', () => {
    const i = buildActionIntent({ signer: account.address, action: 'CHECK_IN', scope: 'event:1', payload: 'ticket:9', ttlSeconds: 60, nowSeconds: 100 });
    expect(i.scope).toBe(idOf('event:1'));
    expect(i.payloadHash).toBe(idOf('ticket:9'));
    expect(i.deadline).toBe(160n);
    expect(i.nonce).toBeGreaterThan(0n);
  });

  it('passes through existing bytes32 ids', () => {
    const id = idOf('x');
    expect(idOf(id)).toBe(id);
  });

  it('rejects odd action names and absurd ttls', () => {
    expect(() => buildActionIntent({ signer: account.address, action: 'check in', scope: 'a', payload: 'b' })).toThrow();
    expect(() => buildActionIntent({ signer: account.address, action: 'PROBE', scope: 'a', payload: 'b', ttlSeconds: 0 })).toThrow();
  });
});

describe('normalizeSignature', () => {
  it('rebuilds baw-style output (r||s without 0x + separate recovery) into a valid 65-byte signature', async () => {
    const { intent, sig } = await signedIntent();
    const { r, s, yParity } = parseSignature(sig);
    const bawStyle = { signature: `${r.slice(2)}${s.slice(2)}`, signatureRecovery: `0${yParity}` };
    const normalized = normalizeSignature(bawStyle);
    expect(normalized).toHaveLength(132);
    expect(await recoverAddress({ hash: actionIntentDigest(domain, intent), signature: normalized })).toBe(account.address);
  });

  it('accepts v as 0/1 inside a 65-byte signature', async () => {
    const { intent, sig } = await signedIntent();
    const v = Number.parseInt(sig.slice(130), 16);
    const zeroBased = `${sig.slice(0, 130)}0${v - 27}`;
    expect(normalizeSignature({ signature: zeroBased })).toBe(sig);
    expect(await verifyActionIntentOffchain(domain, intent, normalizeSignature({ signature: zeroBased }))).toBe(true);
  });

  it('flips high-s signatures to low-s (OpenZeppelin ECDSA rejects high-s)', async () => {
    const { intent, sig } = await signedIntent();
    const { r, s, yParity } = parseSignature(sig);
    const highS = (N - BigInt(s)).toString(16).padStart(64, '0');
    const malleable = `${r}${highS}${(yParity === 0 ? 28 : 27).toString(16)}`;
    const fixed = normalizeSignature({ signature: malleable });
    expect(fixed).toBe(sig);
    expect(await recoverAddress({ hash: actionIntentDigest(domain, intent), signature: fixed })).toBe(account.address);
  });

  it('decodes EIP-2098 compact signatures when no recovery is given', async () => {
    const { sig } = await signedIntent();
    const { r, s, yParity } = parseSignature(sig);
    const yParityAndS = (BigInt(yParity) << 255n) | BigInt(s);
    const compact = `${r}${yParityAndS.toString(16).padStart(64, '0')}`;
    expect(normalizeSignature({ signature: compact })).toBe(sig);
  });

  it('rejects malformed input', () => {
    expect(() => normalizeSignature({ signature: 'zz' })).toThrow();
    expect(() => normalizeSignature({ signature: '0x1234' })).toThrow(/length/);
  });

  it('normalizeAndVerify recovers the signer, trying the other parity if the documented one is wrong', async () => {
    const { intent, sig } = await signedIntent();
    const { r, s, yParity } = parseSignature(sig);
    const wrongParity = { signature: `${r.slice(2)}${s.slice(2)}`, signatureRecovery: yParity === 0 ? '01' : '00' };
    const res = await normalizeAndVerify(domain, intent, wrongParity);
    expect(res.recovered).toBe(account.address);
    expect(res.flippedParity).toBe(true);
    expect(res.signature).toBe(sig);
  });

  it('normalizeAndVerify throws for a signature by someone else', async () => {
    const { intent } = await signedIntent();
    const other = privateKeyToAccount('0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a');
    const sig = await other.signTypedData(actionIntentTypedData(domain, intent));
    await expect(normalizeAndVerify(domain, intent, { signature: sig })).rejects.toThrow(/does not recover/);
  });
});

describe('baw sign-message payload', () => {
  it('is an eth_signTypedData_v4 request whose first param is the signer and that round-trips', async () => {
    const { intent } = await signedIntent();
    const arg = JSON.parse(bawSignMessageArg(domain, intent));
    expect(arg.method).toBe('eth_signTypedData_v4');
    expect(arg.params[0]).toBe(account.address);
    expect(arg.params[1].types.EIP712Domain).toHaveLength(4);
    expect(typeof arg.params[1].message.nonce).toBe('string');
    const back = parseEip712Json(arg.params[1]);
    expect(back.intent).toEqual(intent);
    expect(back.domain).toEqual(domain);
    expect(actionIntentDigest(back.domain, back.intent)).toBe(actionIntentDigest(domain, intent));
  });

  it('toEip712Json digest equals viem typed-data digest', async () => {
    const { intent, sig } = await signedIntent();
    const json = toEip712Json(domain, intent);
    const { domain: d, intent: i } = parseEip712Json(json);
    expect(await recoverAddress({ hash: actionIntentDigest(d, i), signature: sig as Hex })).toBe(account.address);
  });
});
