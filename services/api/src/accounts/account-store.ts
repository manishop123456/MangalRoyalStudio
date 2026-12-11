import crypto from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import type { DataStore } from '../store/data-store.js';
import {
  DEFAULT_PRODUCT_PAGE_SETTINGS,
  PRODUCT_PAGE_SETTINGS_KEY,
  readProductPageSettings,
  type ProductPageSettings,
} from '@mrs/shared';

export type ProductPageSettingsView = ProductPageSettings & { updatedBy: string | null; updatedAt: string | null };

/**
 * Persistence for customer-account features and their admin views: password reset, profile, PAN, saved
 * addresses, account wishlist, account-deletion requests, the purchase-tester list, the order status timeline
 * and invoice settings.
 *
 * Two implementations: Postgres (production) and in-memory over the JSON DataStore (local dev and tests).
 */

export interface AddressInput {
  fullName: string;
  phone: string;
  line1: string;
  line2?: string;
  city: string;
  state: string;
  pincode: string;
  isDefault?: boolean;
}

export interface AddressView extends AddressInput {
  id: string;
  country: string;
  isDefault: boolean;
}

export type DeletionStatus = 'OPEN' | 'COMPLETED' | 'REJECTED';

export interface DeletionRequestView {
  id: string;
  customerId: string | null;
  email: string;
  reason: string | null;
  status: DeletionStatus;
  requestedAt: string;
  resolvedAt: string | null;
  resolvedBy: string | null;
  resolutionNote: string | null;
}

export interface TesterView {
  email: string;
  note: string | null;
  addedBy: string;
  createdAt: string;
}

export interface OrderEventView {
  id: string;
  orderId: string;
  fromStatus: string;
  toStatus: string;
  note: string | null;
  trackingNumber: string | null;
  carrier: string | null;
  actorEmail: string;
  actorRole: string;
  createdAt: string;
}

/** Seller details printed on tax invoices. Empty strings mean "not provided yet". */
export interface InvoiceSettings {
  legalName: string;
  gstin: string;
  registeredAddress: string;
  state: string;
  stateCode: string;
  hsnCode: string;
  /** Pattern for invoice numbers; {FY} = financial year like 2026-27, {0001} = zero-padded counter. */
  numberFormat: string;
  updatedBy: string | null;
  updatedAt: string | null;
}

export const DEFAULT_INVOICE_SETTINGS: InvoiceSettings = {
  legalName: '',
  gstin: '',
  registeredAddress: '',
  state: '',
  stateCode: '',
  hsnCode: '711319',
  numberFormat: 'MRS/{FY}/{0001}',
  updatedBy: null,
  updatedAt: null,
};

export interface AccountStore {
  setPasswordReset(customerId: string, tokenHash: string, expiresAt: Date, sentAt: Date): Promise<void>;
  findPasswordReset(tokenHash: string): Promise<{ customerId: string; expiresAt: string } | null>;
  /** Stores the new hash, clears the reset token and moves passwordChangedAt (ending older sessions). */
  completePasswordChange(customerId: string, passwordHash: string, at: Date): Promise<void>;
  updateProfile(customerId: string, profile: { firstName: string; lastName: string; phone: string | null }): Promise<void>;
  setPan(customerId: string, ciphertext: string | null, last4: string | null): Promise<void>;
  /** Encrypted PAN on the customer profile (never decrypted here), or null. */
  getPan(customerId: string): Promise<{ ciphertext: string; last4: string } | null>;

  /** Customer id linked to this Google account id (OpenID "sub"), or null. */
  findCustomerIdByGoogleSubject(googleSubject: string): Promise<string | null>;
  /**
   * Links a Google account. markEmailVerified: Google confirmed the address. discardPassword: the account's
   * password was set before the address was ever verified, so it is removed and older sessions end (stops
   * someone who pre-registered the address from keeping access once the real owner signs in with Google).
   */
  linkGoogle(customerId: string, googleSubject: string, opts: { at: Date; markEmailVerified: boolean; discardPassword: boolean; signUpMethod?: 'EMAIL' | 'GOOGLE' }): Promise<void>;
  setSignUpMethod(customerId: string, method: 'EMAIL' | 'GOOGLE'): Promise<void>;
  /** Marks an email sign-up made while email verification was off (see Customer.emailGrandfatheredAt). */
  markEmailGrandfathered(customerId: string, at: Date): Promise<void>;

