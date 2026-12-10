import crypto from 'node:crypto';

/**
 * Field-level encryption for customer PII that must be stored but never shown in full (PAN).
 *
 * AES-256-GCM with a 32-byte key from PII_ENCRYPTION_KEY (64 hex characters or base64). The key lives only in
 * the server environment; without it PAN cannot be saved (the API answers 503 instead of storing plaintext).
 * Stored format: "v1:<iv>:<auth tag>:<ciphertext>", each part base64url.
 */

export function piiKey(env: NodeJS.ProcessEnv = process.env): Buffer | null {
  const raw = env.PII_ENCRYPTION_KEY?.trim() || '';
  if (!raw) return null;
  const key = /^[0-9a-fA-F]{64}$/.test(raw) ? Buffer.from(raw, 'hex') : Buffer.from(raw, 'base64');
  return key.length === 32 ? key : null;
}

export function isPiiEncryptionConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  return piiKey(env) !== null;
}

export function encryptPii(plaintext: string, env: NodeJS.ProcessEnv = process.env): string {
  const key = piiKey(env);
  if (!key) throw new Error('PII_ENCRYPTION_NOT_CONFIGURED');
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return ['v1', iv.toString('base64url'), tag.toString('base64url'), ct.toString('base64url')].join(':');
}

export function decryptPii(stored: string, env: NodeJS.ProcessEnv = process.env): string {
  const key = piiKey(env);
  if (!key) throw new Error('PII_ENCRYPTION_NOT_CONFIGURED');
  const [version, ivB64, tagB64, ctB64] = stored.split(':');
  if (version !== 'v1' || !ivB64 || !tagB64 || ctB64 === undefined) throw new Error('PII_CIPHERTEXT_INVALID');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(ivB64, 'base64url'));
  decipher.setAuthTag(Buffer.from(tagB64, 'base64url'));
  return Buffer.concat([decipher.update(Buffer.from(ctB64, 'base64url')), decipher.final()]).toString('utf8');
}

/**
 * Indian PAN: 5 letters, 4 digits, 1 letter; the 4th character is the holder type
 * (P person, C company, H HUF, F firm, A AOP, T trust, B BOI, L local authority, J artificial juridical person, G government).
 */
export const PAN_PATTERN = /^[A-Z]{3}[PCHFATBLJG][A-Z][0-9]{4}[A-Z]$/;

export function normalisePan(raw: string): string {
  return raw.replace(/\s+/g, '').toUpperCase();
}

export function isValidPan(raw: string): boolean {
  return PAN_PATTERN.test(normalisePan(raw));
}

/** "XXXXXX234F" style mask: only the last 4 characters are ever displayed. */
export function maskPan(last4: string | null | undefined): string | null {
  return last4 ? `XXXXXX${last4}` : null;
}
