import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ROLE_PERMISSIONS } from '@mrs/shared';
import { createApp } from '../app.js';
import { dbStore, hashPassword } from '../store/data-store.js';
import { JsonRuntimeBackend } from '../db/runtime-backend.js';
import { sessionIssuedAfterPasswordChange, signAdminToken, signCustomerToken } from '../middleware/auth.js';
import { setMailTransportForTests, type OutgoingEmail } from '../services/mailer.js';
import { decryptPii, encryptPii, isValidPan, maskPan } from '../services/pii-crypto.js';
import { invokeApp } from '../test-support/invoke-app.js';
import { allowedNextStatuses, checkTransition, customerOrderStatus } from './order-status.js';
import { fiscalYearOf, formatInvoiceNumber, invoiceSettingsGaps, isValidGstin, printedGstin, validateInvoiceSettings } from './invoice-settings.js';
import { dashboardSummary, istPeriodStarts } from './account-routes.js';

// --------------------------------------------------------------------------------------------------------------
// Pure rules
// --------------------------------------------------------------------------------------------------------------

describe('order status rules', () => {
  it('only moves forward, and only once paid', () => {
    expect(allowedNextStatuses({ financialStatus: 'PENDING', fulfillmentStatus: 'UNFULFILLED' })).toEqual(['CANCELLED']);
    expect(allowedNextStatuses({ financialStatus: 'PAID', fulfillmentStatus: 'UNFULFILLED' })).toEqual([
      'CONFIRMED', 'IN_PRODUCTION', 'READY', 'SHIPPED', 'DELIVERED', 'CANCELLED',
    ]);
    expect(allowedNextStatuses({ financialStatus: 'PAID', fulfillmentStatus: 'READY' })).toEqual(['SHIPPED', 'DELIVERED', 'CANCELLED']);
    expect(allowedNextStatuses({ financialStatus: 'PAID', fulfillmentStatus: 'SHIPPED' })).toEqual(['DELIVERED']);
    expect(allowedNextStatuses({ financialStatus: 'PAID', fulfillmentStatus: 'DELIVERED' })).toEqual([]);
    expect(allowedNextStatuses({ financialStatus: 'REFUNDED', fulfillmentStatus: 'UNFULFILLED' })).toEqual([]);
    // Legacy PROCESSING ranks as In production.
    expect(allowedNextStatuses({ financialStatus: 'PAID', fulfillmentStatus: 'PROCESSING' })).toEqual(['READY', 'SHIPPED', 'DELIVERED', 'CANCELLED']);
  });

  it('explains why a transition is refused', () => {
    expect(checkTransition({ financialStatus: 'PENDING', fulfillmentStatus: 'UNFULFILLED' }, 'CONFIRMED', undefined)).toMatchObject({ ok: false, code: 'ORDER_NOT_PAID' });
    expect(checkTransition({ financialStatus: 'PAID', fulfillmentStatus: 'READY' }, 'CONFIRMED', undefined)).toMatchObject({ ok: false, code: 'INVALID_STATE_TRANSITION' });
    expect(checkTransition({ financialStatus: 'PAID', fulfillmentStatus: 'READY' }, 'SHIPPED', ' ')).toMatchObject({ ok: false, code: 'TRACKING_NUMBER_REQUIRED' });
    expect(checkTransition({ financialStatus: 'PAID', fulfillmentStatus: 'READY' }, 'SHIPPED', 'AWB123')).toEqual({ ok: true });
    expect(checkTransition({ financialStatus: 'PAID', fulfillmentStatus: 'CANCELLED' }, 'CONFIRMED', undefined)).toMatchObject({ ok: false, code: 'INVALID_STATE_TRANSITION' });
  });

  it('derives the single status the customer sees', () => {
    expect(customerOrderStatus({ financialStatus: 'PENDING', fulfillmentStatus: 'UNFULFILLED' })).toBe('Pending payment');
    expect(customerOrderStatus({ financialStatus: 'PAID', fulfillmentStatus: 'UNFULFILLED' })).toBe('Paid');
    expect(customerOrderStatus({ financialStatus: 'PAID', fulfillmentStatus: 'IN_PRODUCTION' })).toBe('In production');
    expect(customerOrderStatus({ financialStatus: 'PAID', fulfillmentStatus: 'SHIPPED' })).toBe('Shipped');
    expect(customerOrderStatus({ financialStatus: 'PAID', fulfillmentStatus: 'CANCELLED' })).toBe('Cancelled');
    expect(customerOrderStatus({ financialStatus: 'REFUNDED', fulfillmentStatus: 'CANCELLED' })).toBe('Refunded');
  });
});