  listAddresses(customerId: string): Promise<AddressView[]>;
  addAddress(customerId: string, input: AddressInput): Promise<AddressView>;
  updateAddress(customerId: string, addressId: string, input: AddressInput): Promise<AddressView | null>;
  deleteAddress(customerId: string, addressId: string): Promise<boolean>;

  getAccountWishlist(customerId: string): Promise<string[]>;
  /** Adds or removes SKUs; unknown SKUs are ignored. Returns the resulting SKU list. */
  setAccountWishlist(customerId: string, add: string[], remove: string[]): Promise<string[]>;

  findOpenDeletionRequest(customerId: string): Promise<DeletionRequestView | null>;
  createDeletionRequest(customerId: string, email: string, reason: string | null): Promise<DeletionRequestView>;
  listDeletionRequests(): Promise<DeletionRequestView[]>;
  resolveDeletionRequest(
    id: string,
    status: Exclude<DeletionStatus, 'OPEN'>,
    actorEmail: string,
    note: string | null
  ): Promise<DeletionRequestView | null>;

  /**
   * Completes an account deletion: removes personal data (name, phone, PAN, addresses, wishlist, saved designs,
   * reset tokens), frees the email address and deactivates the account. Orders are kept with their own buyer
   * snapshot because tax invoices must be retained. Returns the email the account had.
   */
  anonymiseCustomer(customerId: string): Promise<{ previousEmail: string } | null>;

  listTesters(): Promise<TesterView[]>;
  addTester(email: string, addedBy: string, note: string | null): Promise<TesterView>;
  removeTester(email: string): Promise<boolean>;
  isTester(email: string): Promise<boolean>;

  addOrderEvent(event: Omit<OrderEventView, 'id' | 'createdAt'>): Promise<OrderEventView>;
  listOrderEvents(orderId: string): Promise<OrderEventView[]>;
  setOrderTracking(orderId: string, trackingNumber: string, carrier: string | null): Promise<void>;
  getOrderTracking(orderId: string): Promise<{ trackingNumber: string | null; carrier: string | null }>;

  getInvoiceSettings(): Promise<InvoiceSettings>;
  saveInvoiceSettings(settings: Omit<InvoiceSettings, 'updatedBy' | 'updatedAt'>, actorEmail: string): Promise<InvoiceSettings>;

  /** Product-page settings (stock dispatch line, exchange/buyback %, standard rates). Defaults until saved. */
  getProductPageSettings(): Promise<ProductPageSettingsView>;
  saveProductPageSettings(settings: ProductPageSettings, actorEmail: string): Promise<ProductPageSettingsView>;
}

const normEmail = (email: string) => email.trim().toLowerCase();

// ---------------------------------------------------------------------------------------------------------------
// Postgres
// ---------------------------------------------------------------------------------------------------------------

const INVOICE_SETTINGS_KEY = 'invoiceSettings';

export class PostgresAccountStore implements AccountStore {
  constructor(private readonly prisma: PrismaClient) {}

  async setPasswordReset(customerId: string, tokenHash: string, expiresAt: Date, sentAt: Date) {
    await this.prisma.customer.update({
      where: { id: customerId },
      data: { passwordResetTokenHash: tokenHash, passwordResetExpiresAt: expiresAt, passwordResetLastSentAt: sentAt },
    });
  }

  async findPasswordReset(tokenHash: string) {
    const row = await this.prisma.customer.findUnique({
      where: { passwordResetTokenHash: tokenHash },
      select: { id: true, passwordResetExpiresAt: true },
    });
    return row?.passwordResetExpiresAt ? { customerId: row.id, expiresAt: row.passwordResetExpiresAt.toISOString() } : null;
  }

