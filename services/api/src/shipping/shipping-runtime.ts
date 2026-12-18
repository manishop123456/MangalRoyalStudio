import type { PrismaClient } from '@prisma/client';
import type { RuntimeBackend } from '../db/runtime-backend.js';
import type { AccountStore } from '../accounts/account-store.js';
import { checkTransition } from '../accounts/order-status.js';
import { getJwtSecret } from '../middleware/auth.js';
import { storefrontPublicUrl } from '../services/customer-email-verification.js';
import { isEmailConfigured, renderEmail, sendEmail } from '../services/mailer.js';
import { printedGstin } from '../accounts/invoice-settings.js';
import { invoiceLinkUrl, type InvoicePdfData } from './invoice-file.js';
import { SequelClient } from './sequel-client.js';
import { loadSequelConfig, sequelPublicApiOrigin } from './sequel-config.js';
import { ShippingService, type Milestone, type OrderLite, type ShippingHooks } from './sequel-service.js';
import { MemoryShippingStore, PostgresShippingStore, type ShippingStore } from './shipping-store.js';

/** Customer-facing support address for shipping e-mails (replies land here). */
export const SHIPPING_SUPPORT_EMAIL = 'support@mangalroyalstudio.com';
export const CARRIER_NAME = 'Sequel 24/7 Secure';

export interface ShippingRuntime {
  service: ShippingService;
  store: ShippingStore;
  /** Orders as the courier module needs them. */
  getOrder: ShippingHooks['getOrder'];
  buildInvoicePdfData(order: OrderLite): Promise<InvoicePdfData | null>;
}

const MILESTONE_COPY: Record<Milestone, { subject: (n: string) => string; heading: string; line: string }> = {
  SCHECKIN: {
    subject: (n) => `Your order ${n} has been picked up`,
    heading: 'Your order has been picked up',
    line: 'Our secure courier has collected your order and it is on its way to you.',
  },
  SDELASN: {
    subject: (n) => `Your order ${n} is out for delivery`,
    heading: 'Your order is out for delivery',
    line: 'Your order is out for delivery today. Please keep a valid photo ID ready; it is handed over to the named recipient only.',
  },
  SDELVD: {
    subject: (n) => `Your order ${n} has been delivered`,
    heading: 'Your order has been delivered',
    line: 'Your order has been delivered. Thank you for choosing Mangal Royal Studio.',
  },
};

