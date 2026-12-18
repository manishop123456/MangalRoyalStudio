/**
 * Sequel Logistics (Sequel 24/7 Secure) configuration. Everything comes from the environment:
 *
 *   SEQUEL_ENV              test | production (default test; in a NODE_ENV=production deployment only "production" enables it)
 *   SEQUEL_BASE_URL         test: https://test.sequel247.com/   (production URL is supplied by Sequel)
 *   SEQUEL_STORE_CODE       registered pickup store, MRJV (Vile Parle East, 400057)
 *   SEQUEL_TEST_TOKEN       token for the test server
 *   SEQUEL_PRODUCTION_TOKEN token for production (added only after the owner approves go-live)
 *   SEQUEL_ORIGIN_PINCODE   defaults to 400057
 *   SEQUEL_API_PUBLIC_URL   public https origin Sequel can fetch the invoice file from (defaults to the storefront URL)
 *
 * The token is only ever read here, in one place, and handed to the client. Nothing in this module logs it.
 */

export type SequelEnvironment = 'test' | 'production';

export interface SequelConfig {
  environment: SequelEnvironment;
  baseUrl: string;
  storeCode: string;
  originPincode: string;
  /** Held privately; never serialised. */
  token: string;
  timeoutMs: number;
  maxRetries: number;
}

export const SEQUEL_TEST_HOST = 'test.sequel247.com';

const normaliseBase = (url: string): string => url.trim().replace(/\/+$/, '');

export type SequelConfigResult =
  | { ok: true; config: SequelConfig }
  | { ok: false; reason: 'NOT_CONFIGURED' | 'INVALID'; message: string };

export function loadSequelConfig(env: NodeJS.ProcessEnv = process.env): SequelConfigResult {
  const rawEnv = (env.SEQUEL_ENV || 'test').trim().toLowerCase();
  if (rawEnv !== 'test' && rawEnv !== 'production') {
    return { ok: false, reason: 'INVALID', message: 'SEQUEL_ENV must be "test" or "production".' };
  }
  const environment: SequelEnvironment = rawEnv;
  // Live deployments (NODE_ENV=production) only ever run the integration against Sequel production. The test
  // server, even with a valid test token, never switches it on there: pincode check, delivery dates and admin
  // booking all stay off until SEQUEL_ENV=production AND the production token are set (owner approval).
  if ((env.NODE_ENV || '').trim().toLowerCase() === 'production' && !(env.SEQUEL_ENV || '').trim()) {
    return { ok: false, reason: 'NOT_CONFIGURED', message: 'SEQUEL_ENV is not set; Sequel stays off in a production deployment.' };
  }
  if ((env.NODE_ENV || '').trim().toLowerCase() === 'production' && environment !== 'production') {
    return { ok: false, reason: 'NOT_CONFIGURED', message: 'The Sequel test server is never enabled in a production deployment.' };
  }
  const token = (environment === 'test' ? env.SEQUEL_TEST_TOKEN : env.SEQUEL_PRODUCTION_TOKEN)?.trim() || '';
  if (!token) {
    return { ok: false, reason: 'NOT_CONFIGURED', message: `No Sequel ${environment} token is configured.` };
  }
  const baseUrl = normaliseBase(env.SEQUEL_BASE_URL || (environment === 'test' ? `https://${SEQUEL_TEST_HOST}` : ''));
  if (!baseUrl) {
    return { ok: false, reason: 'INVALID', message: 'SEQUEL_BASE_URL is required.' };
  }
  let host: string;
  try {
    const parsed = new URL(baseUrl);
    if (parsed.protocol !== 'https:') {
      return { ok: false, reason: 'INVALID', message: 'SEQUEL_BASE_URL must be https.' };
    }
    host = parsed.hostname.toLowerCase();
  } catch {
    return { ok: false, reason: 'INVALID', message: 'SEQUEL_BASE_URL is not a valid URL.' };
  }
  // A test token must never be pointed at production, and a production token never at the test server.
  if (environment === 'test' && host !== SEQUEL_TEST_HOST) {
    return { ok: false, reason: 'INVALID', message: `SEQUEL_ENV=test requires SEQUEL_BASE_URL on ${SEQUEL_TEST_HOST}.` };
  }
  if (environment === 'production' && host === SEQUEL_TEST_HOST) {
    return { ok: false, reason: 'INVALID', message: 'SEQUEL_ENV=production cannot use the test server URL.' };
  }
  const originPincode = (env.SEQUEL_ORIGIN_PINCODE || '400057').trim();
  if (!/^[1-9][0-9]{5}$/.test(originPincode)) {
    return { ok: false, reason: 'INVALID', message: 'SEQUEL_ORIGIN_PINCODE must be a 6-digit PIN code.' };
  }
  return {
    ok: true,
    config: {
      environment,
      baseUrl,
      storeCode: (env.SEQUEL_STORE_CODE || 'MRJV').trim(),
      originPincode,
      token,
      timeoutMs: 20_000,
      maxRetries: 2,
    },
  };
}

/** Public origin Sequel's servers use to fetch the signed invoice file. */
export function sequelPublicApiOrigin(env: NodeJS.ProcessEnv = process.env): string | null {
  const raw = env.SEQUEL_API_PUBLIC_URL?.trim() || env.STOREFRONT_PUBLIC_URL?.trim() || env.PUBLIC_STOREFRONT_URL?.trim() || '';
  return raw ? raw.replace(/\/+$/, '') : null;
}
