/**
 * Runtime gaps between Hermes (React Native) and what viem / @noble expect from a browser.
 * Loaded first from index.ts. Each polyfill only fills a missing global.
 */
import { getRandomValues } from 'expo-crypto';

type CryptoLike = { getRandomValues<T extends ArrayBufferView | null>(array: T): T };
const g = globalThis as unknown as { crypto?: Partial<CryptoLike>; TextDecoder?: unknown };

// viem and @noble read randomness from globalThis.crypto.getRandomValues (nonces, challenges).
// expo-crypto uses the platform's secure random generator.
if (!g.crypto) g.crypto = {};
if (typeof g.crypto.getRandomValues !== 'function') {
  g.crypto.getRandomValues = ((array: ArrayBufferView | null) => {
    if (array) getRandomValues(array as unknown as Uint8Array);
    return array;
  }) as CryptoLike['getRandomValues'];
}

// Hermes ships TextEncoder; some versions lack TextDecoder. Minimal UTF-8 decoder (with `fatal`).
if (typeof g.TextDecoder !== 'function') {
  class Utf8Decoder {
    readonly encoding = 'utf-8';
    readonly fatal: boolean;
    constructor(label = 'utf-8', options: { fatal?: boolean } = {}) {
      if (!/^utf-?8$/i.test(label)) throw new RangeError(`TextDecoder: unsupported encoding ${label}`);
      this.fatal = Boolean(options.fatal);
    }
    decode(input?: ArrayBufferView | ArrayBuffer): string {
      if (!input) return '';
      const bytes =
        input instanceof ArrayBuffer ? new Uint8Array(input) : new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
      let out = '';
      for (let i = 0; i < bytes.length; ) {
        const b0 = bytes[i]!;
        let cp = -1;
        let need = 0;
        if (b0 < 0x80) (cp = b0), (need = 0);
        else if (b0 >= 0xc2 && b0 < 0xe0) (cp = b0 & 0x1f), (need = 1);
        else if (b0 >= 0xe0 && b0 < 0xf0) (cp = b0 & 0x0f), (need = 2);
        else if (b0 >= 0xf0 && b0 < 0xf5) (cp = b0 & 0x07), (need = 3);
        let ok = cp >= 0;
        for (let k = 1; ok && k <= need; k++) {
          const b = bytes[i + k];
          if (b === undefined || (b & 0xc0) !== 0x80) ok = false;
          else cp = (cp << 6) | (b & 0x3f);
        }
        if (ok && (cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff))) ok = false;
        if (!ok) {
          if (this.fatal) throw new TypeError('The encoded data was not valid utf-8');
          out += '�';
          i += 1;
          continue;
        }
        out += String.fromCodePoint(cp);
        i += need + 1;
      }
      return out;
    }
  }
  g.TextDecoder = Utf8Decoder;
}
