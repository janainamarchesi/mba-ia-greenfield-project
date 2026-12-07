import { randomBytes } from 'crypto';

const BASE62_ALPHABET =
  '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
export const PUBLIC_ID_LENGTH = 11;

function toBase62(bytes: Buffer): string {
  let value = 0n;
  for (const byte of bytes) {
    value = (value << 8n) | BigInt(byte);
  }

  let encoded = '';
  const base = BigInt(BASE62_ALPHABET.length);
  while (value > 0n) {
    encoded = BASE62_ALPHABET[Number(value % base)] + encoded;
    value /= base;
  }
  return encoded;
}

/**
 * Generates a short, URL-safe public identifier for a video.
 * 9 random bytes give ~72 bits of entropy; base62 encoding yields up to 13
 * chars, truncated to PUBLIC_ID_LENGTH (11) to match the column width.
 */
export function generatePublicId(): string {
  const encoded = toBase62(randomBytes(9));
  if (encoded.length >= PUBLIC_ID_LENGTH) {
    return encoded.slice(-PUBLIC_ID_LENGTH);
  }
  return encoded.padStart(PUBLIC_ID_LENGTH, '0');
}
