/**
 * Google sign-in, email sign-up without verification, admin reset links, the test-mode checkout gates
 * (signed-in purchase testers only, Razorpay only, PAN from ₹2,00,000), real Razorpay refunds with the
 * refund.processed / refund.failed webhooks, and release of pieces held by abandoned checkouts.
 * External services are replaced by a fetch stub; all keys here are synthetic test values.
 */
import crypto from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ROLE_PERMISSIONS } from '@mrs/shared';
import { createApp } from './app.js';
import { signAdminToken, signCustomerToken } from './middleware/auth.js';
import { dbStore } from './store/data-store.js';
import { ensureCustomer, ownerAdminToken } from './test-support/tester-session.js';
import { readGoogleIdToken, safeReturnPath } from './services/google-oauth.js';
import { setMailTransportForTests } from './services/mailer.js';
import { isEmailVerificationConfigured } from './services/customer-email-verification.js';

const CLIENT_ID = '1234567890-mrstestclient.apps.googleusercontent.com';
const SITE = 'https://shop.test.invalid';
const ENV: Record<string, string> = {
  GOOGLE_CLIENT_ID: CLIENT_ID,
  GOOGLE_CLIENT_SECRET: 'synthetic-google-test-secret',
  STOREFRONT_PUBLIC_URL: SITE,
  RAZORPAY_MODE: 'test',
  RAZORPAY_KEY_ID: 'rzp_test_googlecheckout',
  RAZORPAY_KEY_SECRET: 'synthetic-razorpay-test-secret',
  RAZORPAY_WEBHOOK_SECRET: 'synthetic-webhook-test-secret',
  PII_ENCRYPTION_KEY: crypto.randomBytes(32).toString('hex'),
};
const UNSET = ['RESEND_API_KEY', 'EMAIL_FROM'];
const prior = new Map<string, string | undefined>();

// ---- fake Google + Razorpay ------------------------------------------------------------------------------
let googleClaims: Record<string, unknown> = {};
let lastTokenRequest: URLSearchParams | null = null;
let refundStatus: 'processed' | 'pending' = 'processed';
let remoteOrderStatus: 'created' | 'attempted' | 'paid' = 'attempted';
const refundCalls: Array<{ paymentId: string; amount: number }> = [];
const providerOrders = new Map<string, number>();

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
function fakeFetch(input: string | URL | Request, init?: RequestInit): Promise<Response> {
  const url = String(input);
  if (url === 'https://oauth2.googleapis.com/token') {
    lastTokenRequest = new URLSearchParams(String(init?.body));
    const idToken = `${b64({ alg: 'RS256' })}.${b64(googleClaims)}.sig`;
    return Promise.resolve(new Response(JSON.stringify({ id_token: idToken }), { status: 200 }));
  }
  if (url === 'https://api.razorpay.com/v1/orders' && init?.method === 'POST') {
    const body = JSON.parse(String(init.body)) as { amount: number; receipt: string };
    const id = `order_${crypto.randomBytes(6).toString('hex')}`;
    providerOrders.set(id, body.amount);
    return Promise.resolve(new Response(JSON.stringify({ id, amount: body.amount, currency: 'INR', status: 'created' }), { status: 200 }));
  }
  if (url.startsWith('https://api.razorpay.com/v1/orders/')) {
    const id = decodeURIComponent(url.split('/').pop()!);
    const amount = providerOrders.get(id) ?? 0;
    return Promise.resolve(
      new Response(JSON.stringify({ id, amount, amount_paid: remoteOrderStatus === 'paid' ? amount : 0, currency: 'INR', status: remoteOrderStatus }), { status: 200 })
    );
  }
  const refund = url.match(/^https:\/\/api\.razorpay\.com\/v1\/payments\/([^/]+)\/refund$/);
  if (refund && init?.method === 'POST') {
    const body = JSON.parse(String(init.body)) as { amount: number };
    refundCalls.push({ paymentId: decodeURIComponent(refund[1]!), amount: body.amount });
    return Promise.resolve(
      new Response(
        JSON.stringify({ id: `rfnd_${crypto.randomBytes(7).toString('hex')}`, entity: 'refund', amount: body.amount, currency: 'INR', payment_id: refund[1], status: refundStatus }),
        { status: 200 }
      )
    );
  }
  if (url.startsWith('https://api.razorpay.com/v1/payments/')) {
    const paymentId = decodeURIComponent(url.split('/').pop()!);
    const [orderId, amount] = [...providerOrders.entries()].at(-1)!;
    return Promise.resolve(
      new Response(JSON.stringify({ id: paymentId, order_id: orderId, amount, currency: 'INR', status: 'captured', captured: true, method: 'card' }), { status: 200 })
    );
  }
  return Promise.resolve(new Response('{}', { status: 503 }));
}