  async completePasswordChange(customerId: string, passwordHash: string, at: Date) {
    await this.prisma.customer.update({
      where: { id: customerId },
      data: { passwordHash, passwordChangedAt: at, passwordResetTokenHash: null, passwordResetExpiresAt: null },
    });
  }

  async updateProfile(customerId: string, profile: { firstName: string; lastName: string; phone: string | null }) {
    await this.prisma.customer.update({ where: { id: customerId }, data: profile });
  }

  async setPan(customerId: string, ciphertext: string | null, last4: string | null) {
    await this.prisma.customer.update({ where: { id: customerId }, data: { panCiphertext: ciphertext, panLast4: last4 } });
  }

  async getPan(customerId: string) {
    const r = await this.prisma.customer.findUnique({ where: { id: customerId }, select: { panCiphertext: true, panLast4: true } });
    return r?.panCiphertext && r.panLast4 ? { ciphertext: r.panCiphertext, last4: r.panLast4 } : null;
  }

  async findCustomerIdByGoogleSubject(googleSubject: string) {
    const r = await this.prisma.customer.findUnique({ where: { googleSubject }, select: { id: true } });
    return r?.id ?? null;
  }

  async linkGoogle(customerId: string, googleSubject: string, opts: { at: Date; markEmailVerified: boolean; discardPassword: boolean; signUpMethod?: 'EMAIL' | 'GOOGLE' }) {
    await this.prisma.customer.update({
      where: { id: customerId },
      data: {
        googleSubject,
        googleLinkedAt: opts.at,
        ...(opts.signUpMethod ? { signUpMethod: opts.signUpMethod } : {}),
        ...(opts.markEmailVerified ? { emailVerified: true, emailVerifiedAt: opts.at } : {}),
        ...(opts.discardPassword
          ? { passwordHash: null, passwordChangedAt: opts.at, passwordResetTokenHash: null, passwordResetExpiresAt: null }
          : {}),
      },
    });
  }

  async setSignUpMethod(customerId: string, method: 'EMAIL' | 'GOOGLE') {
    await this.prisma.customer.update({ where: { id: customerId }, data: { signUpMethod: method } });
  }

  async markEmailGrandfathered(customerId: string, at: Date) {
    await this.prisma.customer.update({ where: { id: customerId }, data: { emailGrandfatheredAt: at } });
  }

  private toAddress(a: {
    id: string;
    fullName: string;
    phone: string;
    addressLine1: string;
    addressLine2: string | null;
    city: string;
    state: string;
    pincode: string;
    country: string;
    isDefault: boolean;
  }): AddressView {
    return {
      id: a.id,
      fullName: a.fullName,
      phone: a.phone,
      line1: a.addressLine1,
      line2: a.addressLine2 || undefined,
      city: a.city,
      state: a.state,
      pincode: a.pincode,
      country: a.country,
      isDefault: a.isDefault,
    };
  }