/** Builds a checksum-valid GSTIN from its first 14 characters (independent re-statement of the mod-36 rule). */
function withCheckDigit(first14: string): string {
  const chars = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  let sum = 0;
  [...first14].forEach((c, i) => {
    const p = chars.indexOf(c) * (i % 2 ? 2 : 1);
    sum += Math.floor(p / 36) + (p % 36);
  });
  return first14 + chars[(36 - (sum % 36)) % 36];
}

describe('invoice settings', () => {
  const valid = withCheckDigit('27ABCDE1234F1Z');

  it('validates GSTIN format and check digit', () => {
    expect(isValidGstin(valid)).toBe(true);
    const wrongCheck = valid.slice(0, 14) + (valid[14] === 'A' ? 'B' : 'A');
    expect(isValidGstin(wrongCheck)).toBe(false);
    expect(isValidGstin('27ABCDE1234F1Y5')).toBe(false);
    expect(isValidGstin('')).toBe(false);
  });

  it('prints "pending" until a valid GSTIN is saved, and lists what is missing', () => {
    expect(printedGstin({ gstin: '' })).toBe('pending');
    expect(printedGstin({ gstin: valid })).toBe(valid);
    const empty = { legalName: '', gstin: '', registeredAddress: '', state: '', stateCode: '' };
    expect(invoiceSettingsGaps(empty)).toEqual(['GSTIN', 'Legal name', 'Registered address', 'State and state code']);
    expect(invoiceSettingsGaps({ legalName: 'X Pvt Ltd', gstin: valid, registeredAddress: 'Addr', state: 'Maharashtra', stateCode: '27' })).toEqual([]);
  });

  it('rejects a state code that does not match the GSTIN, and bad HSN / formats', () => {
    const base = { legalName: '', gstin: valid, registeredAddress: '', state: '', stateCode: '29', hsnCode: '711319', numberFormat: 'MRS/{FY}/{0001}' };
    const r = validateInvoiceSettings(base);
    expect(r.ok).toBe(false);
    expect(!r.ok && r.errors.stateCode).toMatch(/27/);
    expect(validateInvoiceSettings({ ...base, stateCode: '27', hsnCode: '7113199' }).ok).toBe(false);
    expect(validateInvoiceSettings({ ...base, stateCode: '27', numberFormat: 'MRS-{0001}' }).ok).toBe(false);
    expect(validateInvoiceSettings({ ...base, stateCode: '27' }).ok).toBe(true);
  });

  it('numbers invoices per Indian financial year, resetting on 1 April (IST)', () => {
    expect(fiscalYearOf(new Date('2026-03-31T18:29:59Z'))).toBe('2025-26'); // 23:59:59 IST on 31 March
    expect(fiscalYearOf(new Date('2026-03-31T18:30:00Z'))).toBe('2026-27'); // 00:00 IST on 1 April
    expect(fiscalYearOf(new Date('2027-01-15T10:00:00Z'))).toBe('2026-27');
    expect(formatInvoiceNumber('MRS/{FY}/{0001}', '2026-27', 7)).toBe('MRS/2026-27/0007');
    expect(formatInvoiceNumber('MRS/{FY}/{0001}', '2026-27', 12345)).toBe('MRS/2026-27/12345');
  });
});

