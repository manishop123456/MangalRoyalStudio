import crypto from 'node:crypto';
import type { Express, NextFunction, Request, RequestHandler, Response } from 'express';
import { z } from 'zod';
import { CustomerPasswordSchema, IndianMobileSchema, ProductPageSettingsSchema } from '@mrs/shared';
import type { PermissionCode } from '@mrs/shared';
import type { RuntimeBackend } from '../db/runtime-backend.js';
import type { CustomerRecord, OrderRecord } from '../store/data-store.js';
import { hashPassword, verifyPassword } from '../store/data-store.js';
import {
  createRateLimiter,
  getJwtSecret,
  requireAuth,
  requireCustomerAuth,
  requirePermission,
  signCustomerToken,
} from '../middleware/auth.js';
import { deriveCsrfToken, issueSessionCookie } from '../middleware/session.js';
import { revokeSessionToken } from '../middleware/token-revocation.js';
import { normalizeEmail, storefrontPublicUrl } from '../services/customer-email-verification.js';
import { isEmailConfigured, renderEmail, sendEmail, storeNotifyAddress } from '../services/mailer.js';
import { encryptPii, isPiiEncryptionConfigured, isValidPan, maskPan, normalisePan } from '../services/pii-crypto.js';
import type { AccountStore, AddressInput } from './account-store.js';
import { allowedNextStatuses, checkTransition, customerOrderStatus, type AdminTargetStatus } from './order-status.js';
import { invoiceSettingsGaps, printedGstin, validateInvoiceSettings } from './invoice-settings.js';

/**
 * Customer-account and admin routes added for accounts + admin visibility:
 *   customer: password reset/change, profile, PAN, saved addresses, account wishlist, deletion request, My Orders
 *   admin:    customer profile, purchase testers, deletion requests, order status/notes/timeline, dashboard,
 *             invoice settings
 * Every admin write and every security-relevant customer action is written to the audit log.
 */

export interface AccountRouteDeps {
  backend: RuntimeBackend;
  store: AccountStore;
}

const asyncHandler =
  (fn: (req: Request, res: Response, next: NextFunction) => Promise<void>): RequestHandler =>
  (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };

const RESET_TOKEN_TTL_MS = 30 * 60 * 1000;
export const STUDIO_WHATSAPP_DISPLAY = '98678 98400';
export const FORGOT_PASSWORD_WHATSAPP_MESSAGE = `WhatsApp us on ${STUDIO_WHATSAPP_DISPLAY} from your registered mobile number and we will send you a one-time reset link.`;
const RESET_RESEND_COOLDOWN_MS = 60 * 1000;

const hashToken = (token: string) => crypto.createHash('sha256').update(token).digest('hex');

const AddressSchema = z.object({
  fullName: z.string().trim().min(2).max(120),
  phone: IndianMobileSchema,
  line1: z.string().trim().min(3).max(50, "Address line 1 must be 50 characters or fewer."),
  line2: z.string().trim().max(50, "Address line 2 must be 50 characters or fewer.").optional().transform((v) => v || undefined),
  city: z.string().trim().min(2).max(80),
  state: z.string().trim().min(2).max(80),
  pincode: z.string().trim().regex(/^[1-9][0-9]{5}$/, 'Enter a 6-digit PIN code.'),
  isDefault: z.boolean().optional(),
});

const ProfileSchema = z.object({
  firstName: z.string().trim().min(1).max(80),
  lastName: z.string().trim().min(1).max(80),
  phone: IndianMobileSchema,
});

const StatusUpdateSchema = z.object({
  status: z.enum(['CONFIRMED', 'IN_PRODUCTION', 'READY', 'SHIPPED', 'DELIVERED', 'CANCELLED']),
  note: z.string().trim().max(500).optional(),
  trackingNumber: z.string().trim().max(60).optional(),
  carrier: z.string().trim().max(60).optional(),
});

const InvoiceSettingsSchema = z.object({
  legalName: z.string().default(''),
  gstin: z.string().default(''),
  registeredAddress: z.string().default(''),
  state: z.string().default(''),
  stateCode: z.string().default(''),
  hsnCode: z.string().default('711319'),
  numberFormat: z.string().default('MRS/{FY}/{0001}'),
});

function validationError(res: Response, error: z.ZodError) {
  res.status(400).json({ error: 'VALIDATION_ERROR', details: error.flatten() });
}

function maskEmail(email: string): string {
  const [local, domain] = email.split('@');
  return local && domain ? `${local.slice(0, 1)}•••@${domain}` : '••••';
}

function maskPhone(phone: string | undefined): string | undefined {
  return phone ? `••••${phone.replace(/\D/g, '').slice(-4)}` : undefined;
}

/** Start of the current day / month in India (IST), as a UTC Date. */
export function istPeriodStarts(now = new Date()): { dayStart: Date; monthStart: Date } {
  const offset = 330 * 60 * 1000;
  const ist = new Date(now.getTime() + offset);
  const dayStart = new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate()) - offset);
  const monthStart = new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), 1) - offset);
  return { dayStart, monthStart };
}

const PAID_LIKE = new Set(['PAID', 'PARTIALLY_REFUNDED']);