  async listAddresses(customerId: string) {
    const rows = await this.prisma.customerAddress.findMany({
      where: { customerId },
      orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }],
    });
    return rows.map((r) => this.toAddress(r));
  }

  async addAddress(customerId: string, input: AddressInput) {
    return this.prisma.$transaction(async (tx) => {
      const count = await tx.customerAddress.count({ where: { customerId } });
      const makeDefault = Boolean(input.isDefault) || count === 0;
      if (makeDefault) await tx.customerAddress.updateMany({ where: { customerId }, data: { isDefault: false } });
      const row = await tx.customerAddress.create({
        data: {
          customerId,
          fullName: input.fullName,
          phone: input.phone,
          addressLine1: input.line1,
          addressLine2: input.line2 || null,
          city: input.city,
          state: input.state,
          pincode: input.pincode,
          isDefault: makeDefault,
        },
      });
      return this.toAddress(row);
    });
  }

  async updateAddress(customerId: string, addressId: string, input: AddressInput) {
    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.customerAddress.findFirst({ where: { id: addressId, customerId } });
      if (!existing) return null;
      if (input.isDefault) await tx.customerAddress.updateMany({ where: { customerId }, data: { isDefault: false } });
      const row = await tx.customerAddress.update({
        where: { id: addressId },
        data: {
          fullName: input.fullName,
          phone: input.phone,
          addressLine1: input.line1,
          addressLine2: input.line2 || null,
          city: input.city,
          state: input.state,
          pincode: input.pincode,
          isDefault: input.isDefault ? true : existing.isDefault,
        },
      });
      return this.toAddress(row);
    });
  }

  async deleteAddress(customerId: string, addressId: string) {
    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.customerAddress.findFirst({ where: { id: addressId, customerId } });
      if (!existing) return false;
      await tx.customerAddress.delete({ where: { id: addressId } });
      if (existing.isDefault) {
        const next = await tx.customerAddress.findFirst({ where: { customerId }, orderBy: { createdAt: 'asc' } });
        if (next) await tx.customerAddress.update({ where: { id: next.id }, data: { isDefault: true } });
      }
      return true;
    });
  }

  private wishlistToken(customerId: string) {
    return `account:${customerId}`;
  }

  async getAccountWishlist(customerId: string) {
    const wl = await this.prisma.wishlist.findUnique({
      where: { sessionToken: this.wishlistToken(customerId) },
      include: { items: { orderBy: { addedAt: 'asc' } } },
    });
    return wl ? wl.items.map((i) => i.sku) : [];
  }

  async setAccountWishlist(customerId: string, add: string[], remove: string[]) {
    await this.prisma.$transaction(async (tx) => {
      const wl = await tx.wishlist.upsert({
        where: { sessionToken: this.wishlistToken(customerId) },
        update: { customerId },
        create: { sessionToken: this.wishlistToken(customerId), customerId },
      });
      if (remove.length) {
        await tx.wishlistItem.deleteMany({ where: { wishlistId: wl.id, sku: { in: remove } } });
      }
      if (add.length) {
        const products = await tx.productMetadata.findMany({
          where: { sku: { in: add } },
          select: { id: true, sku: true, handle: true },
        });
        for (const p of products) {
          await tx.wishlistItem.upsert({
            where: { wishlistId_productMetadataId: { wishlistId: wl.id, productMetadataId: p.id } },
            update: {},
            create: { wishlistId: wl.id, productMetadataId: p.id, sku: p.sku, handle: p.handle },
          });
        }
      }
    });
    return this.getAccountWishlist(customerId);
  }

  private toDeletion(r: {
    id: string;
    customerId: string | null;
    email: string;
    reason: string | null;
    status: string;
    requestedAt: Date;
    resolvedAt: Date | null;
    resolvedBy: string | null;
    resolutionNote: string | null;
  }): DeletionRequestView {
    return {
      id: r.id,
      customerId: r.customerId,
      email: r.email,
      reason: r.reason,
      status: r.status as DeletionStatus,
      requestedAt: r.requestedAt.toISOString(),
      resolvedAt: r.resolvedAt?.toISOString() ?? null,
      resolvedBy: r.resolvedBy,
      resolutionNote: r.resolutionNote,
    };
  }

  async findOpenDeletionRequest(customerId: string) {
    const r = await this.prisma.accountDeletionRequest.findFirst({ where: { customerId, status: 'OPEN' } });
    return r ? this.toDeletion(r) : null;
  }

  async createDeletionRequest(customerId: string, email: string, reason: string | null) {
    const r = await this.prisma.accountDeletionRequest.create({ data: { customerId, email: normEmail(email), reason } });
    return this.toDeletion(r);
  }

  async listDeletionRequests() {
    const rows = await this.prisma.accountDeletionRequest.findMany({ orderBy: { requestedAt: 'desc' } });
    return rows.map((r) => this.toDeletion(r));
  }

  async resolveDeletionRequest(id: string, status: Exclude<DeletionStatus, 'OPEN'>, actorEmail: string, note: string | null) {
    const existing = await this.prisma.accountDeletionRequest.findUnique({ where: { id } });
    if (!existing || existing.status !== 'OPEN') return null;
    const r = await this.prisma.accountDeletionRequest.update({
      where: { id },
      data: { status, resolvedAt: new Date(), resolvedBy: actorEmail, resolutionNote: note },
    });
    return this.toDeletion(r);
  }

  async anonymiseCustomer(customerId: string) {
    return this.prisma.$transaction(async (tx) => {
      const c = await tx.customer.findUnique({ where: { id: customerId } });
      if (!c) return null;
      await tx.customerAddress.deleteMany({ where: { customerId } });
      await tx.wishlist.deleteMany({ where: { customerId } });
      await tx.customerDesign.deleteMany({ where: { customerId } });
      await tx.purchaseTester.deleteMany({ where: { email: c.email } });
      await tx.customer.update({
        where: { id: customerId },
        data: {
          email: `deleted-${customerId}@deleted.invalid`,
          firstName: 'Deleted',
          lastName: 'customer',
          phone: null,
          city: null,
          state: null,
          passwordHash: null,
          isActive: false,
          status: 'DELETED',
          emailVerified: false,
          emailVerificationTokenHash: null,
          emailVerificationExpiresAt: null,
          passwordResetTokenHash: null,
          passwordResetExpiresAt: null,
          passwordChangedAt: new Date(),
          panCiphertext: null,
          panLast4: null,
          googleSubject: null,
          googleLinkedAt: null,
          tags: [],
        },
      });
      return { previousEmail: c.email };
    });
  }

  async listTesters() {
    const rows = await this.prisma.purchaseTester.findMany({ orderBy: { createdAt: 'asc' } });
    return rows.map((r) => ({ email: r.email, note: r.note, addedBy: r.addedBy, createdAt: r.createdAt.toISOString() }));
  }

  async addTester(email: string, addedBy: string, note: string | null) {
    const r = await this.prisma.purchaseTester.upsert({
      where: { email: normEmail(email) },
      update: { note },
      create: { email: normEmail(email), addedBy, note },
    });
    return { email: r.email, note: r.note, addedBy: r.addedBy, createdAt: r.createdAt.toISOString() };
  }

  async removeTester(email: string) {
    const r = await this.prisma.purchaseTester.deleteMany({ where: { email: normEmail(email) } });
    return r.count > 0;
  }

  async isTester(email: string) {
    return (await this.prisma.purchaseTester.count({ where: { email: normEmail(email) } })) > 0;
  }

  async addOrderEvent(event: Omit<OrderEventView, 'id' | 'createdAt'>) {
    const r = await this.prisma.orderStatusEvent.create({
      data: {
        orderMetadataId: event.orderId,
        fromStatus: event.fromStatus,
        toStatus: event.toStatus,
        note: event.note,
        trackingNumber: event.trackingNumber,
        carrier: event.carrier,
        actorEmail: event.actorEmail,
        actorRole: event.actorRole,
      },
    });
    return { ...event, id: r.id, createdAt: r.createdAt.toISOString() };
  }

  async listOrderEvents(orderId: string) {
    const rows = await this.prisma.orderStatusEvent.findMany({
      where: { orderMetadataId: orderId },
      orderBy: { createdAt: 'asc' },
    });
    return rows.map((r) => ({
      id: r.id,
      orderId: r.orderMetadataId,
      fromStatus: r.fromStatus,
      toStatus: r.toStatus,
      note: r.note,
      trackingNumber: r.trackingNumber,
      carrier: r.carrier,
      actorEmail: r.actorEmail,
      actorRole: r.actorRole,
      createdAt: r.createdAt.toISOString(),
    }));
  }

  async setOrderTracking(orderId: string, trackingNumber: string, carrier: string | null) {
    await this.prisma.orderMetadata.update({ where: { id: orderId }, data: { trackingNumber, trackingCarrier: carrier } });
  }

  async getOrderTracking(orderId: string) {
    const r = await this.prisma.orderMetadata.findUnique({
      where: { id: orderId },
      select: { trackingNumber: true, trackingCarrier: true },
    });
    return { trackingNumber: r?.trackingNumber ?? null, carrier: r?.trackingCarrier ?? null };
  }

  async getInvoiceSettings() {
    const row = await this.prisma.storeSetting.findUnique({ where: { key: INVOICE_SETTINGS_KEY } });
    const stored = (row?.valueJson ?? {}) as Partial<InvoiceSettings>;
    return {
      ...DEFAULT_INVOICE_SETTINGS,
      ...stored,
      updatedBy: row?.updatedBy ?? null,
      updatedAt: row?.updatedAt?.toISOString() ?? null,
    };
  }

  async saveInvoiceSettings(settings: Omit<InvoiceSettings, 'updatedBy' | 'updatedAt'>, actorEmail: string) {
    await this.prisma.storeSetting.upsert({
      where: { key: INVOICE_SETTINGS_KEY },
      update: { valueJson: settings, updatedBy: actorEmail },
      create: { key: INVOICE_SETTINGS_KEY, valueJson: settings, updatedBy: actorEmail },
    });
    return this.getInvoiceSettings();
  }

  async getProductPageSettings(): Promise<ProductPageSettingsView> {
    const row = await this.prisma.storeSetting.findUnique({ where: { key: PRODUCT_PAGE_SETTINGS_KEY } });
    return {
      ...readProductPageSettings(row?.valueJson),
      updatedBy: row?.updatedBy ?? null,
      updatedAt: row?.updatedAt?.toISOString() ?? null,
    };
  }

  async saveProductPageSettings(settings: ProductPageSettings, actorEmail: string) {
    const valueJson = { ...settings };
    await this.prisma.storeSetting.upsert({
      where: { key: PRODUCT_PAGE_SETTINGS_KEY },
      update: { valueJson, updatedBy: actorEmail },
      create: { key: PRODUCT_PAGE_SETTINGS_KEY, valueJson, updatedBy: actorEmail },
    });
    return this.getProductPageSettings();
  }
}

