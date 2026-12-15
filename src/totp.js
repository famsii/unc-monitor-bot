import crypto from 'node:crypto';

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function normalizeTotpSecret(rawSecret) {
  return String(rawSecret || '')
    .replace(/[\s-]+/g, '')
    .replace(/=+$/g, '')
    .toUpperCase();
}

export function decodeBase32(rawSecret) {
  const cleaned = normalizeTotpSecret(rawSecret);
  if (!cleaned) {
    throw new Error('La clave TOTP (GOOGLE_TOTP_SECRET) está vacía.');
  }

  let bits = 0;
  let value = 0;
  const bytes = [];

  for (const ch of cleaned) {
    const idx = BASE32_ALPHABET.indexOf(ch);
    if (idx === -1) {
      throw new Error(`Carácter Base32 inválido "${ch}" en GOOGLE_TOTP_SECRET.`);
    }
    value = (value << 5) | idx;
    bits += 5;

    if (bits >= 8) {
      bits -= 8;
      bytes.push((value >>> bits) & 0xff);
    }
  }

  if (bytes.length === 0) {
    throw new Error('GOOGLE_TOTP_SECRET demasiado corto.');
  }

  return Buffer.from(bytes);
}

export function generateTotp(rawSecret, { timestampMs = Date.now(), period = 30, digits = 6 } = {}) {
  const key = decodeBase32(rawSecret);
  const epochSec = Math.floor(timestampMs / 1000);
  const counter = Math.floor(epochSec / period);
  const remainingSec = period - (epochSec % period);

  const counterBuf = Buffer.alloc(8);
  counterBuf.writeUInt32BE(Math.floor(counter / 0x100000000), 0);
  counterBuf.writeUInt32BE(counter >>> 0, 4);

  const hmac = crypto.createHmac('sha1', key).update(counterBuf).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const binary =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);

  const mod = 10 ** digits;
  const code = String(binary % mod).padStart(digits, '0');
  return { code, remainingSec, period };
}

export async function generateFreshTotp(rawSecret, { minRemainingSec = 4, period = 30, digits = 6 } = {}) {
  let result = generateTotp(rawSecret, { period, digits });
  if (result.remainingSec <= minRemainingSec) {
    await new Promise((resolve) => setTimeout(resolve, (result.remainingSec + 1) * 1000));
    result = generateTotp(rawSecret, { period, digits });
  }
  return result;
}