describe('PAN and sessions', () => {
  it('validates, encrypts and masks PAN', () => {
    expect(isValidPan('abcpe1234f')).toBe(true);
    expect(isValidPan('ABCDE1234F')).toBe(false); // 4th character must be a holder type (P, C, H, F, ...)
    expect(isValidPan('ABCP1234F')).toBe(false);
    const env = { PII_ENCRYPTION_KEY: crypto.randomBytes(32).toString('hex') };
    const stored = encryptPii('ABCPE1234F', env);
    expect(stored).not.toContain('ABCPE1234F');
    expect(decryptPii(stored, env)).toBe('ABCPE1234F');
    expect(() => decryptPii(stored, { PII_ENCRYPTION_KEY: crypto.randomBytes(32).toString('hex') })).toThrow();
    expect(maskPan('234F')).toBe('XXXXXX234F');
  });

  it('rejects sessions issued before the last password change', () => {
    const changed = '2026-12-10T10:00:00.500Z';
    const changedSec = Math.floor(Date.parse(changed) / 1000);
    expect(sessionIssuedAfterPasswordChange(changedSec - 1, changed)).toBe(false);
    expect(sessionIssuedAfterPasswordChange(changedSec, changed)).toBe(true);
    expect(sessionIssuedAfterPasswordChange(undefined, changed)).toBe(false);
    expect(sessionIssuedAfterPasswordChange(1, undefined)).toBe(true);
  });

  it('computes IST day and month starts', () => {
    const { dayStart, monthStart } = istPeriodStarts(new Date('2026-12-10T20:00:00Z')); // 01:30 IST on 11 Dec
    expect(dayStart.toISOString()).toBe('2026-12-10T18:30:00.000Z');
    expect(monthStart.toISOString()).toBe('2026-11-30T18:30:00.000Z');
  });
});

// --------------------------------------------------------------------------------------------------------------
// Routes (JSON backend)
// --------------------------------------------------------------------------------------------------------------

