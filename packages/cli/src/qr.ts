/** Terminal QR codes for check-in codes (optional: falls back to text only). */
export async function terminalQr(text: string): Promise<string | null> {
  try {
    const mod = (await import('qrcode')) as typeof import('qrcode') & { default?: typeof import('qrcode') };
    const qr = mod.default ?? mod;
    return await qr.toString(text, { type: 'terminal', small: true, errorCorrectionLevel: 'L' });
  } catch {
    return null;
  }
}

export async function printCode(label: string, text: string, withQr: boolean) {
  if (withQr) {
    const qr = await terminalQr(text);
    if (qr) console.log(qr);
  }
  console.log(`${label}:\n${text}\n`);
}
