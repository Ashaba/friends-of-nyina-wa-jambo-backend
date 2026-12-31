/**
 * Stateless HMAC-SHA256 confirmation tokens for newsletter double opt-in.
 *
 * Tokens bind a subscriber's `documentId` and normalized `email` to an expiry
 * timestamp so the confirmation endpoint can verify ownership without storing
 * raw secrets in the database.
 */

import { createHmac, timingSafeEqual } from 'node:crypto';

const TOKEN_TTL_SECONDS = 48 * 60 * 60;
const DOMAIN_PREFIX = 'newsletter-confirm-v1:';

interface TokenPayload {
  id: string;
  e: string;
  exp: number;
}

export interface VerifiedConfirmationToken {
  documentId: string;
  email: string;
}

function getSigningSecret(): string {
  const raw =
    process.env.NEWSLETTER_TOKEN_SECRET?.trim() ||
    process.env.API_TOKEN_SALT?.trim() ||
    process.env.APP_KEYS?.trim();

  if (!raw) {
    throw new Error(
      'Missing signing secret (NEWSLETTER_TOKEN_SECRET, API_TOKEN_SALT, or APP_KEYS)'
    );
  }

  return `${DOMAIN_PREFIX}${raw}`;
}

function sign(encodedPayload: string): string {
  return createHmac('sha256', getSigningSecret())
    .update(encodedPayload)
    .digest('base64url');
}

export function createConfirmationToken(
  documentId: string,
  email: string
): string {
  const payload: TokenPayload = {
    id: documentId,
    e: email,
    exp: Math.floor(Date.now() / 1000) + TOKEN_TTL_SECONDS,
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString(
    'base64url'
  );
  return `${encoded}.${sign(encoded)}`;
}

export function verifyConfirmationToken(
  token: unknown
): VerifiedConfirmationToken | null {
  if (typeof token !== 'string') return null;

  const parts = token.trim().split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;

  const [encoded, providedSig] = parts;
  let expectedSig: string;
  try {
    expectedSig = sign(encoded);
  } catch {
    return null;
  }

  const providedBuf = Buffer.from(providedSig, 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  if (
    providedBuf.length !== expectedBuf.length ||
    !timingSafeEqual(providedBuf, expectedBuf)
  ) {
    return null;
  }

  try {
    const parsed = JSON.parse(
      Buffer.from(encoded, 'base64url').toString('utf8')
    ) as Partial<TokenPayload>;

    if (
      typeof parsed.id !== 'string' ||
      !parsed.id ||
      typeof parsed.e !== 'string' ||
      !parsed.e ||
      typeof parsed.exp !== 'number'
    ) {
      return null;
    }

    if (parsed.exp <= Math.floor(Date.now() / 1000)) {
      return null;
    }

    return { documentId: parsed.id, email: parsed.e };
  } catch {
    return null;
  }
}
