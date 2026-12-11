/**
 * "Continue with Google" (OpenID Connect authorization-code flow with PKCE; scopes openid email profile only).
 *
 * Flow: GET /api/auth/google/start -> Google consent -> GET /api/auth/google/callback.
 * The state, nonce and PKCE verifier travel in a short-lived HMAC-signed, HttpOnly cookie, so the API keeps no
 * server-side flow state. The ID token is received directly from Google's token endpoint over TLS (OIDC Core
 * 3.1.3.7 allows TLS server validation in place of signature checking here); its issuer, audience, expiry,
 * nonce and email_verified claims are still checked.
 *
 * Config: GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, and the redirect URI GOOGLE_REDIRECT_URI or, by default,
 * <STOREFRONT_PUBLIC_URL>/api/v1/auth/google/callback. Secrets are never logged.
 */
import crypto from 'node:crypto';
import { storefrontPublicUrl } from './customer-email-verification.js';

export const GOOGLE_AUTH_ENDPOINT = 'https://accounts.google.com/o/oauth2/v2/auth';
export const GOOGLE_TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token';
export const GOOGLE_FLOW_COOKIE = 'mrs_google_oauth';
export const GOOGLE_FLOW_TTL_SECONDS = 600;
const GOOGLE_ISSUERS = new Set(['https://accounts.google.com', 'accounts.google.com']);

export interface GoogleOAuthConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
}

export function googleOAuthConfig(env: NodeJS.ProcessEnv = process.env): GoogleOAuthConfig | null {
  const clientId = env.GOOGLE_CLIENT_ID?.trim() || '';
  const clientSecret = env.GOOGLE_CLIENT_SECRET?.trim() || '';
  const base = storefrontPublicUrl(env);
  const redirectUri = env.GOOGLE_REDIRECT_URI?.trim() || (base ? `${base}/api/v1/auth/google/callback` : '');
  if (!/^\d+-[a-z0-9]+\.apps\.googleusercontent\.com$/.test(clientId) || clientSecret.length < 10 || !redirectUri) {
    return null;
  }
  return { clientId, clientSecret, redirectUri };
}

/** Only same-site relative paths are accepted as the post-sign-in destination. */
export function safeReturnPath(raw: unknown): string {
  if (typeof raw !== 'string') return '/account';
  const v = raw.trim();
  if (!v.startsWith('/') || v.startsWith('//') || v.includes('\\') || v.length > 300) return '/account';
  return v;
}

export interface GoogleFlowState {
  state: string;
  nonce: string;
  verifier: string;
  returnTo: string;
  exp: number;
}

const b64 = (buf: Buffer) => buf.toString('base64url');

export function newGoogleFlow(returnTo: string, now = Date.now()): GoogleFlowState {
  return {
    state: b64(crypto.randomBytes(24)),
    nonce: b64(crypto.randomBytes(24)),
    verifier: b64(crypto.randomBytes(48)),
    returnTo: safeReturnPath(returnTo),
    exp: Math.floor(now / 1000) + GOOGLE_FLOW_TTL_SECONDS,
  };
}

export function sealGoogleFlow(flow: GoogleFlowState, secret: string): string {
  const body = b64(Buffer.from(JSON.stringify(flow), 'utf8'));
  const mac = b64(crypto.createHmac('sha256', `google-flow:${secret}`).update(body).digest());
  return `${body}.${mac}`;
}

export function openGoogleFlow(sealed: string | undefined, secret: string, now = Date.now()): GoogleFlowState | null {
  if (!sealed || sealed.length > 2000) return null;
  const [body, mac] = sealed.split('.');
  if (!body || !mac) return null;
  const expected = b64(crypto.createHmac('sha256', `google-flow:${secret}`).update(body).digest());
  const a = Buffer.from(mac);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const flow = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as GoogleFlowState;
    if (typeof flow.state !== 'string' || typeof flow.nonce !== 'string' || typeof flow.verifier !== 'string') return null;
    if (typeof flow.exp !== 'number' || flow.exp <= Math.floor(now / 1000)) return null;
    return { ...flow, returnTo: safeReturnPath(flow.returnTo) };
  } catch {
    return null;
  }
}

