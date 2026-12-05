import { createHmac, timingSafeEqual } from 'node:crypto';
import { readSecret } from '@ph/shared';

let key: string | undefined;
const qrKey = () => (key ??= readSecret('qr'));
const sign = (cardId: string) => createHmac('sha256', qrKey()).update(cardId).digest('base64url');

/** QR payload: `<cardId>.<base64url(HMAC-SHA256(qr.key, cardId))>` — only the card id, never personal data. */
export function qrToken(cardId: string): string {
  return `${cardId}.${sign(cardId)}`;
}

/** Returns the card id if the token's signature is genuine, otherwise undefined. */
export function verifyQrToken(token: string): string | undefined {
  const dot = token.indexOf('.');
  if (dot <= 0) return undefined;
  const cardId = token.slice(0, dot);
  const given = Buffer.from(token.slice(dot + 1));
  const expected = Buffer.from(sign(cardId));
  return given.length === expected.length && timingSafeEqual(given, expected) ? cardId : undefined;
}