export function createShippingRuntime(params: {
  backend: RuntimeBackend;
  accountStore: AccountStore;
  prisma: PrismaClient | null;
  env?: NodeJS.ProcessEnv;
  /** Tests inject the store, the HTTP layer and the clock. */
  overrides?: { store?: ShippingStore; fetchImpl?: typeof fetch; now?: () => Date; sleep?: (ms: number) => Promise<void> };
}): ShippingRuntime {
  const env = params.env ?? process.env;
  const store: ShippingStore = params.overrides?.store ?? (params.prisma ? new PostgresShippingStore(params.prisma) : new MemoryShippingStore());
  const { backend, accountStore } = params;

  const cfg = loadSequelConfig(env);
  if (!cfg.ok && cfg.reason === 'INVALID') {
    console.warn(`[sequel] Courier integration disabled: ${cfg.message}`);
  }
  const client = cfg.ok
    ? new SequelClient({
        config: cfg.config,
        fetchImpl: params.overrides?.fetchImpl,
        sleep: params.overrides?.sleep,
        onCall: (record) => store.logApiCall(record),
      })
    : null;

  const getOrder = async (idOrNumber: string): Promise<OrderLite | null> => {
    const o = await backend.findOrderByIdOrNumber(idOrNumber);
    if (!o) return null;
    return {
      id: o.id,
      orderNumber: o.orderNumber,
      customerId: o.customerId,
      customerName: o.customerName,
      customerEmail: o.customerEmail,
      customerPhone: o.customerPhone,
      shippingPincode: o.shippingPincode,
      totalPriceInr: o.totalPriceInr,
      financialStatus: o.financialStatus,
      fulfillmentStatus: o.fulfillmentStatus,
      placedAt: o.placedAt,
      lineItems: o.lineItems.map((l) => ({ sku: l.sku, quantity: l.quantity })),
    };
  };

  const invoiceNumberFor = (order: OrderLite) => `INV-MRS-${order.orderNumber.replace('MRS-', '')}`;

  const hooks: ShippingHooks = {
    getOrder,
    invoiceNumberFor,
    invoiceUrlFor(order) {
      const origin = sequelPublicApiOrigin(env);
      if (!origin) return null;
      return invoiceLinkUrl(origin, getJwtSecret(env), order.id);
    },
    async audit(entry) {
      await backend.addAuditLog({ ...entry, actorRole: entry.actorRole as 'SYSTEM' | 'CUSTOMER', entityType: 'OrderMetadata' });
    },
    async onBooked(order, shipment, actor) {
      if (!shipment.docketNumber) return;
      await accountStore.setOrderTracking(order.id, shipment.docketNumber, CARRIER_NAME);
      await accountStore.addOrderEvent({
        orderId: order.id,
        fromStatus: order.fulfillmentStatus,
        toStatus: order.fulfillmentStatus,
        note: `Courier shipment booked (docket ${shipment.docketNumber}, pickup ${shipment.pickUpDate ?? ''} ${shipment.pickUpTime ?? ''}).`.trim(),
        trackingNumber: shipment.docketNumber,
        carrier: CARRIER_NAME,
        actorEmail: actor.email,
        actorRole: actor.role,
      });
    },
    async onOutboundStatus(order, shipment, from, to) {
      const target = to === 'SDELVD' ? 'DELIVERED' : to === 'SCANCELLED' ? null : to === 'SCREATED' ? null : 'SHIPPED';
      if (!target || !shipment.docketNumber) return;
      const fresh = await getOrder(order.id);
      if (!fresh) return;
      const check = checkTransition(fresh, target, shipment.docketNumber);
      if (!check.ok) return; // already there, or the order was cancelled/refunded: leave it alone
      await backend.updateOrderStatus({
        orderId: order.id,
        newStatus: target,
        reason: `Courier status: ${to}`,
        actorEmail: 'system@mangalroyalstudio.com',
        actorRole: 'SYSTEM',
        trackingNumber: shipment.docketNumber,
        carrier: CARRIER_NAME,
      });
      if (target === 'SHIPPED') await accountStore.setOrderTracking(order.id, shipment.docketNumber, CARRIER_NAME);
      await accountStore.addOrderEvent({
        orderId: order.id,
        fromStatus: fresh.fulfillmentStatus,
        toStatus: target,
        note: `Courier update ${from} → ${to}.`,
        trackingNumber: shipment.docketNumber,
        carrier: CARRIER_NAME,
        actorEmail: 'system@mangalroyalstudio.com',
        actorRole: 'SYSTEM',
      });
    },
    async notifyCustomer(order, shipment, milestone) {
      if (!isEmailConfigured()) return 'not_configured';
      const copy = MILESTONE_COPY[milestone];
      const base = storefrontPublicUrl(env);
      const paragraphs = [copy.line, `Order: ${order.orderNumber}${shipment.docketNumber ? ` · Courier docket: ${shipment.docketNumber}` : ''}.`];
      if (milestone !== 'SDELVD' && shipment.estimatedDelivery) {
        paragraphs.push(`Estimated delivery: ${new Date(shipment.estimatedDelivery).toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Kolkata' })}.`);
      }
      paragraphs.push(`Questions? Write to ${SHIPPING_SUPPORT_EMAIL}.`);
      const { html, text } = renderEmail({
        heading: copy.heading,
        paragraphs,
        action: base ? { label: 'Track my order', url: `${base}/account/orders` } : undefined,
      });
      try {
        await sendEmail({ to: order.customerEmail, subject: copy.subject(order.orderNumber), html, text, replyTo: SHIPPING_SUPPORT_EMAIL });
        return 'sent';
      } catch {
        return 'failed';
      }
    },
  };

  const service = new ShippingService({
    client,
    store,
    hooks,
    fetchImpl: params.overrides?.fetchImpl,
    now: params.overrides?.now,
  });

  const buildInvoicePdfData = async (order: OrderLite): Promise<InvoicePdfData | null> => {
    const [full, ctx, settings, invoice] = await Promise.all([
      backend.findOrderByIdOrNumber(order.id),
      store.getOrderShipContext(order.id),
      backend.getSettings(),
      accountStore.getInvoiceSettings(),
    ]);
    if (!full || !ctx || !['PAID', 'PARTIALLY_REFUNDED', 'REFUNDED'].includes(full.financialStatus)) return null;
    const a = ctx.shippingAddress;
    return {
      invoiceNumber: invoiceNumberFor(order),
      issuedAt: full.placedAt,
      orderNumber: full.orderNumber,
      seller: {
        legalName: invoice.legalName || 'pending',
        brandName: settings.storeName,
        gstin: printedGstin(invoice),
        registeredAddress: invoice.registeredAddress || 'pending',
        state: invoice.state || 'pending',
        hsnCode: invoice.hsnCode,
      },
      buyer: {
        name: full.customerName,
        email: full.customerEmail,
        phone: full.customerPhone,
        addressLines: [a.line1, a.line2, [a.city, a.state, a.pincode].filter(Boolean).join(', ')].filter((v): v is string => Boolean(v)),
      },
      lines: full.lineItems.map((l) => ({ sku: l.sku, title: l.title, quantity: l.quantity, amountInr: l.purchaseTimePriceInr, purity: l.metalPurity })),
      taxableValueInr: full.subtotalPriceInr,
      gstRatePercent: '3%',
      totalGstInr: full.totalTaxInr,
      grandTotalInr: full.totalPriceInr,
    };
  };

  return { service, store, getOrder, buildInvoicePdfData };
}

/** Start the 45-minute tracking poll. Returns a stop function. */
export function startTrackingPoller(runtime: ShippingRuntime, intervalMs = 45 * 60_000): () => void {
  if (!runtime.service.enabled) return () => undefined;
  const run = () =>
    void runtime.service
      .pollOnce()
      .then((r) => {
        if (r.polled) console.log(`[sequel] tracking poll: ${r.polled} docket(s), ${r.changed} changed`);
      })
      .catch((err) => console.warn(`[sequel] tracking poll failed: ${err instanceof Error ? err.message : String(err)}`));
  const first = setTimeout(run, 60_000);
  const timer = setInterval(run, intervalMs);
  first.unref();
  timer.unref();
  return () => {
    clearTimeout(first);
    clearInterval(timer);
  };
}