// ---------------------------------------------------------------------------------------------------------------
// In-memory (JSON backend: local development and tests). Customer fields are written onto the DataStore's own
// customer records and persisted with it; the other collections live for the process lifetime.
// ---------------------------------------------------------------------------------------------------------------

export class MemoryAccountStore implements AccountStore {
  private addresses = new Map<string, AddressView[]>();
  private wishlists = new Map<string, string[]>();
  private deletions: DeletionRequestView[] = [];
  private testers: TesterView[] = [];
  private events: OrderEventView[] = [];
  private tracking = new Map<string, { trackingNumber: string | null; carrier: string | null }>();
  private invoice: InvoiceSettings = { ...DEFAULT_INVOICE_SETTINGS };
  private productPage: ProductPageSettingsView = { ...DEFAULT_PRODUCT_PAGE_SETTINGS, updatedBy: null, updatedAt: null };

  constructor(private readonly store: DataStore) {}

  private customer(customerId: string) {
    const c = this.store.getState().customers.find((x) => x.id === customerId);
    if (!c) throw new Error(`CUSTOMER_NOT_FOUND: ${customerId}`);
    return c;
  }

  private persist() {
    if (!this.store.persist()) throw new Error('STATE_PERSIST_FAILED: Unable to persist platform state.');
  }