describe('customer account and admin routes', () => {
  const sent: OutgoingEmail[] = [];
  const saved: Record<string, string | undefined> = {};
  const app = createApp(dbStore);
  const backend = new JsonRuntimeBackend(dbStore);
  const owner = () =>
    signAdminToken({ id: 'usr-owner-1', email: 'owner@mangalroyalstudio.com', role: 'OWNER', permissions: [...ROLE_PERMISSIONS.OWNER] });
  const manager = () =>
    signAdminToken({ id: 'usr-manager-1', email: 'manager@mangalroyalstudio.com', role: 'MANAGER', permissions: [...ROLE_PERMISSIONS.MANAGER] });
  const PASSWORD = 'FirstPassword#2026';

  async function newCustomer(tag: string) {
    const email = `acct-${tag}-${crypto.randomUUID().slice(0, 8)}@test.invalid`;
    const c = await backend.createCustomer({
      email,
      firstName: 'Asha',
      lastName: 'Test',
      phone: '+919820911223',
      passwordHash: hashPassword(PASSWORD),
      emailVerified: true,
    });
    return { id: c.id, email, token: signCustomerToken({ id: c.id, email }) };
  }
  const as = (token: string) => ({ Authorization: `Bearer ${token}` });
  const lastToken = () => /#token=([A-Za-z0-9_-]+)/.exec(sent.at(-1)?.html || '')?.[1];

  beforeAll(() => {
    for (const k of ['STOREFRONT_PUBLIC_URL', 'PII_ENCRYPTION_KEY', 'STORE_NOTIFY_EMAIL']) saved[k] = process.env[k];
    process.env.STOREFRONT_PUBLIC_URL = 'https://shop.test.invalid';
    process.env.STORE_NOTIFY_EMAIL = 'store@test.invalid';
    delete process.env.PII_ENCRYPTION_KEY;
    setMailTransportForTests(async (m) => {
      sent.push(m);
    });
  });
  afterAll(() => {
    setMailTransportForTests(null);
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  it('password reset: one-time emailed link, ends old sessions, no account enumeration', async () => {
    const c = await newCustomer('reset');
    const unknown = await invokeApp(app, { method: 'POST', url: '/api/auth/password/forgot', body: { email: 'nobody@test.invalid' } });
    expect(unknown.status).toBe(202);
    const before = sent.length;

    const forgot = await invokeApp(app, { method: 'POST', url: '/api/auth/password/forgot', body: { email: c.email } });
    expect(forgot.status).toBe(202);
    expect(forgot.body.message).toBe(unknown.body.message);
    expect(sent.length).toBe(before + 1);
    const token = lastToken()!;
    expect(token).toBeTruthy();
    expect(sent.at(-1)!.html).toContain('https://shop.test.invalid/account/reset-password#token=');

    // A second request inside the cooldown sends nothing new.
    await invokeApp(app, { method: 'POST', url: '/api/auth/password/forgot', body: { email: c.email } });
    expect(sent.length).toBe(before + 1);

    expect((await invokeApp(app, { method: 'GET', url: '/api/account/profile', headers: as(c.token) })).status).toBe(200);
    const weak = await invokeApp(app, { method: 'POST', url: '/api/auth/password/reset', body: { token, password: 'short' } });
    expect(weak.status).toBe(400);

    await new Promise((r) => setTimeout(r, 1100)); // the old session's iat is now strictly before the change
    const reset = await invokeApp(app, { method: 'POST', url: '/api/auth/password/reset', body: { token, password: 'SecondPassword#2026' } });
    expect(reset.status).toBe(200);
    expect((await invokeApp(app, { method: 'GET', url: '/api/account/profile', headers: as(c.token) })).status).toBe(401);

    const reuse = await invokeApp(app, { method: 'POST', url: '/api/auth/password/reset', body: { token, password: 'ThirdPassword#2026' } });
    expect(reuse.status).toBe(400);

    const oldLogin = await invokeApp(app, { method: 'POST', url: '/api/auth/customer/login', body: { email: c.email, password: PASSWORD } });
    expect(oldLogin.status).toBe(401);
    const newLogin = await invokeApp(app, { method: 'POST', url: '/api/auth/customer/login', body: { email: c.email, password: 'SecondPassword#2026' } });
    expect(newLogin.status).toBe(200);
    expect((await backend.listAuditLogs()).some((l) => l.action === 'CUSTOMER_PASSWORD_RESET' && l.entityId === c.id)).toBe(true);
  });

  it('profile and PAN: validated, PAN stored encrypted and shown masked', async () => {
    const c = await newCustomer('pan');
    const bad = await invokeApp(app, { method: 'PUT', url: '/api/account/profile', headers: as(c.token), body: { firstName: 'A', lastName: 'B', phone: '12345' } });
    expect(bad.status).toBe(400);
    const ok = await invokeApp(app, { method: 'PUT', url: '/api/account/profile', headers: as(c.token), body: { firstName: 'Asha', lastName: 'Rao', phone: '098209 11224' } });
    expect(ok.status).toBe(200);
    expect(ok.body.customer.phone).toBe('+919820911224');

    expect((await invokeApp(app, { method: 'PUT', url: '/api/account/pan', headers: as(c.token), body: { pan: 'NOTAPAN' } })).status).toBe(400);
    expect((await invokeApp(app, { method: 'PUT', url: '/api/account/pan', headers: as(c.token), body: { pan: 'ABCPE1234F' } })).status).toBe(503);

    process.env.PII_ENCRYPTION_KEY = crypto.randomBytes(32).toString('hex');
    try {
      const saved = await invokeApp(app, { method: 'PUT', url: '/api/account/pan', headers: as(c.token), body: { pan: 'abcpe1234f' } });
      expect(saved.status).toBe(200);
      expect(saved.body.pan).toBe('XXXXXX234F');
      const record = dbStore.getState().customers.find((x) => x.id === c.id)!;
      expect(record.panCiphertext).toBeTruthy();
      expect(JSON.stringify(record)).not.toContain('ABCPE1234F');
      const profile = await invokeApp(app, { method: 'GET', url: '/api/account/profile', headers: as(c.token) });
      expect(profile.body.customer.pan).toBe('XXXXXX234F');
      expect(JSON.stringify(profile.body)).not.toContain('ABCPE');
    } finally {
      delete process.env.PII_ENCRYPTION_KEY;
    }
  });

  it('saved addresses: one default, owner-only edits', async () => {
    const c = await newCustomer('addr');
    const other = await newCustomer('addr-other');
    const addr = { fullName: 'Asha Rao', phone: '9820911223', line1: '12 Marine Drive', city: 'Mumbai', state: 'Maharashtra', pincode: '400020' };
    const first = await invokeApp(app, { method: 'POST', url: '/api/account/addresses', headers: as(c.token), body: addr });
    expect(first.status).toBe(201);
    expect(first.body.address.isDefault).toBe(true);
    const second = await invokeApp(app, { method: 'POST', url: '/api/account/addresses', headers: as(c.token), body: { ...addr, line1: '9 Hill Road', isDefault: true } });
    expect(second.body.addresses.filter((a: { isDefault: boolean }) => a.isDefault)).toHaveLength(1);
    expect(second.body.addresses[0].line1).toBe('9 Hill Road');
    expect((await invokeApp(app, { method: 'POST', url: '/api/account/addresses', headers: as(c.token), body: { ...addr, pincode: '12345' } })).status).toBe(400);

    const id = first.body.address.id;
    expect((await invokeApp(app, { method: 'PUT', url: `/api/account/addresses/${id}`, headers: as(other.token), body: addr })).status).toBe(404);
    expect((await invokeApp(app, { method: 'DELETE', url: `/api/account/addresses/${id}`, headers: as(other.token) })).status).toBe(404);
    const del = await invokeApp(app, { method: 'DELETE', url: `/api/account/addresses/${second.body.address.id}`, headers: as(c.token) });
    expect(del.body.addresses).toHaveLength(1);
    expect(del.body.addresses[0].isDefault).toBe(true);
  });

  it('account wishlist: merges handles/SKUs and ignores unknown products', async () => {
    const c = await newCustomer('wish');
    const product = dbStore.getState().products[0]!;
    const merged = await invokeApp(app, {
      method: 'POST',
      url: '/api/account/wishlist',
      headers: as(c.token),
      body: { add: [product.handle, 'no-such-product'] },
    });
    expect(merged.status).toBe(200);
    expect(merged.body.skus).toEqual([product.sku]);
    expect(merged.body.handles).toEqual([product.handle]);
    const removed = await invokeApp(app, { method: 'POST', url: '/api/account/wishlist', headers: as(c.token), body: { remove: [product.sku] } });
    expect(removed.body.skus).toEqual([]);
  });

  it('admin customer view: wishlist, sign-up method, PAN masked; list carries method and no reset-token fields', async () => {
    const c = await newCustomer('adminview');
    const product = dbStore.getState().products[0]!;
    await invokeApp(app, { method: 'POST', url: '/api/account/wishlist', headers: as(c.token), body: { add: [product.handle] } });
    const view = await invokeApp(app, { method: 'GET', url: `/api/admin/customers/${c.id}/profile`, headers: as(owner()) });
    expect(view.status).toBe(200);
    expect(view.body.customer.signUpMethod).toBe('Email & password');
    expect(view.body.wishlist).toEqual([expect.objectContaining({ handle: product.handle, sku: product.sku, title: product.title })]);
    const list = await invokeApp(app, { method: 'GET', url: `/api/admin/customers?search=${encodeURIComponent(c.email)}`, headers: as(owner()) });
    const row = list.body.customers.find((x: { id: string }) => x.id === c.id);
    expect(row.signUpMethod).toBe('Email & password');
    expect(row).not.toHaveProperty('passwordHash');
    expect(row).not.toHaveProperty('passwordResetTokenHash');
    const refunds = await invokeApp(app, { method: 'GET', url: '/api/admin/refunds', headers: as(owner()) });
    expect(refunds.status).toBe(200);
    expect(Array.isArray(refunds.body.refunds)).toBe(true);
    expect((await invokeApp(app, { method: 'GET', url: '/api/admin/refunds' })).status).toBe(401);
  });

  it('deletion request: password-confirmed, idempotent, admin completes by anonymising', async () => {
    const c = await newCustomer('del');
    expect((await invokeApp(app, { method: 'POST', url: '/api/account/deletion-request', headers: as(c.token), body: { password: 'wrong' } })).status).toBe(401);
    const req1 = await invokeApp(app, { method: 'POST', url: '/api/account/deletion-request', headers: as(c.token), body: { password: PASSWORD, reason: 'Not needed' } });
    expect(req1.status).toBe(201);
    expect(sent.at(-1)!.to).toBe('store@test.invalid');
    const req2 = await invokeApp(app, { method: 'POST', url: '/api/account/deletion-request', headers: as(c.token), body: { password: PASSWORD } });
    expect(req2.body.idempotent).toBe(true);

    const list = await invokeApp(app, { method: 'GET', url: '/api/admin/account-deletion-requests', headers: as(owner()) });
    const request = list.body.requests.find((r: { customerId: string }) => r.customerId === c.id);
    expect(request.status).toBe('OPEN');
    const noConfirm = await invokeApp(app, { method: 'POST', url: `/api/admin/account-deletion-requests/${request.id}/resolve`, headers: as(owner()), body: { status: 'COMPLETED' } });
    expect(noConfirm.status).toBe(400);
    const byManager = await invokeApp(app, { method: 'POST', url: `/api/admin/account-deletion-requests/${request.id}/resolve`, headers: as(manager()), body: { status: 'COMPLETED', confirm: true } });
    expect(byManager.status).toBe(403);
    const done = await invokeApp(app, { method: 'POST', url: `/api/admin/account-deletion-requests/${request.id}/resolve`, headers: as(owner()), body: { status: 'COMPLETED', confirm: true } });
    expect(done.status).toBe(200);

    const record = dbStore.getState().customers.find((x) => x.id === c.id)!;
    expect(record.email).toBe(`deleted-${c.id}@deleted.invalid`);
    expect(record.isActive).toBe(false);
    expect(record.phone).toBeUndefined();
    expect((await invokeApp(app, { method: 'POST', url: '/api/auth/customer/login', body: { email: c.email, password: PASSWORD } })).status).toBe(401);
    expect((await invokeApp(app, { method: 'GET', url: '/api/account/profile', headers: as(c.token) })).status).toBe(401);
    expect((await backend.listAuditLogs()).some((l) => l.action === 'CUSTOMER_ACCOUNT_DELETED' && l.entityId === request.id)).toBe(true);
  });

  it('purchase testers: owner-managed list, reflected on the customer profile', async () => {
    const c = await newCustomer('tester');
    expect((await invokeApp(app, { method: 'POST', url: '/api/admin/purchase-testers', headers: as(manager()), body: { email: c.email } })).status).toBe(403);
    const add = await invokeApp(app, { method: 'POST', url: '/api/admin/purchase-testers', headers: as(owner()), body: { email: c.email.toUpperCase(), note: 'Owner test account' } });
    expect(add.status).toBe(201);
    expect(add.body.tester.email).toBe(c.email);
    const profile = await invokeApp(app, { method: 'GET', url: '/api/account/profile', headers: as(c.token) });
    expect(profile.body.purchaseTester).toBe(true);
    const adminView = await invokeApp(app, { method: 'GET', url: `/api/admin/customers/${c.id}/profile`, headers: as(owner()) });
    expect(adminView.body.customer.purchaseTester).toBe(true);
    expect(adminView.body.customer.emailVerified).toBe(true);
    const removed = await invokeApp(app, { method: 'DELETE', url: `/api/admin/purchase-testers/${encodeURIComponent(c.email)}`, headers: as(owner()) });
    expect(removed.status).toBe(200);
    expect((await invokeApp(app, { method: 'GET', url: '/api/account/profile', headers: as(c.token) })).body.purchaseTester).toBe(false);
  });

  it('demo switch CHECKOUT_TEST_OPEN_TO_ALL: any signed-in account can buy (test mode only); off by default', async () => {
    const c = await newCustomer('demo-open');
    const me = () => invokeApp(app, { method: 'GET', url: '/api/auth/customer/me', headers: as(c.token) });
    expect((await me()).body.customer).toMatchObject({ canPurchase: false, checkoutMode: 'TEST_TESTERS_ONLY' });
    const previous = process.env.CHECKOUT_TEST_OPEN_TO_ALL;
    process.env.CHECKOUT_TEST_OPEN_TO_ALL = 'true';
    try {
      expect((await me()).body.customer).toMatchObject({ canPurchase: true, checkoutMode: 'TEST_OPEN_DEMO' });
    } finally {
      if (previous === undefined) delete process.env.CHECKOUT_TEST_OPEN_TO_ALL;
      else process.env.CHECKOUT_TEST_OPEN_TO_ALL = previous;
    }
    expect((await me()).body.customer).toMatchObject({ canPurchase: false, checkoutMode: 'TEST_TESTERS_ONLY' });
  });

  it('invoice settings: no hard-coded GSTIN; "pending" until entered; validated and audited', async () => {
    const order = (await backend.listOrders())[0]!;
    const before = await invokeApp(app, { method: 'GET', url: `/api/orders/${order.id}/invoice`, headers: as(owner()) });
    expect(before.status).toBe(200);
    expect(before.body.seller.gstin).toBe('pending');
    expect(JSON.stringify(before.body)).not.toContain('27AABCM1975R1Z6');

    const settings = await invokeApp(app, { method: 'GET', url: '/api/admin/settings/invoice', headers: as(owner()) });
    expect(settings.body.liveSwitchAllowed).toBe(false);
    expect(settings.body.settings.hsnCode).toBe('711319');
    expect(settings.body.settings.numberFormat).toBe('MRS/{FY}/{0001}');

    const bad = await invokeApp(app, { method: 'PUT', url: '/api/admin/settings/invoice', headers: as(owner()), body: { gstin: '27AABCM1975R1Z6X' } });
    expect(bad.status).toBe(400);
    expect((await invokeApp(app, { method: 'PUT', url: '/api/admin/settings/invoice', headers: as(manager()), body: {} })).status).toBe(403);

    const gstin = withCheckDigit('27ABCDE1234F1Z');
    const saved = await invokeApp(app, {
      method: 'PUT',
      url: '/api/admin/settings/invoice',
      headers: as(owner()),
      body: { legalName: 'Test Jewels Pvt Ltd', gstin, registeredAddress: '1 Test Road, Mumbai 400001', state: 'Maharashtra', stateCode: '27' },
    });
    expect(saved.status).toBe(200);
    expect(saved.body.liveSwitchAllowed).toBe(true);
    const after = await invokeApp(app, { method: 'GET', url: `/api/orders/${order.id}/invoice`, headers: as(owner()) });
    expect(after.body.seller.gstin).toBe(gstin);
    expect((await backend.listAuditLogs()).some((l) => l.action === 'INVOICE_SETTINGS_UPDATED')).toBe(true);
  });

  it('product page settings: public defaults, validated owner-only save with audit', async () => {
    const pub = await invokeApp(app, { method: 'GET', url: '/api/public/product-page-settings' });
    expect(pub.status).toBe(200);
    expect(pub.body.settings).toEqual({
      dispatchTimeText: '',
      exchangePercent: 100,
      buybackPercent: 80,
      showExchangeValue: false,
      standardMakingChargePerGramInr: 8500,
      standardDiamondRatePerCaratInr: 35000,
      showStandardRateComparison: true,
      show3dViewer: false,
    });
    const body = { ...pub.body.settings, dispatchTimeText: 'Ships in 2–4 business days', buybackPercent: 75, show3dViewer: true };
    expect((await invokeApp(app, { method: 'PUT', url: '/api/admin/settings/product-page', headers: as(manager()), body })).status).toBe(403);
    expect((await invokeApp(app, { method: 'PUT', url: '/api/admin/settings/product-page', body })).status).toBe(401);
    const bad = await invokeApp(app, { method: 'PUT', url: '/api/admin/settings/product-page', headers: as(owner()), body: { ...body, exchangePercent: 120 } });
    expect(bad.status).toBe(400);
    const saved = await invokeApp(app, { method: 'PUT', url: '/api/admin/settings/product-page', headers: as(owner()), body });
    expect(saved.status).toBe(200);
    expect(saved.body.settings).toMatchObject({ dispatchTimeText: 'Ships in 2–4 business days', buybackPercent: 75 });
    const after = await invokeApp(app, { method: 'GET', url: '/api/public/product-page-settings' });
    expect(after.body.settings.buybackPercent).toBe(75);
    expect(after.body.settings.show3dViewer).toBe(true);
    expect(after.body.settings.updatedBy).toBeUndefined();
    expect((await backend.listAuditLogs()).some((l) => l.action === 'PRODUCT_PAGE_SETTINGS_UPDATED')).toBe(true);
  });

  it('order status: paid-first, forward-only, Shipped needs tracking and emails customer + store', async () => {
    const pending = await backend.createOrderWithInventoryReservation({
      orderNumber: `ACCT-ORD-${Date.now()}`,
      customerEmail: 'buyer@test.invalid',
      customerName: 'Buyer',
      shippingCity: 'Mumbai',
      shippingState: 'Maharashtra',
      shippingPincode: '400001',
      shippingAddressJson: {},
      subtotalPriceInr: '1000.00',
      totalTaxInr: '30.00',
      totalPriceInr: '1030.00',
      lineItems: [],
    });
    const unpaid = await invokeApp(app, { method: 'POST', url: `/api/admin/orders/${pending.id}/status`, headers: as(owner()), body: { status: 'IN_PRODUCTION' } });
    expect(unpaid.status).toBe(409);
    expect(unpaid.body.error).toBe('ORDER_NOT_PAID');

    const paid = (await backend.listOrders()).find((o) => o.financialStatus === 'PAID' && o.fulfillmentStatus === 'UNFULFILLED')!;
    const noTracking = await invokeApp(app, { method: 'POST', url: `/api/admin/orders/${paid.id}/status`, headers: as(owner()), body: { status: 'SHIPPED' } });
    expect(noTracking.body.error).toBe('TRACKING_NUMBER_REQUIRED');

    const before = sent.length;
    const shipped = await invokeApp(app, {
      method: 'POST',
      url: `/api/admin/orders/${paid.id}/status`,
      headers: as(owner()),
      body: { status: 'SHIPPED', trackingNumber: 'AWB998877', carrier: 'BlueDart', note: 'Insured parcel' },
    });
    expect(shipped.status).toBe(200);
    expect(shipped.body.status).toBe('Shipped');
    expect(sent.slice(before).map((m) => m.to)).toEqual([paid.customerEmail, 'store@test.invalid']);
    expect(sent.at(-1)!.text).toContain('AWB998877');

    const note = await invokeApp(app, { method: 'POST', url: `/api/admin/orders/${paid.id}/notes`, headers: as(owner()), body: { note: 'Customer called' } });
    expect(note.status).toBe(201);
    const workflow = await invokeApp(app, { method: 'GET', url: `/api/admin/orders/${paid.id}/workflow`, headers: as(owner()) });
    expect(workflow.body.tracking).toEqual({ trackingNumber: 'AWB998877', carrier: 'BlueDart' });
    expect(workflow.body.events.map((e: { toStatus: string; note: string }) => [e.toStatus, e.note])).toEqual([
      ['SHIPPED', 'Insured parcel'],
      ['SHIPPED', 'Customer called'],
    ]);
    expect(workflow.body.allowedNext).toEqual(['DELIVERED']);
    expect((await backend.listAuditLogs()).filter((l) => l.entityId === paid.id && ['ORDER_STATUS_CHANGED', 'ORDER_NOTE_ADDED'].includes(l.action))).toHaveLength(2);
  });

  it('dashboard summary counts today / this month in IST', () => {
    const now = new Date('2026-12-10T08:00:00Z');
    const orders = [
      { placedAt: '2026-12-10T05:00:00Z', financialStatus: 'PAID', totalPriceInr: '1000.00' },
      { placedAt: '2026-12-10T06:00:00Z', financialStatus: 'PENDING', totalPriceInr: '5000.00' },
      { placedAt: '2026-12-02T06:00:00Z', financialStatus: 'PAID', totalPriceInr: '2000.00' },
      { placedAt: '2026-11-30T17:00:00Z', financialStatus: 'PAID', totalPriceInr: '9999.00' }, // 30 Nov 22:30 IST
    ] as never[];
    const customers = [
      { createdAt: '2026-12-10T02:00:00Z', isActive: true },
      { createdAt: '2026-12-01T02:00:00Z', isActive: true },
    ] as never[];
    const s = dashboardSummary(orders, customers, now);
    expect(s.today).toEqual({ orders: 2, paidOrders: 1, revenueInr: '1000.00', newCustomers: 1 });
    expect(s.thisMonth).toEqual({ orders: 3, paidOrders: 2, revenueInr: '3000.00', newCustomers: 2 });
  });
});