export function googleAuthorizationUrl(config: GoogleOAuthConfig, flow: GoogleFlowState): string {
  const challenge = b64(crypto.createHash('sha256').update(flow.verifier).digest());
  const params = new URLSearchParams({
    client_id: config.clientId,
    redirect_uri: config.redirectUri,
    response_type: 'code',
    scope: 'openid email profile',
    state: flow.state,
    nonce: flow.nonce,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    prompt: 'select_account',
  });
  return `${GOOGLE_AUTH_ENDPOINT}?${params.toString()}`;
}

export interface GoogleIdentity {
  sub: string;
  email: string;
  givenName: string;
  familyName: string;
}

type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body: string }) => Promise<{
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}>;
let fetchImpl: FetchLike | null = null;
/** Tests replace Google's token endpoint. */
export function setGoogleFetchForTests(f: FetchLike | null): void {
  fetchImpl = f;
}

export class GoogleSignInError extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}

/** Decodes and checks the ID token returned by Google's token endpoint. */
export function readGoogleIdToken(idToken: string, config: GoogleOAuthConfig, nonce: string, now = Date.now()): GoogleIdentity {
  const parts = idToken.split('.');
  if (parts.length !== 3) throw new GoogleSignInError('GOOGLE_BAD_ID_TOKEN');
  let claims: Record<string, unknown>;
  try {
    claims = JSON.parse(Buffer.from(parts[1]!, 'base64url').toString('utf8')) as Record<string, unknown>;
  } catch {
    throw new GoogleSignInError('GOOGLE_BAD_ID_TOKEN');
  }
  const aud = claims.aud;
  const audOk = aud === config.clientId || (Array.isArray(aud) && aud.includes(config.clientId));
  if (!GOOGLE_ISSUERS.has(String(claims.iss)) || !audOk) throw new GoogleSignInError('GOOGLE_BAD_ID_TOKEN');
  if (typeof claims.exp !== 'number' || claims.exp * 1000 <= now) throw new GoogleSignInError('GOOGLE_ID_TOKEN_EXPIRED');
  if (claims.nonce !== nonce) throw new GoogleSignInError('GOOGLE_NONCE_MISMATCH');
  if (typeof claims.sub !== 'string' || !claims.sub || typeof claims.email !== 'string' || !claims.email.includes('@')) {
    throw new GoogleSignInError('GOOGLE_BAD_ID_TOKEN');
  }
  if (claims.email_verified !== true && claims.email_verified !== 'true') throw new GoogleSignInError('GOOGLE_EMAIL_NOT_VERIFIED');
  return {
    sub: claims.sub,
    email: claims.email.trim().toLowerCase(),
    givenName: typeof claims.given_name === 'string' ? claims.given_name.slice(0, 80) : '',
    familyName: typeof claims.family_name === 'string' ? claims.family_name.slice(0, 80) : '',
  };
}

export async function exchangeGoogleCode(config: GoogleOAuthConfig, code: string, flow: GoogleFlowState): Promise<GoogleIdentity> {
  const f: FetchLike = fetchImpl ?? ((url, init) => fetch(url, init));
  const res = await f(GOOGLE_TOKEN_ENDPOINT, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code,
      client_id: config.clientId,
      client_secret: config.clientSecret,
      redirect_uri: config.redirectUri,
      grant_type: 'authorization_code',
      code_verifier: flow.verifier,
    }).toString(),
  });
  if (!res.ok) throw new GoogleSignInError('GOOGLE_TOKEN_EXCHANGE_FAILED');
  const data = (await res.json()) as { id_token?: unknown };
  if (typeof data.id_token !== 'string') throw new GoogleSignInError('GOOGLE_TOKEN_EXCHANGE_FAILED');
  return readGoogleIdToken(data.id_token, config, flow.nonce);
}