  async setPasswordReset(customerId: string, tokenHash: string, expiresAt: Date, sentAt: Date) {
    const c = this.customer(customerId);
    c.passwordResetTokenHash = tokenHash;
    c.passwordResetExpiresAt = expiresAt.toISOString();
    c.passwordResetLastSentAt = sentAt.toISOString();
    this.persist();
  }

  async findPasswordReset(tokenHash: string) {
    const c = this.store.getState().customers.find(
      (x) =>
        x.passwordResetTokenHash &&
        x.passwordResetTokenHash.length === tokenHash.length &&
        crypto.timingSafeEqual(Buffer.from(x.passwordResetTokenHash), Buffer.from(tokenHash))
    );
    return c?.passwordResetExpiresAt ? { customerId: c.id, expiresAt: c.passwordResetExpiresAt } : null;
  }

  async completePasswordChange(customerId: string, passwordHash: string, at: Date) {
    const c = this.customer(customerId);
    c.passwordHash = passwordHash;
    c.passwordChangedAt = at.toISOString();
    c.passwordResetTokenHash = undefined;
    c.passwordResetExpiresAt = undefined;
    this.persist();
  }

  async updateProfile(customerId: string, profile: { firstName: string; lastName: string; phone: string | null }) {
    const c = this.customer(customerId);
    c.firstName = profile.firstName;
    c.lastName = profile.lastName;
    c.phone = profile.phone || undefined;
    this.persist();
  }

