import crypto from 'node:crypto';
import { isEmailConfigured, renderEmail, sendEmail } from './mailer.js';

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function createEmailVerificationToken(): { token: string; tokenHash: string; expiresAt: string } {
  const token = crypto.randomBytes(32).toString('base64url');
  return {
    token,
    tokenHash: crypto.createHash('sha256').update(token).digest('hex'),
    expiresAt: new Date(Date.now() + 30 * 60 * 1000).toISOString(),
  };
}

export const EMAIL_VERIFICATION_RESEND_COOLDOWN_MS = 60 * 1000;

export function isResendCooldownActive(lastSentAt: string | undefined, now = Date.now()): boolean {
  if (!lastSentAt) return false;
  const sent = Date.parse(lastSentAt);
  return Number.isFinite(sent) && now - sent < EMAIL_VERIFICATION_RESEND_COOLDOWN_MS;
}

/** Constant-time comparison of two hex SHA-256 digests. */
export function verificationHashesMatch(candidateHash: string, storedHash: string | undefined): boolean {
  if (!storedHash || candidateHash.length !== storedHash.length) return false;
  return crypto.timingSafeEqual(Buffer.from(candidateHash), Buffer.from(storedHash));
}

export function hashEmailVerificationToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

/** Public storefront origin used in emailed links (STOREFRONT_PUBLIC_URL), without a trailing slash. */
export function storefrontPublicUrl(env: NodeJS.ProcessEnv = process.env): string | null {
  const raw = env.STOREFRONT_PUBLIC_URL?.trim() || '';
  try {
    const parsed = new URL(raw);
    return ['https:', 'http:'].includes(parsed.protocol) ? raw.replace(/\/+$/, '') : null;
  } catch {
    return null;
  }
}

export function isEmailVerificationConfigured(): boolean {
  return isEmailConfigured() && storefrontPublicUrl() !== null;
}

export async function sendEmailVerification(email: string, token: string): Promise<void> {
  const storefrontUrl = storefrontPublicUrl();
  if (!isEmailVerificationConfigured() || !storefrontUrl) {
    throw new Error('Email verification is not configured.');
  }
  const verificationUrl = `${storefrontUrl}/account/verify-email#token=${encodeURIComponent(token)}`;
  const { html, text } = renderEmail({
    heading: 'Verify your email address',
    paragraphs: [
      'Verify your email to activate your Mangal Royal Studio account.',
      'This link expires in 30 minutes. If you did not create an account, you can ignore this message.',
    ],
    action: { label: 'Verify email address', url: verificationUrl },
  });
  await sendEmail({ to: email, subject: 'Verify your Mangal Royal Studio email address', html, text });
}
