import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SRC = join(dirname(fileURLToPath(import.meta.url)), '../src');

/** Every SDK file reachable from src/browser.ts through relative imports. */
function reachable(entry: string): Map<string, string> {
  const seen = new Map<string, string>();
  const stack = [resolve(SRC, entry)];
  while (stack.length) {
    const file = stack.pop() as string;
    if (seen.has(file)) continue;
    const text = readFileSync(file, 'utf8');
    seen.set(file, text);
    for (const m of text.matchAll(/(?:import|export)\s[^'"]*?from\s+'(\.[^']+)'/g)) {
      stack.push(resolve(dirname(file), m[1] as string));
    }
  }
  return seen;
}

describe('@zylo/sdk/browser', () => {
  const files = reachable('browser.ts');

  it('includes the booking, check-in, intents and ABI modules', () => {
    const names = [...files.keys()].map((f) => f.slice(SRC.length + 1)).sort();
    expect(names).toEqual(
      expect.arrayContaining([
        'booking.ts',
        'checkin.ts',
        'checkinKey.ts',
        'rooms.ts',
        'signin.ts',
        'intents.ts',
        'networks.ts',
        'calls.ts',
        'receipts.ts',
        'generated/abis.ts',
      ]),
    );
    expect(names).not.toContain('baw.ts');
    expect(names).not.toContain('chains.ts');
    expect(names).not.toContain('deployments.ts');
  });

  it('pulls in no Node-only APIs', () => {
    for (const [file, text] of files) {
      const code = text.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
      expect({ file, nodeImport: /from\s+'node:|require\(/.test(code) }).toEqual({ file, nodeImport: false });
      expect({ file, env: /\bprocess\b|\bBuffer\b|__dirname|__filename|\brequire\b/.test(code) }).toEqual({ file, env: false });
      // React Native has no Node globals or fs: also forbid dynamic imports and global lookups of them
      expect({ file, dynamic: /\bimport\(|globalThis\.(process|Buffer|require)|\bfs\b\./.test(code) }).toEqual({ file, dynamic: false });
      for (const m of code.matchAll(/from\s+'([^.'][^']*)'/g)) {
        expect(['viem', 'viem/chains', 'viem/accounts']).toContain(m[1]);
      }
    }
  });

  it('loads and exposes the main helpers', async () => {
    const mod = await import('../src/browser.ts');
    for (const name of ['getEvent', 'listEvents', 'prepareBook', 'simulateBook', 'decodeBookingError', 'encodeCheckInProof', 'decodeChallenge', 'verifyCheckInProof', 'networkConfig', 'parseDeployment', 'zyloBookingAbi']) {
      expect(typeof (mod as Record<string, unknown>)[name]).not.toBe('undefined');
    }
  });

  it('exposes the v0.3 helpers the console and the guest app use', async () => {
    const mod = (await import('../src/browser.ts')) as Record<string, unknown>;
    const v03 = [
      // settlement
      'computeSettlesAt',
      'getSettlesAt',
      'settlementPolicy',
      // rooms
      'getRoom',
      'listRooms',
      'roomsOf',
      'openRoomOf',
      'getMemberState',
      'canDissolve',
      'getRoomHeldSeats',
      'roomsAddressOf',
      'validateRoomOpen',
      'prepareOpenRoom',
      'prepareJoinRoom',
      'prepareLeaveRoom',
      'prepareDissolveRoom',
      'prepareClaimRoomRefund',
      'simulateOpenRoom',
      'roomActions',
      'roomRisks',
      'roomCountdown',
      'roomWaitingFor',
      'roomLink',
      'parseRoomLink',
      'roomInviteText',
      'roomIdFromEvents',
      // phone check-in key
      'checkInKeyFromEntropy',
      'checkInKeyAddress',
      'validateCheckInKey',
      'getCheckInKey',
      'isPhoneLinked',
      'prepareSetCheckInKey',
      'prepareRevokeCheckInKey',
      'checkInKeyRisks',
      'signKeyCheckIn',
      'encodeKeyCheckInProof',
      'decodeKeyCheckInProof',
      'verifyKeyCheckInProof',
      'prepareRedeemWithCheckInKey',
      'decodeVenueProof',
      'verifyVenueProof',
      'prepareRedeemFromVenueProof',
      // console sign-in
      'newSignInCode',
      'signInNonceFromCode',
      'buildSignIn',
      'signInTypedData',
      'signInEip712Json',
      'signInFromWalletSignature',
      'encodeSignIn',
      'decodeSignIn',
      'verifySignIn',
      'getConsoleRoles',
      'normalizeSignature',
    ];
    const missing = v03.filter((name) => typeof mod[name] !== 'function');
    expect(missing).toEqual([]);
    expect(mod.zyloRoomsAbi).toBeDefined();
  });

  it('builds a phone key and a key check-in proof with no Node globals', async () => {
    const mod = await import('../src/browser.ts');
    const entropy = new Uint8Array(32).map((_, i) => i + 1);
    const { privateKey, address } = mod.checkInKeyFromEntropy(entropy);
    const booking = '0xa513E6E4b8f2a923D98304ec87F64353C4D5C853';
    const proof = await mod.signKeyCheckIn(privateKey, {
      chainId: 31337,
      booking,
      eventId: 1n,
      ticketId: 7n,
      challenge: `0x${'ab'.repeat(32)}`,
      holder: '0x70997970C51812dc3A010C7d01b50e0d17dc79C8',
      nowSeconds: 1_900_000_000,
    });
    expect(proof.key).toBe(address);
    const text = mod.encodeKeyCheckInProof(proof);
    expect(mod.decodeVenueProof(text).kind).toBe('key');
    const res = await mod.verifyKeyCheckInProofOffchain(mod.decodeKeyCheckInProof(text), { chainId: 31337, booking, nowSeconds: 1_900_000_000 });
    expect(res.ok).toBe(true);
  });
});