beforeAll(() => {
  for (const [k, v] of Object.entries(ENV)) {
    prior.set(k, process.env[k]);
    process.env[k] = v;
  }
  for (const k of UNSET) {
    prior.set(k, process.env[k]);
    delete process.env[k];
  }
  vi.stubGlobal('fetch', fakeFetch);
});
afterAll(() => {
  vi.unstubAllGlobals();
  for (const [k, v] of prior) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

const owner = () => ownerAdminToken();
const manager = () =>
  signAdminToken({ id: 'usr-manager-1', email: 'manager@mangalroyalstudio.com', role: 'MANAGER', permissions: [...ROLE_PERMISSIONS.MANAGER] });
const bearer = (t: string) => ({ authorization: `Bearer ${t}` });
const cookieValue = (res: request.Response, name: string) =>
  ([] as string[]).concat(res.headers['set-cookie'] ?? []).map((c) => c.split(';')[0]!).find((c) => c.startsWith(`${name}=`));

describe('Google sign-in', () => {
  let app: ReturnType<typeof createApp>;
  beforeEach(() => {
    app = createApp();
  });

  async function signInWithGoogle(claims: Record<string, unknown>, returnTo = '/checkout') {
    const start = await request(app).get(`/api/v1/auth/google/start?returnTo=${encodeURIComponent(returnTo)}`);
    expect(start.status).toBe(302);
    const google = new URL(start.headers.location as string);
    const flowCookie = cookieValue(start, 'mrs_google_oauth')!;
    googleClaims = {
      iss: 'https://accounts.google.com',
      aud: CLIENT_ID,
      exp: Math.floor(Date.now() / 1000) + 600,
      nonce: google.searchParams.get('nonce'),
      email_verified: true,
      ...claims,
    };
    const cb = await request(app)
      .get(`/api/v1/auth/google/callback?code=test-code&state=${google.searchParams.get('state')}`)
      .set('Cookie', flowCookie);
    return { start, google, cb };
  }

  it('sends the browser to Google with only openid/email/profile, PKCE and the registered redirect URI', async () => {
    const { google, start } = await signInWithGoogle({ sub: `g-${crypto.randomUUID()}`, email: `start-${crypto.randomUUID()}@gmail.test` });
    expect(google.origin + google.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(google.searchParams.get('client_id')).toBe(CLIENT_ID);
    expect(google.searchParams.get('redirect_uri')).toBe(`${SITE}/api/v1/auth/google/callback`);
    expect(google.searchParams.get('scope')).toBe('openid email profile');
    expect(google.searchParams.get('code_challenge_method')).toBe('S256');
    expect(cookieValue(start, 'mrs_google_oauth')).toBeTruthy();
    expect(String(start.headers['set-cookie'])).toMatch(/Path=\/api; HttpOnly; SameSite=Lax/);
    expect(lastTokenRequest?.get('code_verifier')).toBeTruthy();
    expect(lastTokenRequest?.get('redirect_uri')).toBe(`${SITE}/api/v1/auth/google/callback`);
  });

  it('creates a Google account, signs it in and asks for the mobile number first; the next sign-in reuses it', async () => {
    const sub = `g-${crypto.randomUUID()}`;
    const email = `new-${crypto.randomUUID()}@gmail.test`;
    const first = await signInWithGoogle({ sub, email, given_name: 'Meera', family_name: 'Joshi' });
    expect(first.cb.status).toBe(302);
    expect(first.cb.headers.location).toBe(`${SITE}/account/complete-profile?next=%2Fcheckout`);
    const session = cookieValue(first.cb, 'mrs_customer_session');
    expect(session).toBeTruthy();
    const stored = dbStore.getState().customers.find((c) => c.email === email)!;
    expect(stored).toMatchObject({ googleSubject: sub, signUpMethod: 'GOOGLE', emailVerified: true, firstName: 'Meera', lastName: 'Joshi' });
    expect(stored.passwordHash).toBeUndefined();

    const me = await request(app).get('/api/auth/customer/me').set('Cookie', session!);
    expect(me.status).toBe(200);
    expect(me.body.customer).toMatchObject({ email, signUpMethod: 'Google', needsPhone: true, hasPassword: false, canPurchase: false });

    const list = await request(app).get(`/api/admin/customers?search=${encodeURIComponent(email)}`).set(bearer(owner()));
    expect(list.body.customers.find((c: { email: string }) => c.email === email).signUpMethod).toBe('Google');

    stored.phone = '+919820011111';
    const again = await signInWithGoogle({ sub, email }, '/account/orders');
    expect(again.cb.headers.location).toBe(`${SITE}/account/orders`);
    expect(dbStore.getState().customers.filter((c) => c.email === email)).toHaveLength(1);
  });

  it('links a same-email account: a verified password is kept, an unverified one is discarded', async () => {
    const verifiedEmail = `verified-${crypto.randomUUID()}@gmail.test`;
    const verifiedId = await ensureCustomer(verifiedEmail);
    const linked = await signInWithGoogle({ sub: `g-${crypto.randomUUID()}`, email: verifiedEmail });
    expect(linked.cb.headers.location).toBe(`${SITE}/checkout`);
    const v = dbStore.getState().customers.find((c) => c.id === verifiedId)!;
    expect(v.googleSubject).toBeTruthy();
    expect(v.passwordHash).toBeTruthy();

    const unverifiedEmail = `pre-registered-${crypto.randomUUID()}@gmail.test`;
    const unverifiedId = await ensureCustomer(unverifiedEmail);
    const u = dbStore.getState().customers.find((c) => c.id === unverifiedId)!;
    u.emailVerified = false;
    await signInWithGoogle({ sub: `g-${crypto.randomUUID()}`, email: unverifiedEmail });
    expect(u.passwordHash).toBeUndefined();
    expect(u.emailVerified).toBe(true);
    expect(dbStore.getState().auditLogs.some((l) => l.entityId === unverifiedId && l.action === 'CUSTOMER_GOOGLE_LINKED')).toBe(true);
  });

  it('refuses a forged state, a missing flow cookie, an unverified Google email and a wrong nonce', async () => {
    const start = await request(app).get('/api/auth/google/start');
    const google = new URL(start.headers.location as string);
    const flowCookie = cookieValue(start, 'mrs_google_oauth')!;
    const forged = await request(app).get('/api/auth/google/callback?code=x&state=forged').set('Cookie', flowCookie);
    expect(forged.headers.location).toBe(`${SITE}/account/login?google=expired`);
    const noCookie = await request(app).get(`/api/auth/google/callback?code=x&state=${google.searchParams.get('state')}`);
    expect(noCookie.headers.location).toBe(`${SITE}/account/login?google=expired`);
    const cancelled = await request(app).get('/api/auth/google/callback?error=access_denied');
    expect(cancelled.headers.location).toBe(`${SITE}/account/login?google=cancelled`);

    const unverified = await signInWithGoogle({ sub: `g-${crypto.randomUUID()}`, email: `u-${crypto.randomUUID()}@gmail.test`, email_verified: false });
    expect(unverified.cb.headers.location).toBe(`${SITE}/account/login?google=unverified`);
    expect(cookieValue(unverified.cb, 'mrs_customer_session')).toBeUndefined();

    const config = { clientId: CLIENT_ID, clientSecret: 'x'.repeat(12), redirectUri: 'https://x' };
    const token = (c: Record<string, unknown>) => `${b64({})}.${b64({ iss: 'https://accounts.google.com', aud: CLIENT_ID, exp: Math.floor(Date.now() / 1000) + 60, nonce: 'n', sub: 's', email: 'a@b.c', email_verified: true, ...c })}.s`;
    expect(() => readGoogleIdToken(token({ nonce: 'other' }), config, 'n')).toThrow('GOOGLE_NONCE_MISMATCH');
    expect(() => readGoogleIdToken(token({ aud: 'someone-else' }), config, 'n')).toThrow('GOOGLE_BAD_ID_TOKEN');
    expect(() => readGoogleIdToken(token({ iss: 'https://evil.test' }), config, 'n')).toThrow('GOOGLE_BAD_ID_TOKEN');
    expect(() => readGoogleIdToken(token({ exp: 1 }), config, 'n')).toThrow('GOOGLE_ID_TOKEN_EXPIRED');
  });

  it('only returns to same-site paths', () => {
    expect(safeReturnPath('/checkout')).toBe('/checkout');
    expect(safeReturnPath('https://evil.test/')).toBe('/account');
    expect(safeReturnPath('//evil.test')).toBe('/account');
    expect(safeReturnPath('/\\evil.test')).toBe('/account');
  });

  it('reports itself unavailable without configuration', async () => {
    const saved = process.env.GOOGLE_CLIENT_ID;
    delete process.env.GOOGLE_CLIENT_ID;
    try {
      expect((await request(app).get('/api/auth/google/status')).body).toEqual({ enabled: false });
      const start = await request(app).get('/api/auth/google/start');
      expect(start.headers.location).toBe(`${SITE}/account/login?google=unavailable`);
    } finally {
      process.env.GOOGLE_CLIENT_ID = saved;
    }
    expect((await request(app).get('/api/auth/google/status')).body).toEqual({ enabled: true });
  });
});

describe('Email accounts without email delivery', () => {
  const app = createApp();

  it('forgot password points to WhatsApp; admin generates a single-use 30-minute reset link (owner only)', async () => {
    const email = `reset-${crypto.randomUUID()}@example.test`;
    const id = await ensureCustomer(email);
    const forgot = await request(app).post('/api/auth/password/forgot').send({ email });
    expect(forgot.status).toBe(200);
    expect(forgot.body).toMatchObject({ channel: 'WHATSAPP', whatsapp: '98678 98400' });
    expect(forgot.body.message).toContain('WhatsApp us on 98678 98400');

    expect((await request(app).post(`/api/admin/customers/${id}/reset-link`).set(bearer(manager()))).status).toBe(403);
    const link = await request(app).post(`/api/admin/customers/${id}/reset-link`).set(bearer(owner()));
    expect(link.status).toBe(201);
    expect(link.body.url).toMatch(new RegExp(`^${SITE}/account/reset-password#token=`));
    const minutes = (Date.parse(link.body.expiresAt) - Date.now()) / 60_000;
    expect(minutes).toBeGreaterThan(29);
    expect(minutes).toBeLessThanOrEqual(30);
    const token = link.body.url.split('#token=')[1];
    const used = await request(app).post('/api/auth/password/reset').send({ token, password: 'NewPassword#2026x' });
    expect(used.status).toBe(200);
    const reused = await request(app).post('/api/auth/password/reset').send({ token, password: 'OtherPassword#2026' });
    expect(reused.status).toBe(400);
    const login = await request(app).post('/api/auth/customer/login').send({ email, password: 'NewPassword#2026x' });
    expect(login.status).toBe(200);
    expect(dbStore.getState().auditLogs.some((l) => l.action === 'CUSTOMER_RESET_LINK_GENERATED' && l.entityId === id)).toBe(true);
  });

  it('sign-ups made while email is off keep signing in after email is switched on; later sign-ups must verify', async () => {
    const password = 'Grandfather#2026x';
    const early = `early-${crypto.randomUUID()}@example.test`;
    const reg = await request(app).post('/api/auth/register').send({ firstName: 'Early', lastName: 'Signup', email: early, phone: '9820012345', password });
    expect(reg.status, JSON.stringify(reg.body)).toBe(201);
    const record = dbStore.getState().customers.find((c) => c.email === early)!;
    expect(record.emailVerified).toBe(false);
    expect(record.emailGrandfatheredAt).toBeTruthy();
    expect(dbStore.getState().auditLogs.some((l) => l.action === 'CUSTOMER_REGISTERED' && l.entityId === record.id && /grandfathered/.test(l.summary))).toBe(true);

    const sent: string[] = [];
    setMailTransportForTests(async (m) => {
      sent.push(String(m.to));
    });
    try {
      expect(isEmailVerificationConfigured()).toBe(true);
      // Grandfathered: password sign-in and the existing session both keep working.
      const login = await request(app).post('/api/auth/customer/login').send({ email: early, password });
      expect(login.status, JSON.stringify(login.body)).toBe(200);
      expect((await request(app).get('/api/auth/customer/me').set(bearer(login.body.token))).status).toBe(200);

      // A sign-up after email is on must verify first.
      const late = `late-${crypto.randomUUID()}@example.test`;
      const lateReg = await request(app).post('/api/auth/register').send({ firstName: 'Late', lastName: 'Signup', email: late, phone: '9820012346', password });
      expect(lateReg.status).toBe(202);
      expect(lateReg.body.verificationRequired).toBe(true);
      expect(sent).toContain(late);
      expect(dbStore.getState().customers.find((c) => c.email === late)!.emailGrandfatheredAt).toBeUndefined();
      expect((await request(app).post('/api/auth/customer/login').send({ email: late, password })).status).not.toBe(200);
    } finally {
      setMailTransportForTests(null);
    }
  });
});

describe('Test-mode checkout, PAN gate, refunds and reservations', () => {
  const app = createApp();
  const checkoutBody = (sku: string, quantity = 1, extra: Record<string, unknown> = {}) => ({
    customerEmail: 'typed@example.test',
    customerName: 'Test Buyer',
    customerPhone: '+91 9820012345',
    shippingAddress: { line1: '1 Test Road', city: 'Mumbai', state: 'Maharashtra', pincode: '400050' },
    items: [{ sku, quantity }],
    paymentMethod: 'RAZORPAY',
    ...extra,
  });
  const product = () => dbStore.getState().products.find((p) => p.sku === 'MRS-PND-4001')!;
  async function tester() {
    const email = `tester-${crypto.randomUUID()}@example.test`;
    const id = await ensureCustomer(email);
    expect((await request(app).post('/api/admin/purchase-testers').set(bearer(owner())).send({ email })).status).toBe(201);
    return { id, email, auth: bearer(signCustomerToken({ id, email })) };
  }
  async function pay(auth: Record<string, string>, orderId: string, rzpOrderId: string) {
    const paymentId = `pay_${crypto.randomBytes(7).toString('hex')}`;
    const signature = crypto.createHmac('sha256', ENV.RAZORPAY_KEY_SECRET!).update(`${rzpOrderId}|${paymentId}`).digest('hex');
    remoteOrderStatus = 'paid';
    const res = await request(app)
      .post('/api/payments/razorpay/verify')
      .set(auth)
      .send({ orderId, razorpayOrderId: rzpOrderId, razorpayPaymentId: paymentId, razorpaySignature: signature });
    remoteOrderStatus = 'attempted';
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return paymentId;
  }
  function webhook(
    event: string,
    payload: Record<string, unknown>,
    eventId = `evt_${crypto.randomBytes(6).toString('hex')}`,
    path = '/api/webhooks/razorpay'
  ) {
    const raw = JSON.stringify({ event, payload });
    const sig = crypto.createHmac('sha256', ENV.RAZORPAY_WEBHOOK_SECRET!).update(raw).digest('hex');
    return request(app)
      .post(path)
      .set('content-type', 'application/json')
      .set('x-razorpay-signature', sig)
      .set('x-razorpay-event-id', eventId)
      .send(raw);
  }

  it('needs a signed-in purchase tester and Razorpay', async () => {
    product().inventoryQuantity = 5;
    expect((await request(app).post('/api/checkout/create-order').send(checkoutBody('MRS-PND-4001'))).status).toBe(401);
    const email = `not-tester-${crypto.randomUUID()}@example.test`;
    const id = await ensureCustomer(email);
    const notTester = await request(app).post('/api/checkout/create-order').set(bearer(signCustomerToken({ id, email }))).send(checkoutBody('MRS-PND-4001'));
    expect(notTester.status).toBe(403);
    expect(notTester.body.error).toBe('PURCHASE_NOT_ENABLED');
    const t = await tester();
    const cod = await request(app).post('/api/checkout/create-order').set(t.auth).send(checkoutBody('MRS-PND-4001', 1, { paymentMethod: 'COD_STUDIO_PICKUP' }));
    expect(cod.status).toBe(422);
    const me = await request(app).get('/api/auth/customer/me').set(t.auth);
    expect(me.body.customer.canPurchase).toBe(true);
    const ok = await request(app).post('/api/checkout/create-order').set(t.auth).send(checkoutBody('MRS-PND-4001'));
    expect(ok.status).toBe(201);
    expect(ok.body.order.customerEmail).toBe(t.email);
    expect(ok.body.order.lineItems[0].priceBreakup).toMatchObject({ metalPurity: expect.any(String), totalInr: expect.any(String) });
  });

  it('asks for PAN from ₹2,00,000, saves it masked on the order and the account, and reuses it', async () => {
    const p = product();
    p.inventoryQuantity = 50;
    const unit = Number(p.currentShopifyPriceInr) || 1;
    const qty = Math.ceil(200000 / unit) + 1;
    const t = await tester();
    const missing = await request(app).post('/api/checkout/create-order').set(t.auth).send(checkoutBody(p.sku, qty));
    expect(missing.status).toBe(422);
    expect(missing.body).toMatchObject({ error: 'PAN_REQUIRED', thresholdInr: 200000 });
    const bad = await request(app).post('/api/checkout/create-order').set(t.auth).send(checkoutBody(p.sku, qty, { pan: 'NOTAPAN1' }));
    expect(bad.status).toBe(400);
    const ok = await request(app).post('/api/checkout/create-order').set(t.auth).send(checkoutBody(p.sku, qty, { pan: 'abcpe1234f' }));
    expect(ok.status).toBe(201);
    const adminView = await request(app).get(`/api/admin/orders/${ok.body.order.id}`).set(bearer(owner()));
    expect(adminView.body.order.buyerPan).toBe('XXXXXX234F');
    expect(JSON.stringify(adminView.body)).not.toMatch(/ABCPE1234F|buyerPanCiphertext/i);
    const reuse = await request(app).post('/api/checkout/create-order').set(t.auth).send(checkoutBody(p.sku, qty));
    expect(reuse.status).toBe(201);
    const under = await request(app).post('/api/checkout/create-order').set((await tester()).auth).send(checkoutBody(p.sku, 1));
    expect(under.status).toBe(201);
  });

  it('refunds through Razorpay; refund.processed settles it, duplicates are ignored, refund.failed reverts it', async () => {
    const p = product();
    p.inventoryQuantity = 5;
    const t = await tester();
    const created = await request(app).post('/api/checkout/create-order').set(t.auth).send(checkoutBody(p.sku));
    const orderId = created.body.order.id as string;
    const paymentId = await pay(t.auth, orderId, created.body.razorpayOrder.id);

    refundStatus = 'pending';
    const refund = await request(app).post(`/api/admin/orders/${orderId}/refund`).set(bearer(owner())).send({ orderId, amountInr: '1000.00', reason: 'Test refund' });
    expect(refund.status, JSON.stringify(refund.body)).toBe(201);
    expect(refundCalls.at(-1)).toEqual({ paymentId, amount: 100000 });
    expect(refund.body.refund.status).toBe('PENDING');
    expect(refund.body.refund.providerRefundId).toMatch(/^rfnd_/);
    expect(refund.body.order.financialStatus).toBe('PARTIALLY_REFUNDED');
    const refundId = refund.body.refund.providerRefundId as string;

    const eventId = `evt_${crypto.randomBytes(6).toString('hex')}`;
    const processed = await webhook('refund.processed', { refund: { entity: { id: refundId, payment_id: paymentId, amount: 100000, currency: 'INR', status: 'processed' } } }, eventId);
    expect(processed.status).toBe(200);
    expect(dbStore.getState().refunds.find((r) => r.providerRefundId === refundId)!.status).toBe('PROCESSED');
    const dup = await webhook('refund.processed', { refund: { entity: { id: refundId, payment_id: paymentId, amount: 100000, currency: 'INR' } } }, eventId);
    expect(dup.body).toMatchObject({ duplicate: true });

    refundStatus = 'pending';
    const second = await request(app).post(`/api/admin/orders/${orderId}/refund`).set(bearer(owner())).send({ orderId, amountInr: '500.00', reason: 'Second' });
    const failedId = second.body.refund.providerRefundId as string;
    await webhook('refund.failed', { refund: { entity: { id: failedId, payment_id: paymentId, amount: 50000, currency: 'INR', status: 'failed' } } });
    expect(dbStore.getState().refunds.find((r) => r.providerRefundId === failedId)!.status).toBe('FAILED');
    expect(dbStore.getState().orders.find((o) => o.id === orderId)!.financialStatus).toBe('PARTIALLY_REFUNDED');

    // Over-refund is refused before Razorpay is called.
    const calls = refundCalls.length;
    const over = await request(app).post(`/api/admin/orders/${orderId}/refund`).set(bearer(owner())).send({ orderId, amountInr: created.body.order.totalPriceInr, reason: 'Too much' });
    expect(over.status).toBe(400);
    expect(refundCalls.length).toBe(calls);

    // A refund made in the Razorpay dashboard is recorded from its webhook.
    const dashboardId = `rfnd_${crypto.randomBytes(7).toString('hex')}`;
    await webhook('refund.processed', { refund: { entity: { id: dashboardId, payment_id: paymentId, amount: 20000, currency: 'INR', status: 'processed' } } });
    expect(dbStore.getState().refunds.find((r) => r.providerRefundId === dashboardId)).toMatchObject({ status: 'PROCESSED', amountInr: '200.00' });
    refundStatus = 'processed';
  });

  it('takes signed webhooks on both /api/webhooks/razorpay and /api/v1/webhooks/razorpay, with one shared de-duplication', async () => {
    const p = product();
    p.inventoryQuantity = 5;
    const t = await tester();
    const created = await request(app).post('/api/checkout/create-order').set(t.auth).send(checkoutBody(p.sku));
    const paymentId = await pay(t.auth, created.body.order.id, created.body.razorpayOrder.id);
    const refundId = `rfnd_${crypto.randomBytes(7).toString('hex')}`;
    const eventId = `evt_${crypto.randomBytes(6).toString('hex')}`;
    const payload = { refund: { entity: { id: refundId, payment_id: paymentId, amount: 10000, currency: 'INR', status: 'processed' } } };
    const v1 = await webhook('refund.processed', payload, eventId, '/api/v1/webhooks/razorpay');
    expect(v1.status, JSON.stringify(v1.body)).toBe(200);
    expect(v1.body.duplicate).not.toBe(true);
    expect(dbStore.getState().refunds.filter((r) => r.providerRefundId === refundId)).toHaveLength(1);
    const legacy = await webhook('refund.processed', payload, eventId, '/api/webhooks/razorpay');
    expect(legacy.status).toBe(200);
    expect(legacy.body).toMatchObject({ duplicate: true });
    expect(dbStore.getState().refunds.filter((r) => r.providerRefundId === refundId)).toHaveLength(1);
    for (const path of ['/api/webhooks/razorpay', '/api/v1/webhooks/razorpay']) {
      const forged = await request(app).post(path).set('content-type', 'application/json').set('x-razorpay-signature', 'bad').send('{"event":"payment.captured"}');
      expect(forged.status).toBe(401);
    }
  });

  it('issues the tax invoice only once the order is paid', async () => {
    const p = product();
    p.inventoryQuantity = 5;
    const t = await tester();
    const created = await request(app).post('/api/checkout/create-order').set(t.auth).send(checkoutBody(p.sku));
    const orderId = created.body.order.id as string;
    const unpaid = await request(app).get(`/api/orders/${orderId}/invoice`).set(t.auth);
    expect(unpaid.status).toBe(409);
    expect(unpaid.body.error).toBe('INVOICE_NOT_AVAILABLE');
    await pay(t.auth, orderId, created.body.razorpayOrder.id);
    const paid = await request(app).get(`/api/orders/${orderId}/invoice`).set(t.auth);
    expect(paid.status).toBe(200);
    expect(paid.body.seller.gstin).toBe('pending');
  });

  it('shows a piece held by an unpaid checkout as Reserved, and as Sold only once it is paid', async () => {
    const p = product();
    for (const o of dbStore.getState().orders) {
      if (o.financialStatus === 'PENDING' && o.lineItems.some((li) => li.sku === p.sku)) o.fulfillmentStatus = 'CANCELLED';
    }
    p.inventoryQuantity = 1;
    const detail = async () => (await request(app).get(`/api/products/${p.handle}`)).body.product;
    const listed = async () => (await request(app).get('/api/products')).body.products.find((x: { sku: string }) => x.sku === p.sku);
    expect((await detail()).stockReserved).toBe(false);

    const t = await tester();
    const created = await request(app).post('/api/checkout/create-order').set(t.auth).send(checkoutBody(p.sku));
    expect(created.status).toBe(201);
    expect(await detail()).toMatchObject({ inventoryQuantity: 0, stockReserved: true });
    expect(await listed()).toMatchObject({ inventoryQuantity: 0, stockReserved: true });

    await pay(t.auth, created.body.order.id, created.body.razorpayOrder.id);
    expect(await detail()).toMatchObject({ inventoryQuantity: 0, stockReserved: false });
    expect(await listed()).toMatchObject({ inventoryQuantity: 0, stockReserved: false });
  });

  it('reserves the piece at checkout, shows it sold when paid, and releases it if payment is abandoned for 30 minutes', async () => {
    const p = product();
    p.inventoryQuantity = 1;
    const t = await tester();
    const created = await request(app).post('/api/checkout/create-order').set(t.auth).send(checkoutBody(p.sku));
    expect(created.status).toBe(201);
    expect(p.inventoryQuantity).toBe(0);
    const second = await request(app).post('/api/checkout/create-order').set((await tester()).auth).send(checkoutBody(p.sku));
    expect(second.status).toBe(409);

    // Abandoned: 31 minutes old, Razorpay order never paid -> released on the next checkout attempt.
    const order = dbStore.getState().orders.find((o) => o.id === created.body.order.id)!;
    order.placedAt = new Date(Date.now() - 31 * 60_000).toISOString();
    remoteOrderStatus = 'attempted';
    const retry = await request(app).post('/api/checkout/create-order').set((await tester()).auth).send(checkoutBody(p.sku));
    expect(retry.status).toBe(201);
    expect(order.fulfillmentStatus).toBe('CANCELLED');
    expect(p.inventoryQuantity).toBe(0);

    // Paid orders keep the piece.
    const paidOrderId = retry.body.order.id as string;
    const pending = dbStore.getState().orders.find((o) => o.id === paidOrderId)!;
    pending.placedAt = new Date(Date.now() - 31 * 60_000).toISOString();
    remoteOrderStatus = 'paid';
    p.inventoryQuantity = 1;
    await new Promise((r) => setTimeout(r, 5));
    const third = await request(app).post('/api/checkout/create-order').set((await tester()).auth).send(checkoutBody(p.sku));
    expect(third.status).toBe(201);
    expect(pending.fulfillmentStatus).not.toBe('CANCELLED');
    remoteOrderStatus = 'attempted';
  });
});
