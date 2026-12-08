import type { Hex } from 'viem';
import { encodeSignIn, signInEip712Json, verifySignIn, type SignedSignIn, type SignInMessage } from './sdk.ts';

/**
 * Console sign-in (docs/PHONE_AND_SIGNIN.md §2) on top of the SDK's sign-in module. No accounts,
 * no server: the wallet signs an EIP-712 SignIn over a one-time code made in this browser, and
 * this browser checks it. Sign-in only gates the UI; every write still goes through the wallet.
 */
export { buildSignIn, encodeSignIn, MAX_SIGNIN_TTL_SECONDS, newSignInCode, SIGNIN_PREFIX, signInTypedData } from './sdk.ts';
export type { SignedSignIn, SignInMessage } from './sdk.ts';

/** How long a one-time code shown by the console stays usable. */
export const NONCE_TTL_SECONDS = 15 * 60;

/** The typed data as eth_signTypedData_v4 JSON (for `cast rpc` on the dev chain). */
export function signInTypedDataJson(chainId: number, m: SignInMessage): string {
  return JSON.stringify(signInEip712Json(chainId, m));
}

export interface SignInCheck {
  id: string;
  label: string;
  ok: boolean;
  detail: string;
}

export interface ConsoleSignIn {
  ok: boolean;
  checks: SignInCheck[];
  signIn: SignedSignIn | null;
}

const LABEL: Record<string, string> = {
  decode: 'Sign-in text',
  chain: 'Network',
  nonce: 'One-time code',
  issued: 'Issued',
  'not-expired': 'Expiry',
  'max-12h': 'Session length',
  signature: 'Signature',
};

/**
 * Verifies a `zylo-signin:` text (or a signature made in this page) with the SDK, in console
 * wording, and adds the code's own 15-minute lifetime. The role check is the caller's.
 */
export async function verifyConsoleSignIn(
  input: string | SignedSignIn,
  expect: { chainId: number; nonce: Hex; codeExpiresAt: number; now: number },
): Promise<ConsoleSignIn> {
  const text = typeof input === 'string' ? input : encodeSignIn(input);
  const v = await verifySignIn(text, { expectedNonce: expect.nonce, chainId: expect.chainId, now: expect.now });
  const s = v.signIn;
  const codeLive = expect.now <= expect.codeExpiresAt;
  const checks = v.checks.map((c): SignInCheck => {
    const label = LABEL[c.id] ?? c.id;
    switch (c.id) {
      case 'decode':
        return { id: c.id, label, ok: false, detail: 'This is not a complete Zylo sign-in text. Copy it again in full.' };
      case 'chain':
        return { id: c.id, label, ok: c.ok, detail: c.ok ? `Chain ${expect.chainId}` : `Signed for chain ${s?.chainId}; this console reads chain ${expect.chainId}.` };
      case 'nonce':
        return {
          id: c.id,
          label,
          ok: c.ok && codeLive,
          detail: !c.ok ? 'Signed for a different code. Sign the code shown on this screen.' : codeLive ? 'Matches the code on this screen' : 'This code has expired. Get a new code and sign again.',
        };
      case 'issued':
        return { id: c.id, label, ok: c.ok, detail: c.ok ? 'Signed just now' : 'Signed with a clock far in the future.' };
      case 'not-expired':
        return { id: c.id, label, ok: c.ok, detail: c.ok ? 'Not expired' : 'This sign-in has already expired.' };
      case 'max-12h':
        return { id: c.id, label, ok: c.ok, detail: c.ok ? 'Within the 12-hour limit' : 'A console session may last at most 12 hours.' };
      case 'signature':
        return { id: c.id, label, ok: c.ok, detail: c.ok ? 'Signed by this wallet' : 'The signature was not made by the wallet it names.' };
      default:
        return { id: c.id, label, ok: c.ok, detail: c.detail };
    }
  });
  const ok = checks.every((c) => c.ok);
  return { ok, checks, signIn: v.ok ? s : null };
}