export function dashboardSummary(orders: OrderRecord[], customers: CustomerRecord[], now = new Date()) {
  const { dayStart, monthStart } = istPeriodStarts(now);
  const inPeriod = (iso: string, start: Date) => Date.parse(iso) >= start.getTime();
  const period = (start: Date) => {
    const placed = orders.filter((o) => inPeriod(o.placedAt, start));
    const paid = placed.filter((o) => PAID_LIKE.has(o.financialStatus));
    return {
      orders: placed.length,
      paidOrders: paid.length,
      revenueInr: paid.reduce((sum, o) => sum + Number(o.totalPriceInr), 0).toFixed(2),
      newCustomers: customers.filter((c) => c.isActive !== false && inPeriod(c.createdAt, start)).length,
    };
  };
  return { timezone: 'Asia/Kolkata', today: period(dayStart), thisMonth: period(monthStart) };
}

export function registerAccountRoutes(app: Express, deps: AccountRouteDeps): void {
  const { backend, store } = deps;
  const resetRateLimit = createRateLimiter({ windowMs: 15 * 60_000, maxRequests: 10, keyPrefix: 'password-reset' });
  const accountWriteRateLimit = createRateLimiter({ windowMs: 60_000, maxRequests: 30, keyPrefix: 'account-write' });

  const audit = (entry: Parameters<RuntimeBackend['addAuditLog']>[0]) => backend.addAuditLog(entry);
  const has = (req: Request, permission: PermissionCode) => req.adminUser!.permissions.includes(permission);

  const sendBestEffort = async (message: Parameters<typeof sendEmail>[0]): Promise<'sent' | 'not_configured' | 'failed'> => {
    if (!isEmailConfigured()) return 'not_configured';
    try {
      await sendEmail(message);
      return 'sent';
    } catch {
      return 'failed';
    }
  };

  const productIndex = async () => {
    const products = await backend.listProducts();
    const bySkuOrHandle = new Map<string, { sku: string; handle: string }>();
    for (const p of products) {
      bySkuOrHandle.set(p.sku.toLowerCase(), { sku: p.sku, handle: p.handle });
      bySkuOrHandle.set(p.handle.toLowerCase(), { sku: p.sku, handle: p.handle });
    }
    return bySkuOrHandle;
  };

  // -----------------------------------------------------------------------------------------------------------
  // Password reset (signed out) and change (signed in)
  // -----------------------------------------------------------------------------------------------------------

  app.post(
    '/api/auth/password/forgot',
    resetRateLimit,
    asyncHandler(async (req, res) => {
      const parsed = z.object({ email: z.string().trim().toLowerCase().email() }).safeParse(req.body);
      if (!parsed.success) return validationError(res, parsed.error);
      const storefrontUrl = storefrontPublicUrl();
      if (!isEmailConfigured() || !storefrontUrl) {
        // No email yet: the studio sends a one-time link generated in admin (Customers > Generate reset link).
        res.status(200).json({ channel: 'WHATSAPP', whatsapp: STUDIO_WHATSAPP_DISPLAY, message: FORGOT_PASSWORD_WHATSAPP_MESSAGE });
        return;
      }
      const customer = await backend.findCustomerByEmail(normalizeEmail(parsed.data.email));
      const lastSent = customer?.passwordResetLastSentAt ? Date.parse(customer.passwordResetLastSentAt) : 0;
      if (
        customer &&
        customer.isActive !== false &&
        customer.emailVerified === true &&
        customer.passwordHash &&
        Date.now() - lastSent >= RESET_RESEND_COOLDOWN_MS
      ) {
        const token = crypto.randomBytes(32).toString('base64url');
        const now = new Date();
        await store.setPasswordReset(customer.id, hashToken(token), new Date(now.getTime() + RESET_TOKEN_TTL_MS), now);
        const { html, text } = renderEmail({
          heading: 'Reset your password',
          paragraphs: [
            'We received a request to reset the password for your Mangal Royal Studio account.',
            'This link works once and expires in 30 minutes. If you did not ask for it, ignore this email; your password stays the same.',
          ],
          action: { label: 'Choose a new password', url: `${storefrontUrl}/account/reset-password#token=${token}` },
        });
        const outcome = await sendBestEffort({ to: customer.email, subject: 'Reset your Mangal Royal Studio password', html, text });
        await audit({
          actorEmail: customer.email,
          actorRole: 'CUSTOMER',
          action: 'CUSTOMER_PASSWORD_RESET_REQUESTED',
          entityType: 'Customer',
          entityId: customer.id,
          summary: `Password reset link requested (email ${outcome}).`,
        });
      }
      // Same answer whether or not the address has an account.
      res.status(202).json({ message: 'If an account exists for this email, a reset link has been sent.' });
    })
  );

  app.post(
    '/api/auth/password/reset',
    resetRateLimit,
    asyncHandler(async (req, res) => {
      const parsed = z
        .object({ token: z.string().min(20).max(200), password: CustomerPasswordSchema })
        .safeParse(req.body);
      if (!parsed.success) return validationError(res, parsed.error);
      const reset = await store.findPasswordReset(hashToken(parsed.data.token));
      if (!reset || Date.parse(reset.expiresAt) <= Date.now()) {
        res.status(400).json({ error: 'INVALID_RESET_TOKEN', message: 'This reset link is invalid or has expired.' });
        return;
      }
      const customer = await backend.findCustomerById(reset.customerId);
      if (!customer || customer.isActive === false) {
        res.status(400).json({ error: 'INVALID_RESET_TOKEN', message: 'This reset link is invalid or has expired.' });
        return;
      }
      await store.completePasswordChange(customer.id, hashPassword(parsed.data.password), new Date());
      await audit({
        actorEmail: customer.email,
        actorRole: 'CUSTOMER',
        action: 'CUSTOMER_PASSWORD_RESET',
        entityType: 'Customer',
        entityId: customer.id,
        summary: 'Password reset with an emailed link; all earlier sessions ended.',
      });
      const { html, text } = renderEmail({
        heading: 'Your password was changed',
        paragraphs: [
          'The password for your Mangal Royal Studio account was just changed, and you were signed out everywhere.',
          'If this was not you, reply to this email or contact the studio straight away.',
        ],
      });
      await sendBestEffort({ to: customer.email, subject: 'Your Mangal Royal Studio password was changed', html, text });
      res.json({ message: 'Password updated. Please sign in with your new password.' });
    })
  );

  app.post(
    '/api/account/password',
    requireCustomerAuth,
    resetRateLimit,
    asyncHandler(async (req, res) => {
      const parsed = z
        .object({ currentPassword: z.string().min(1).max(128), newPassword: CustomerPasswordSchema })
        .safeParse(req.body);
      if (!parsed.success) return validationError(res, parsed.error);
      const customer = await backend.findCustomerById(req.customerUser!.id);
      if (!customer?.passwordHash || !verifyPassword(parsed.data.currentPassword, customer.passwordHash)) {
        res.status(401).json({ error: 'INVALID_CREDENTIALS', message: 'Your current password is not correct.' });
        return;
      }
      const changedAt = new Date(Math.floor(Date.now() / 1000) * 1000);
      await store.completePasswordChange(customer.id, hashPassword(parsed.data.newPassword), changedAt);
      revokeSessionToken(req.sessionToken);
      const token = signCustomerToken({ id: customer.id, email: customer.email });
      issueSessionCookie(res, 'customer', token);
      await audit({
        actorEmail: customer.email,
        actorRole: 'CUSTOMER',
        action: 'CUSTOMER_PASSWORD_CHANGED',
        entityType: 'Customer',
        entityId: customer.id,
        summary: 'Password changed while signed in; other sessions ended.',
      });
      res.json({ message: 'Password changed.', csrfToken: deriveCsrfToken(token, getJwtSecret()) });
    })
  );

  // -----------------------------------------------------------------------------------------------------------
  // My Account: profile, PAN, addresses, wishlist, deletion request, orders
  // -----------------------------------------------------------------------------------------------------------

  const accountView = async (customer: CustomerRecord) => {
    const [addresses, deletionRequest, tester] = await Promise.all([
      store.listAddresses(customer.id),
      store.findOpenDeletionRequest(customer.id),
      store.isTester(customer.email),
    ]);
    return {
      customer: {
        id: customer.id,
        email: customer.email,
        firstName: customer.firstName,
        lastName: customer.lastName,
        phone: customer.phone ?? null,
        emailVerified: customer.emailVerified === true,
        createdAt: customer.createdAt,
        pan: maskPan(customer.panLast4),
      },
      addresses,
      deletionRequest: deletionRequest
        ? { status: deletionRequest.status, requestedAt: deletionRequest.requestedAt }
        : null,
      purchaseTester: tester,
      panStorageAvailable: isPiiEncryptionConfigured(),
    };
  };

  const currentCustomer = async (req: Request, res: Response): Promise<CustomerRecord | null> => {
    const customer = await backend.findCustomerById(req.customerUser!.id);
    if (!customer || customer.isActive === false) {
      res.status(401).json({ error: 'UNAUTHORIZED', message: 'Customer session is no longer valid.' });
      return null;
    }
    return customer;
  };

  app.get(
    '/api/account/profile',
    requireCustomerAuth,
    asyncHandler(async (req, res) => {
      const customer = await currentCustomer(req, res);
      if (customer) res.json(await accountView(customer));
    })
  );

  app.put(
    '/api/account/profile',
    requireCustomerAuth,
    accountWriteRateLimit,
    asyncHandler(async (req, res) => {
      const parsed = ProfileSchema.safeParse(req.body);
      if (!parsed.success) return validationError(res, parsed.error);
      const customer = await currentCustomer(req, res);
      if (!customer) return;
      await store.updateProfile(customer.id, parsed.data);
      await audit({
        actorEmail: customer.email,
        actorRole: 'CUSTOMER',
        action: 'CUSTOMER_PROFILE_UPDATED',
        entityType: 'Customer',
        entityId: customer.id,
        summary: 'Customer updated their name / phone.',
      });
      res.json(await accountView((await backend.findCustomerById(customer.id))!));
    })
  );

  app.put(
    '/api/account/pan',
    requireCustomerAuth,
    accountWriteRateLimit,
    asyncHandler(async (req, res) => {
      const parsed = z.object({ pan: z.string().trim().max(20) }).safeParse(req.body);
      if (!parsed.success) return validationError(res, parsed.error);
      if (!isValidPan(parsed.data.pan)) {
        res.status(400).json({ error: 'INVALID_PAN', message: 'Enter a valid 10-character PAN, e.g. ABCDE1234F.' });
        return;
      }
      if (!isPiiEncryptionConfigured()) {
        res.status(503).json({ error: 'PAN_STORAGE_UNAVAILABLE', message: 'PAN cannot be saved right now. Please try again later.' });
        return;
      }
      const customer = await currentCustomer(req, res);
      if (!customer) return;
      const pan = normalisePan(parsed.data.pan);
      await store.setPan(customer.id, encryptPii(pan), pan.slice(-4));
      await audit({
        actorEmail: customer.email,
        actorRole: 'CUSTOMER',
        action: 'CUSTOMER_PAN_SAVED',
        entityType: 'Customer',
        entityId: customer.id,
        summary: `PAN saved (ending ${pan.slice(-4)}).`,
      });
      res.json({ pan: maskPan(pan.slice(-4)) });
    })
  );

  app.delete(
    '/api/account/pan',
    requireCustomerAuth,
    accountWriteRateLimit,
    asyncHandler(async (req, res) => {
      const customer = await currentCustomer(req, res);
      if (!customer) return;
      await store.setPan(customer.id, null, null);
      await audit({
        actorEmail: customer.email,
        actorRole: 'CUSTOMER',
        action: 'CUSTOMER_PAN_REMOVED',
        entityType: 'Customer',
        entityId: customer.id,
        summary: 'PAN removed from the account.',
      });
      res.json({ pan: null });
    })
  );

  app.get(
    '/api/account/addresses',
    requireCustomerAuth,
    asyncHandler(async (req, res) => {
      res.json({ addresses: await store.listAddresses(req.customerUser!.id) });
    })
  );

  app.post(
    '/api/account/addresses',
    requireCustomerAuth,
    accountWriteRateLimit,
    asyncHandler(async (req, res) => {
      const parsed = AddressSchema.safeParse(req.body);
      if (!parsed.success) return validationError(res, parsed.error);
      const existing = await store.listAddresses(req.customerUser!.id);
      if (existing.length >= 10) {
        res.status(400).json({ error: 'ADDRESS_LIMIT', message: 'You can save up to 10 addresses.' });
        return;
      }
      const address = await store.addAddress(req.customerUser!.id, parsed.data as AddressInput);
      res.status(201).json({ address, addresses: await store.listAddresses(req.customerUser!.id) });
    })
  );

  app.put(
    '/api/account/addresses/:addressId',
    requireCustomerAuth,
    accountWriteRateLimit,
    asyncHandler(async (req, res) => {
      const parsed = AddressSchema.safeParse(req.body);
      if (!parsed.success) return validationError(res, parsed.error);
      const address = await store.updateAddress(req.customerUser!.id, String(req.params.addressId), parsed.data as AddressInput);
      if (!address) {
        res.status(404).json({ error: 'ADDRESS_NOT_FOUND' });
        return;
      }
      res.json({ address, addresses: await store.listAddresses(req.customerUser!.id) });
    })
  );

  app.delete(
    '/api/account/addresses/:addressId',
    requireCustomerAuth,
    accountWriteRateLimit,
    asyncHandler(async (req, res) => {
      const ok = await store.deleteAddress(req.customerUser!.id, String(req.params.addressId));
      if (!ok) {
        res.status(404).json({ error: 'ADDRESS_NOT_FOUND' });
        return;
      }
      res.json({ addresses: await store.listAddresses(req.customerUser!.id) });
    })
  );

  const wishlistView = async (customerId: string) => {
    const skus = await store.getAccountWishlist(customerId);
    const index = await productIndex();
    const handles = skus.map((sku) => index.get(sku.toLowerCase())?.handle).filter((h): h is string => Boolean(h));
    return { skus, handles };
  };

  app.get(
    '/api/account/wishlist',
    requireCustomerAuth,
    asyncHandler(async (req, res) => {
      res.json(await wishlistView(req.customerUser!.id));
    })
  );

  /** Body: { add?: string[], remove?: string[] } of SKUs or handles. Used for toggles and for merging on sign-in. */
  app.post(
    '/api/account/wishlist',
    requireCustomerAuth,
    accountWriteRateLimit,
    asyncHandler(async (req, res) => {
      const parsed = z
        .object({
          add: z.array(z.string().trim().min(1).max(80)).max(200).default([]),
          remove: z.array(z.string().trim().min(1).max(80)).max(200).default([]),
        })
        .safeParse(req.body ?? {});
      if (!parsed.success) return validationError(res, parsed.error);
      const index = await productIndex();
      const toSkus = (list: string[]) =>
        [...new Set(list.map((v) => index.get(v.toLowerCase())?.sku).filter((v): v is string => Boolean(v)))];
      await store.setAccountWishlist(req.customerUser!.id, toSkus(parsed.data.add), toSkus(parsed.data.remove));
      res.json(await wishlistView(req.customerUser!.id));
    })
  );

  app.post(
    '/api/account/deletion-request',
    requireCustomerAuth,
    resetRateLimit,
    asyncHandler(async (req, res) => {
      const parsed = z
        .object({ password: z.string().min(1).max(128), reason: z.string().trim().max(500).optional() })
        .safeParse(req.body);
      if (!parsed.success) return validationError(res, parsed.error);
      const customer = await currentCustomer(req, res);
      if (!customer) return;
      if (!customer.passwordHash || !verifyPassword(parsed.data.password, customer.passwordHash)) {
        res.status(401).json({ error: 'INVALID_CREDENTIALS', message: 'Your password is not correct.' });
        return;
      }
      const open = await store.findOpenDeletionRequest(customer.id);
      if (open) {
        res.json({ deletionRequest: { status: open.status, requestedAt: open.requestedAt }, idempotent: true });
        return;
      }
      const request = await store.createDeletionRequest(customer.id, customer.email, parsed.data.reason || null);
      await audit({
        actorEmail: customer.email,
        actorRole: 'CUSTOMER',
        action: 'CUSTOMER_DELETION_REQUESTED',
        entityType: 'AccountDeletionRequest',
        entityId: request.id,
        summary: 'Customer asked for their account to be deleted.',
      });
      const notify = storeNotifyAddress();
      if (notify) {
        const { html, text } = renderEmail({
          heading: 'Account deletion request',
          paragraphs: [
            `A customer (${maskEmail(customer.email)}) asked for their account to be deleted.`,
            'Review it in the admin panel under Customers > Deletion requests.',
          ],
        });
        await sendBestEffort({ to: notify, subject: 'Account deletion request', html, text });
      }
      res.status(201).json({ deletionRequest: { status: request.status, requestedAt: request.requestedAt } });
    })
  );

  const orderView = async (order: OrderRecord) => {
    const tracking = await store.getOrderTracking(order.id);
    return {
      id: order.id,
      orderNumber: order.orderNumber,
      placedAt: order.placedAt,
      status: customerOrderStatus(order),
      financialStatus: order.financialStatus,
      fulfillmentStatus: order.fulfillmentStatus,
      totalPriceInr: order.totalPriceInr,
      totalTaxInr: order.totalTaxInr,
      trackingNumber: tracking.trackingNumber,
      carrier: tracking.carrier,
      lineItems: order.lineItems.map(({ sku, title, quantity, purchaseTimePriceInr, metalPurity }) => ({
        sku,
        title,
        quantity,
        purchaseTimePriceInr,
        metalPurity,
      })),
    };
  };

  app.get(
    '/api/account/orders',
    requireCustomerAuth,
    asyncHandler(async (req, res) => {
      const customer = await currentCustomer(req, res);
      if (!customer) return;
      const orders = await backend.listOrdersByCustomer(customer.id, customer.email);
      const sorted = [...orders].sort((a, b) => b.placedAt.localeCompare(a.placedAt));
      res.json({ orders: await Promise.all(sorted.map(orderView)) });
    })
  );

  // -----------------------------------------------------------------------------------------------------------
  // Admin: customers
  // -----------------------------------------------------------------------------------------------------------

  // Admin: one-time password reset link (single use, 30 minutes) to send to the customer by WhatsApp.
  app.post(
    '/api/admin/customers/:customerId/reset-link',
    requireAuth,
    requirePermission('USERS_MANAGE'),
    asyncHandler(async (req, res) => {
      const customer = await backend.findCustomerById(String(req.params.customerId));
      if (!customer || customer.isActive === false) {
        res.status(404).json({ error: 'CUSTOMER_NOT_FOUND', message: 'No active customer with this id.' });
        return;
      }
      const storefrontUrl = storefrontPublicUrl();
      if (!storefrontUrl) {
        res.status(503).json({ error: 'STOREFRONT_URL_MISSING', message: 'STOREFRONT_PUBLIC_URL is not configured.' });
        return;
      }
      const token = crypto.randomBytes(32).toString('base64url');
      const now = new Date();
      const expiresAt = new Date(now.getTime() + RESET_TOKEN_TTL_MS);
      // Replaces any earlier link: only the newest one works.
      await store.setPasswordReset(customer.id, hashToken(token), expiresAt, now);
      await audit({
        actorEmail: req.adminUser!.email,
        actorRole: req.adminUser!.role,
        action: 'CUSTOMER_RESET_LINK_GENERATED',
        entityType: 'Customer',
        entityId: customer.id,
        summary: `One-time password reset link generated for ${customer.email} (expires ${expiresAt.toISOString()}).`,
      });
      res.setHeader('Cache-Control', 'no-store');
      res.status(201).json({ url: `${storefrontUrl}/account/reset-password#token=${token}`, expiresAt: expiresAt.toISOString() });
    })
  );

  app.get(
    '/api/admin/customers/:customerId/profile',
    requireAuth,
    requirePermission('ORDERS_VIEW'),
    asyncHandler(async (req, res) => {
      const id = String(req.params.customerId);
      const customer = (await backend.findCustomerById(id)) || (await backend.findCustomerByEmail(id));
      if (!customer) {
        res.status(404).json({ error: 'CUSTOMER_NOT_FOUND' });
        return;
      }
      const pii = has(req, 'CUSTOMERS_PII_VIEW');
      const [addresses, orders, deletionRequests, tester, wishlist, products] = await Promise.all([
        store.listAddresses(customer.id),
        backend.listOrdersByCustomer(customer.id, customer.email),
        store.listDeletionRequests(),
        store.isTester(customer.email),
        store.getAccountWishlist(customer.id),
        backend.listProducts(),
      ]);
      // The account wishlist stores SKUs (older entries may be handles): match either, case-insensitively.
      const byKey = new Map<string, (typeof products)[number]>();
      for (const p of products) {
        byKey.set(p.sku.toLowerCase(), p);
        byKey.set(p.handle.toLowerCase(), p);
      }
      res.json({
        customer: {
          id: customer.id,
          email: pii ? customer.email : maskEmail(customer.email),
          firstName: pii ? customer.firstName : 'Customer',
          lastName: pii ? customer.lastName : '',
          phone: pii ? customer.phone ?? null : maskPhone(customer.phone) ?? null,
          emailVerified: customer.emailVerified === true,
          isActive: customer.isActive !== false,
          createdAt: customer.createdAt,
          signUpMethod: customer.passwordHash ? 'Email & password' : 'Guest checkout',
          pan: pii ? maskPan(customer.panLast4) : customer.panLast4 ? 'on file' : null,
          totalOrdersCount: customer.totalOrdersCount,
          totalSpentInr: pii ? customer.totalSpentInr : undefined,
          purchaseTester: tester,
        },
        addresses: pii ? addresses : addresses.map((a) => ({ id: a.id, city: '', state: a.state, isDefault: a.isDefault })),
        orders: [...orders]
          .sort((a, b) => b.placedAt.localeCompare(a.placedAt))
          .map((o) => ({
            id: o.id,
            orderNumber: o.orderNumber,
            placedAt: o.placedAt,
            status: customerOrderStatus(o),
            totalPriceInr: o.totalPriceInr,
          })),
        deletionRequests: deletionRequests.filter((d) => d.customerId === customer.id),
        wishlist: wishlist.map((key) => {
          const p = byKey.get(String(key).toLowerCase());
          return { handle: p?.handle ?? key, sku: p?.sku ?? key, title: p?.title ?? null, status: p ? p.status ?? 'ACTIVE' : 'REMOVED' };
        }),
      });
    })
  );

  // Purchase testers: accounts that see online buying while checkout is in test mode.
  app.get(
    '/api/admin/purchase-testers',
    requireAuth,
    requirePermission('SETTINGS_MANAGE'),
    asyncHandler(async (_req, res) => {
      res.json({ testers: await store.listTesters() });
    })
  );

  app.post(
    '/api/admin/purchase-testers',
    requireAuth,
    requirePermission('SETTINGS_MANAGE'),
    asyncHandler(async (req, res) => {
      const parsed = z
        .object({ email: z.string().trim().toLowerCase().email(), note: z.string().trim().max(200).optional() })
        .safeParse(req.body);
      if (!parsed.success) return validationError(res, parsed.error);
      const tester = await store.addTester(parsed.data.email, req.adminUser!.email, parsed.data.note || null);
      await audit({
        actorEmail: req.adminUser!.email,
        actorRole: req.adminUser!.role,
        action: 'PURCHASE_TESTER_ADDED',
        entityType: 'PurchaseTester',
        entityId: tester.email,
        summary: `Added ${tester.email} to the purchase tester list.`,
      });
      res.status(201).json({ tester, testers: await store.listTesters() });
    })
  );

  app.delete(
    '/api/admin/purchase-testers/:email',
    requireAuth,
    requirePermission('SETTINGS_MANAGE'),
    asyncHandler(async (req, res) => {
      const email = normalizeEmail(String(req.params.email));
      const removed = await store.removeTester(email);
      if (!removed) {
        res.status(404).json({ error: 'TESTER_NOT_FOUND' });
        return;
      }
      await audit({
        actorEmail: req.adminUser!.email,
        actorRole: req.adminUser!.role,
        action: 'PURCHASE_TESTER_REMOVED',
        entityType: 'PurchaseTester',
        entityId: email,
        summary: `Removed ${email} from the purchase tester list.`,
      });
      res.json({ testers: await store.listTesters() });
    })
  );

  // Account deletion requests
  app.get(
    '/api/admin/account-deletion-requests',
    requireAuth,
    requirePermission('ORDERS_VIEW'),
    asyncHandler(async (req, res) => {
      const pii = has(req, 'CUSTOMERS_PII_VIEW');
      const requests = await store.listDeletionRequests();
      res.json({ requests: requests.map((r) => (pii ? r : { ...r, email: maskEmail(r.email) })) });
    })
  );

  app.post(
    '/api/admin/account-deletion-requests/:requestId/resolve',
    requireAuth,
    requirePermission('CUSTOMERS_PII_VIEW'),
    asyncHandler(async (req, res) => {
      const parsed = z
        .object({
          status: z.enum(['COMPLETED', 'REJECTED']),
          note: z.string().trim().max(500).optional(),
          confirm: z.literal(true),
        })
        .safeParse(req.body);
      if (!parsed.success) return validationError(res, parsed.error);
      const id = String(req.params.requestId);
      const request = (await store.listDeletionRequests()).find((r) => r.id === id);
      if (!request || request.status !== 'OPEN') {
        res.status(404).json({ error: 'REQUEST_NOT_OPEN', message: 'No open deletion request with that id.' });
        return;
      }
      if (parsed.data.status === 'COMPLETED' && request.customerId) {
        await store.anonymiseCustomer(request.customerId);
      }
      const resolved = await store.resolveDeletionRequest(id, parsed.data.status, req.adminUser!.email, parsed.data.note || null);
      await audit({
        actorEmail: req.adminUser!.email,
        actorRole: req.adminUser!.role,
        action: parsed.data.status === 'COMPLETED' ? 'CUSTOMER_ACCOUNT_DELETED' : 'CUSTOMER_DELETION_REJECTED',
        entityType: 'AccountDeletionRequest',
        entityId: id,
        summary:
          parsed.data.status === 'COMPLETED'
            ? 'Account deleted: personal data removed and login disabled; orders kept for tax records.'
            : `Deletion request rejected${parsed.data.note ? `: ${parsed.data.note}` : ''}.`,
      });
      res.json({ request: resolved });
    })
  );

  // -----------------------------------------------------------------------------------------------------------
  // Admin: orders (status flow, notes, timeline)
  // -----------------------------------------------------------------------------------------------------------

  const findOrder = async (req: Request, res: Response) => {
    const order = await backend.findOrderByIdOrNumber(String(req.params.orderId));
    if (!order) res.status(404).json({ error: 'ORDER_NOT_FOUND' });
    return order;
  };

  app.get(
    '/api/admin/orders/:orderId/workflow',
    requireAuth,
    requirePermission('ORDERS_VIEW'),
    asyncHandler(async (req, res) => {
      const order = await findOrder(req, res);
      if (!order) return;
      const [events, tracking] = await Promise.all([store.listOrderEvents(order.id), store.getOrderTracking(order.id)]);
      res.json({
        status: customerOrderStatus(order),
        allowedNext: allowedNextStatuses(order),
        events,
        tracking,
      });
    })
  );

  const handleStatusUpdate = asyncHandler(async (req, res) => {
    const parsed = StatusUpdateSchema.safeParse(req.body);
    if (!parsed.success) return validationError(res, parsed.error);
    const order = await findOrder(req, res);
    if (!order) return;
    const { status, note, trackingNumber, carrier } = parsed.data;
    const check = checkTransition(order, status as AdminTargetStatus, trackingNumber);
    if (!check.ok) {
      res.status(409).json({ error: check.code, message: check.message });
      return;
    }
    const previous = order.fulfillmentStatus;
    const updated = await backend.updateOrderStatus({
      orderId: order.id,
      newStatus: status,
      reason: note,
      actorEmail: req.adminUser!.email,
      actorRole: req.adminUser!.role,
      trackingNumber,
      carrier,
    });
    if (status === 'SHIPPED' && trackingNumber) await store.setOrderTracking(order.id, trackingNumber, carrier || null);
    await store.addOrderEvent({
      orderId: order.id,
      fromStatus: previous,
      toStatus: status,
      note: note || null,
      trackingNumber: trackingNumber || null,
      carrier: carrier || null,
      actorEmail: req.adminUser!.email,
      actorRole: req.adminUser!.role,
    });

    let emailOutcome: string | undefined;
    if (status === 'SHIPPED') {
      const storefrontUrl = storefrontPublicUrl();
      const { html, text } = renderEmail({
        heading: `Your order ${order.orderNumber} has shipped`,
        paragraphs: [
          `Your Mangal Royal Studio order ${order.orderNumber} is on its way.`,
          `Tracking number: ${trackingNumber}${carrier ? ` (${carrier})` : ''}.`,
        ],
        action: storefrontUrl ? { label: 'View my orders', url: `${storefrontUrl}/account/orders` } : undefined,
      });
      const toCustomer = await sendBestEffort({ to: order.customerEmail, subject: `Order ${order.orderNumber} has shipped`, html, text });
      const notify = storeNotifyAddress();
      const toStore = notify
        ? await sendBestEffort({ to: notify, subject: `[Store copy] Order ${order.orderNumber} shipped`, html, text })
        : 'not_configured';
      emailOutcome = `customer ${toCustomer}, store ${toStore}`;
    }
    await audit({
      actorEmail: req.adminUser!.email,
      actorRole: req.adminUser!.role,
      action: 'ORDER_STATUS_CHANGED',
      entityType: 'OrderMetadata',
      entityId: order.id,
      summary: `Order ${order.orderNumber}: ${previous} -> ${status}${note ? ` (note: ${note})` : ''}${
        trackingNumber ? ` [tracking ${trackingNumber}]` : ''
      }${emailOutcome ? `; shipped email: ${emailOutcome}` : ''}.`,
      beforeData: { fulfillmentStatus: previous },
      afterData: { fulfillmentStatus: status, trackingNumber: trackingNumber || null, carrier: carrier || null },
    });
    res.json({
      order: updated,
      previousStatus: previous,
      newStatus: status,
      status: customerOrderStatus(updated),
      allowedNext: allowedNextStatuses(updated),
      email: emailOutcome ?? null,
    });
  });

  app.post('/api/admin/orders/:orderId/status', requireAuth, requirePermission('ORDERS_MANAGE'), handleStatusUpdate);

  app.post(
    '/api/admin/orders/:orderId/notes',
    requireAuth,
    requirePermission('ORDERS_MANAGE'),
    asyncHandler(async (req, res) => {
      const parsed = z.object({ note: z.string().trim().min(1).max(500) }).safeParse(req.body);
      if (!parsed.success) return validationError(res, parsed.error);
      const order = await findOrder(req, res);
      if (!order) return;
      const event = await store.addOrderEvent({
        orderId: order.id,
        fromStatus: order.fulfillmentStatus,
        toStatus: order.fulfillmentStatus,
        note: parsed.data.note,
        trackingNumber: null,
        carrier: null,
        actorEmail: req.adminUser!.email,
        actorRole: req.adminUser!.role,
      });
      await audit({
        actorEmail: req.adminUser!.email,
        actorRole: req.adminUser!.role,
        action: 'ORDER_NOTE_ADDED',
        entityType: 'OrderMetadata',
        entityId: order.id,
        summary: `Note on order ${order.orderNumber}: ${parsed.data.note}`,
      });
      res.status(201).json({ event, events: await store.listOrderEvents(order.id) });
    })
  );

  // -----------------------------------------------------------------------------------------------------------
  // Admin: dashboard summary and invoice settings
  // -----------------------------------------------------------------------------------------------------------

  app.get(
    '/api/admin/dashboard/summary',
    requireAuth,
    requirePermission('ORDERS_VIEW'),
    asyncHandler(async (_req, res) => {
      const [orders, customers] = await Promise.all([backend.listOrders(), backend.listCustomers()]);
      res.json(dashboardSummary(orders, customers));
    })
  );

  app.get(
    '/api/admin/settings/invoice',
    requireAuth,
    requirePermission('ORDERS_VIEW'),
    asyncHandler(async (_req, res) => {
      const settings = await store.getInvoiceSettings();
      const gaps = invoiceSettingsGaps(settings);
      res.json({ settings, printedGstin: printedGstin(settings), missing: gaps, liveSwitchAllowed: gaps.length === 0 });
    })
  );

  app.put(
    '/api/admin/settings/invoice',
    requireAuth,
    requirePermission('SETTINGS_MANAGE'),
    asyncHandler(async (req, res) => {
      const parsed = InvoiceSettingsSchema.safeParse(req.body ?? {});
      if (!parsed.success) return validationError(res, parsed.error);
      const checked = validateInvoiceSettings(parsed.data);
      if (!checked.ok) {
        res.status(400).json({ error: 'VALIDATION_ERROR', fieldErrors: checked.errors });
        return;
      }
      const before = await store.getInvoiceSettings();
      const saved = await store.saveInvoiceSettings(checked.value, req.adminUser!.email);
      const gaps = invoiceSettingsGaps(saved);
      await audit({
        actorEmail: req.adminUser!.email,
        actorRole: req.adminUser!.role,
        action: 'INVOICE_SETTINGS_UPDATED',
        entityType: 'StoreSetting',
        entityId: 'invoiceSettings',
        summary: `Invoice settings saved${gaps.length ? ` (still missing: ${gaps.join(', ')})` : ' (complete)'}.`,
        beforeData: before,
        afterData: saved,
      });
      res.json({ settings: saved, printedGstin: printedGstin(saved), missing: gaps, liveSwitchAllowed: gaps.length === 0 });
    })
  );

  // Product-page settings: public read (the storefront renders stock, exchange and standard-rate lines from it),
  // owner/settings-manager write with an audit row. None of these values change a price.
  app.get(
    '/api/public/product-page-settings',
    asyncHandler(async (_req, res) => {
      const { updatedBy: _by, updatedAt: _at, ...settings } = await store.getProductPageSettings();
      res.set('Cache-Control', 'public, max-age=60');
      res.json({ settings });
    })
  );

  app.get(
    '/api/admin/settings/product-page',
    requireAuth,
    requirePermission('PRODUCTS_VIEW'),
    asyncHandler(async (_req, res) => {
      res.json({ settings: await store.getProductPageSettings() });
    })
  );

  app.put(
    '/api/admin/settings/product-page',
    requireAuth,
    requirePermission('SETTINGS_MANAGE'),
    asyncHandler(async (req, res) => {
      const parsed = ProductPageSettingsSchema.safeParse(req.body ?? {});
      if (!parsed.success) return validationError(res, parsed.error);
      const before = await store.getProductPageSettings();
      const saved = await store.saveProductPageSettings(parsed.data, req.adminUser!.email);
      await audit({
        actorEmail: req.adminUser!.email,
        actorRole: req.adminUser!.role,
        action: 'PRODUCT_PAGE_SETTINGS_UPDATED',
        entityType: 'StoreSetting',
        entityId: 'productPageSettings',
        summary: 'Product page settings saved (dispatch line, exchange/buyback %, standard rates, toggles).',
        beforeData: before,
        afterData: saved,
      });
      res.json({ settings: saved });
    })
  );

  // Every refund recorded against an order (newest first), for the admin Refunds screen.
  app.get(
    '/api/admin/refunds',
    requireAuth,
    requirePermission('PAYMENTS_VIEW'),
    asyncHandler(async (_req, res) => {
      const refunds = await backend.listRefunds();
      res.json({
        total: refunds.length,
        refunds: [...refunds].sort((a, b) => String(b.processedAt).localeCompare(String(a.processedAt))),
      });
    })
  );
}
