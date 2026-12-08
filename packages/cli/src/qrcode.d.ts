// Minimal typing for the one `qrcode` function the CLI uses (avoids an extra @types dependency).
declare module 'qrcode' {
  export function toString(
    text: string,
    options?: { type?: 'terminal' | 'utf8' | 'svg'; small?: boolean; errorCorrectionLevel?: 'L' | 'M' | 'Q' | 'H' },
  ): Promise<string>;
}
