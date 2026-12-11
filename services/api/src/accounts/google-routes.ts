/**
 * "Continue with Google" routes (public paths /api/v1/auth/google/*, mapped to /api/auth/google/* by app.ts).
 *
 *   GET /api/auth/google/status    -> { enabled } (storefront shows the button only when configured)
 *   GET /api/auth/google/start     -> 302 to Google (returnTo = same-site path to come back to)
 *   GET /api/auth/google/callback  -> signs in / links / creates the account, sets the customer session cookie and
 *                                     302s back to the storefront (or to /account/complete-profile when no mobile
 *                                     number is on file yet). Failures 302 to /account/login?google=<reason>.
 *
 * Account resolution: Google id already linked -> that account. Otherwise a same-email account is linked (if its
 * password was set before the address was ever verified, that password is discarded and older sessions end).
 * Otherwise a new account is created with sign-up method GOOGLE.
 */
import crypto from 'node:crypto';
import type { Express, NextFunction, Request, Response } from 'express';
import type { RuntimeBackend } from '../db/runtime-backend.js';
import { createRateLimiter, getJwtSecret, signCustomerToken } from '../middleware/auth.js';
import { appendSetCookie, cookiesAreSecure, issueSessionCookie, parseCookies, serializeCookie } from '../middleware/session.js';
import { storefrontPublicUrl } from '../services/customer-email-verification.js';
import {
  exchangeGoogleCode,
  GOOGLE_FLOW_COOKIE,
  GOOGLE_FLOW_TTL_SECONDS,
  googleAuthorizationUrl,
  googleOAuthConfig,
  newGoogleFlow,
  openGoogleFlow,
  sealGoogleFlow,
  GoogleSignInError,
} from '../services/google-oauth.js';
import type { AccountStore } from './account-store.js';

const handler =
  (fn: (req: Request, res: Response) => Promise<void>) => (req: Request, res: Response, next: NextFunction) =>
    fn(req, res).catch(next);

function sameString(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

export function registerGoogleRoutes(app: Express, deps: { backend: RuntimeBackend; store: AccountStore }): void {
  const { backend, store } = deps;
  const limiter = createRateLimiter({ windowMs: 15 * 60_000, maxRequests: 40, keyPrefix: 'google-signin' });
  const site = () => storefrontPublicUrl() || '';
  const flowCookie = (req: Request, value: string, maxAgeSeconds: number) =>
    serializeCookie(GOOGLE_FLOW_COOKIE, value, { maxAgeSeconds, sameSite: 'Lax', secure: cookiesAreSecure(process.env, req) }, '/api');

  app.get('/api/auth/google/status', (_req, res) => {
    res.json({ enabled: googleOAuthConfig() !== null });
  });

  app.get('/api/auth/google/start', limiter, (req, res) => {
    const config = googleOAuthConfig();
    if (!config) {
      res.redirect(302, `${site()}/account/login?google=unavailable`);
      return;
    }
    const flow = newGoogleFlow(String(req.query.returnTo ?? '/account'));
    appendSetCookie(res, flowCookie(req, sealGoogleFlow(flow, getJwtSecret()), GOOGLE_FLOW_TTL_SECONDS));
    res.setHeader('Cache-Control', 'no-store');
    res.redirect(302, googleAuthorizationUrl(config, flow));
  });

  app.get(
    '/api/auth/google/callback',
    limiter,
    handler(async (req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      appendSetCookie(res, flowCookie(req, '', 0));
      const fail = (reason: string) => res.redirect(302, `${site()}/account/login?google=${reason}`);

      const config = googleOAuthConfig();
      if (!config) return fail('unavailable');
      if (typeof req.query.error === 'string') return fail('cancelled');
      const flow = openGoogleFlow(parseCookies(req.headers.cookie)[GOOGLE_FLOW_COOKIE], getJwtSecret());
      const code = typeof req.query.code === 'string' ? req.query.code : '';
      const state = typeof req.query.state === 'string' ? req.query.state : '';
      if (!flow || !code || !state || code.length > 2000 || !sameString(state, flow.state)) return fail('expired');

      let identity;
      try {
        identity = await exchangeGoogleCode(config, code, flow);
      } catch (err) {
        return fail(err instanceof GoogleSignInError && err.code === 'GOOGLE_EMAIL_NOT_VERIFIED' ? 'unverified' : 'failed');
      }

      const now = new Date();
      let action: 'SIGNED_IN' | 'LINKED' | 'LINKED_PASSWORD_DISCARDED' | 'CREATED' = 'SIGNED_IN';
      const linkedId = await store.findCustomerIdByGoogleSubject(identity.sub);
      let customer = linkedId ? await backend.findCustomerById(linkedId) : null;
      if (!customer) {
        const existing = await backend.findCustomerByEmail(identity.email);
        if (existing) {
          if (existing.isActive === false) return fail('inactive');
          if (existing.googleSubject && existing.googleSubject !== identity.sub) return fail('linked_elsewhere');
          const discardPassword = Boolean(existing.passwordHash) && existing.emailVerified !== true;
          await store.linkGoogle(existing.id, identity.sub, { at: now, markEmailVerified: true, discardPassword });
          action = discardPassword ? 'LINKED_PASSWORD_DISCARDED' : 'LINKED';
          customer = await backend.findCustomerById(existing.id);
        } else {
          const created = await backend.createCustomer({
            email: identity.email,
            firstName: identity.givenName || identity.email.split('@')[0]!.slice(0, 40),
            lastName: identity.familyName,
            emailVerified: true,
          });
          await store.linkGoogle(created.id, identity.sub, { at: now, markEmailVerified: true, discardPassword: false, signUpMethod: 'GOOGLE' });
          action = 'CREATED';
          customer = await backend.findCustomerById(created.id);
        }
      }
      if (!customer || customer.isActive === false) return fail('inactive');

      if (action !== 'SIGNED_IN') {
        await backend.addAuditLog({
          actorEmail: customer.email,
          actorRole: 'CUSTOMER',
          action: action === 'CREATED' ? 'CUSTOMER_GOOGLE_SIGNUP' : 'CUSTOMER_GOOGLE_LINKED',
          entityType: 'Customer',
          entityId: customer.id,
          summary:
            action === 'CREATED'
              ? 'Account created with Google sign-in.'
              : action === 'LINKED'
                ? 'Google sign-in linked to the existing account with the same email.'
                : 'Google sign-in linked; the unverified password set earlier was removed and older sessions ended.',
        });
      }

      issueSessionCookie(res, 'customer', signCustomerToken({ id: customer.id, email: customer.email }));
      const next = customer.phone ? flow.returnTo : `/account/complete-profile?next=${encodeURIComponent(flow.returnTo)}`;
      res.redirect(302, `${site()}${next}`);
    })
  );
}