  async setPan(customerId: string, ciphertext: string | null, last4: string | null) {
    const c = this.customer(customerId);
    c.panCiphertext = ciphertext || undefined;
    c.panLast4 = last4 || undefined;
    this.persist();
  }

  async getPan(customerId: string) {
    const c = this.customer(customerId);
    return c.panCiphertext && c.panLast4 ? { ciphertext: c.panCiphertext, last4: c.panLast4 } : null;
  }

  async findCustomerIdByGoogleSubject(googleSubject: string) {
    return this.store.getState().customers.find((x) => x.googleSubject === googleSubject)?.id ?? null;
  }

  async linkGoogle(customerId: string, googleSubject: string, opts: { at: Date; markEmailVerified: boolean; discardPassword: boolean; signUpMethod?: 'EMAIL' | 'GOOGLE' }) {
    const c = this.customer(customerId);
    c.googleSubject = googleSubject;
    c.googleLinkedAt = opts.at.toISOString();
    if (opts.signUpMethod) c.signUpMethod = opts.signUpMethod;
    if (opts.markEmailVerified) {
      c.emailVerified = true;
      c.emailVerifiedAt = opts.at.toISOString();
    }
    if (opts.discardPassword) {
      c.passwordHash = undefined;
      c.passwordChangedAt = opts.at.toISOString();
      c.passwordResetTokenHash = undefined;
      c.passwordResetExpiresAt = undefined;
    }
    this.persist();
  }

  async setSignUpMethod(customerId: string, method: 'EMAIL' | 'GOOGLE') {
    this.customer(customerId).signUpMethod = method;
    this.persist();
  }

  async markEmailGrandfathered(customerId: string, at: Date) {
    this.customer(customerId).emailGrandfatheredAt = at.toISOString();
    this.persist();
  }

  async listAddresses(customerId: string) {
    return [...(this.addresses.get(customerId) ?? [])].sort((a, b) => Number(b.isDefault) - Number(a.isDefault));
  }

  async addAddress(customerId: string, input: AddressInput) {
    const list = this.addresses.get(customerId) ?? [];
    const makeDefault = Boolean(input.isDefault) || list.length === 0;
    if (makeDefault) list.forEach((a) => (a.isDefault = false));
    const address: AddressView = { ...input, id: crypto.randomUUID(), country: 'India', isDefault: makeDefault };
    list.push(address);
    this.addresses.set(customerId, list);
    return { ...address };
  }

  async updateAddress(customerId: string, addressId: string, input: AddressInput) {
    const list = this.addresses.get(customerId) ?? [];
    const existing = list.find((a) => a.id === addressId);
    if (!existing) return null;
    if (input.isDefault) list.forEach((a) => (a.isDefault = false));
    Object.assign(existing, { ...input, isDefault: input.isDefault ? true : existing.isDefault });
    return { ...existing };
  }

  async deleteAddress(customerId: string, addressId: string) {
    const list = this.addresses.get(customerId) ?? [];
    const idx = list.findIndex((a) => a.id === addressId);
    if (idx < 0) return false;
    const [removed] = list.splice(idx, 1);
    if (removed?.isDefault && list[0]) list[0].isDefault = true;
    return true;
  }

  async getAccountWishlist(customerId: string) {
    return [...(this.wishlists.get(customerId) ?? [])];
  }

  async setAccountWishlist(customerId: string, add: string[], remove: string[]) {
    const known = new Set(this.store.getState().products.map((p) => p.sku));
    const current = (this.wishlists.get(customerId) ?? []).filter((sku) => !remove.includes(sku));
    for (const sku of add) if (known.has(sku) && !current.includes(sku)) current.push(sku);
    this.wishlists.set(customerId, current);
    return [...current];
  }

  async findOpenDeletionRequest(customerId: string) {
    return this.deletions.find((d) => d.customerId === customerId && d.status === 'OPEN') ?? null;
  }

  async createDeletionRequest(customerId: string, email: string, reason: string | null) {
    const r: DeletionRequestView = {
      id: crypto.randomUUID(),
      customerId,
      email: normEmail(email),
      reason,
      status: 'OPEN',
      requestedAt: new Date().toISOString(),
      resolvedAt: null,
      resolvedBy: null,
      resolutionNote: null,
    };
    this.deletions.push(r);
    return { ...r };
  }

  async listDeletionRequests() {
    return [...this.deletions].sort((a, b) => b.requestedAt.localeCompare(a.requestedAt));
  }

  async resolveDeletionRequest(id: string, status: Exclude<DeletionStatus, 'OPEN'>, actorEmail: string, note: string | null) {
    const r = this.deletions.find((d) => d.id === id);
    if (!r || r.status !== 'OPEN') return null;
    Object.assign(r, { status, resolvedAt: new Date().toISOString(), resolvedBy: actorEmail, resolutionNote: note });
    return { ...r };
  }

  async anonymiseCustomer(customerId: string) {
    const c = this.store.getState().customers.find((x) => x.id === customerId);
    if (!c) return null;
    const previousEmail = c.email;
    this.addresses.delete(customerId);
    this.wishlists.delete(customerId);
    this.testers = this.testers.filter((t) => t.email !== normEmail(previousEmail));
    Object.assign(c, {
      email: `deleted-${customerId}@deleted.invalid`,
      firstName: 'Deleted',
      lastName: 'customer',
      phone: undefined,
      city: undefined,
      state: undefined,
      passwordHash: undefined,
      isActive: false,
      emailVerified: false,
      emailVerificationTokenHash: undefined,
      passwordResetTokenHash: undefined,
      passwordResetExpiresAt: undefined,
      passwordChangedAt: new Date().toISOString(),
      panCiphertext: undefined,
      panLast4: undefined,
      googleSubject: undefined,
      googleLinkedAt: undefined,
      tags: [],
      addresses: [],
    });
    this.persist();
    return { previousEmail };
  }

  async listTesters() {
    return [...this.testers];
  }

  async addTester(email: string, addedBy: string, note: string | null) {
    const e = normEmail(email);
    const existing = this.testers.find((t) => t.email === e);
    if (existing) {
      existing.note = note;
      return { ...existing };
    }
    const t = { email: e, note, addedBy, createdAt: new Date().toISOString() };
    this.testers.push(t);
    return { ...t };
  }

  async removeTester(email: string) {
    const before = this.testers.length;
    this.testers = this.testers.filter((t) => t.email !== normEmail(email));
    return this.testers.length < before;
  }

  async isTester(email: string) {
    return this.testers.some((t) => t.email === normEmail(email));
  }

  async addOrderEvent(event: Omit<OrderEventView, 'id' | 'createdAt'>) {
    const e = { ...event, id: crypto.randomUUID(), createdAt: new Date().toISOString() };
    this.events.push(e);
    return { ...e };
  }

  async listOrderEvents(orderId: string) {
    return this.events.filter((e) => e.orderId === orderId);
  }

  async setOrderTracking(orderId: string, trackingNumber: string, carrier: string | null) {
    this.tracking.set(orderId, { trackingNumber, carrier });
  }

  async getOrderTracking(orderId: string) {
    return this.tracking.get(orderId) ?? { trackingNumber: null, carrier: null };
  }

  async getInvoiceSettings() {
    return { ...this.invoice };
  }

  async saveInvoiceSettings(settings: Omit<InvoiceSettings, 'updatedBy' | 'updatedAt'>, actorEmail: string) {
    this.invoice = { ...settings, updatedBy: actorEmail, updatedAt: new Date().toISOString() };
    return { ...this.invoice };
  }

  async getProductPageSettings() {
    return { ...this.productPage };
  }

  async saveProductPageSettings(settings: ProductPageSettings, actorEmail: string) {
    this.productPage = { ...settings, updatedBy: actorEmail, updatedAt: new Date().toISOString() };
    return { ...this.productPage };
  }
}
