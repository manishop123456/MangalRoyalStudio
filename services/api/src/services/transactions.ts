import type { PrismaClient } from '@prisma/client';
import type { DataStore, OrderRecord } from '../store/data-store.js';
import { isEmailConfigured, renderEmail, sendEmail, storeNotifyAddress } from './mailer.js';

const site = 'https://mangalroyalstudio.com';
const money = (v: unknown) => '₹' + Number(v).toLocaleString('en-IN', { maximumFractionDigits: 2 });
type Details = { street: string; images: Map<string, string> };

/** "18K YELLOW GOLD" -> "18K Yellow Gold · ", "18K" -> "18K gold · ", missing -> "". */
export function metalLabel(purity: unknown): string {
  const raw = typeof purity === 'string' ? purity.trim() : '';
  if (!raw) return '';
  const nice = raw.replace(/[A-Za-z]+/g, w => /^\d*k$/i.test(w) ? w.toUpperCase() : w[0]!.toUpperCase() + w.slice(1).toLowerCase());
  return (/gold|platinum|silver/i.test(nice) ? nice : nice + ' gold') + ' · ';
}

export function orderEmail(order: OrderRecord, details: Details, store: boolean) {
  const paragraphs = [store ? 'Payment received' : 'Thank you, ' + order.customerName + '. We have received your payment.'];
  const images: Record<number, string> = {};
  for (const line of order.lineItems) {
    const src = details.images.get(line.sku);
    if (src && /^(https:\/\/|\/(?!\/))/i.test(src)) {
      images[paragraphs.length] = src.startsWith('/') ? site + src : src;
    }
    paragraphs.push(line.title + ' · ' + line.sku + '\n' + metalLabel(line.metalPurity) + line.quantity + ' × ' + money(line.purchaseTimePriceInr));
    const b = line.priceBreakup;
    if (b && b.matchesChargedPrice !== false) {
      const components = Object.entries({ 'Gold value': b.goldValueInr, Making: b.makingChargeValueInr, Diamonds: b.diamondValueInr, 'GST (3%)': b.gstAmountInr })
        .filter(([k,v]) => Number.isFinite(Number(v)) && (k !== 'Diamonds' || Number(v) > 0)).map(([k,v]) => k + ' ' + money(v));
      if (components.length) paragraphs.push('Per piece\n' + components.join('\n'));
    }
  }
  paragraphs.push('Total paid ' + money(order.totalPriceInr) + ' · Includes GST (3%) ' + money(order.totalTaxInr),
    'Delivery address\n' + [order.customerName, details.street, order.shippingCity, order.shippingState, order.shippingPincode].filter(Boolean).join(', '),
    'Free insured shipping', 'Our studio will prepare your jewellery for dispatch.');
  if (store) paragraphs.push(order.customerPhone + ' · ' + order.customerEmail);
  const subject = (store ? 'New order ' : 'Order confirmed ') + order.orderNumber;
  return { subject, ...renderEmail({ heading: subject, paragraphs, images, highlights: [paragraphs.findIndex(p => p.startsWith("Total paid"))],
    action: store ? { label: 'Open in admin', url: site + '/admin?order=' + encodeURIComponent(order.id) } : undefined }) };
}

export function enquiryEmail(reference: string, fields: Record<string, unknown>) {
  const subject = 'Appointment request ' + reference;
  return { subject, ...renderEmail({ heading: subject, paragraphs: Object.entries(fields).map(([k,v]) =>
    k.replace(/[A-Z]/g, c => ' ' + c.toLowerCase()) + ': ' + (v || '—')) }) };
}

export function notifyEnquiry(reference: string, fields: Record<string, unknown>) {
  const to = storeNotifyAddress();
  if (isEmailConfigured() && to) void sendEmail({ to, ...enquiryEmail(reference, fields) })
    .catch(() => console.warn('Enquiry email failed'));
}

type MailDb = PrismaClient | DataStore;
const types = ['ORDER_CONFIRMATION', 'NEW_ORDER'];
const staleBefore = () => new Date(Date.now() - 10 * 60_000);
const eligible = () => [
  { status: 'FAILED' },
  { status: 'QUEUED', createdAt: { lte: staleBefore() } },
];

export async function retryableMail(orderId: string, db: MailDb): Promise<string[]> {
  const ids = types.map(type => type + ':' + orderId);
  const rows = 'getState' in db
    ? db.getState().notifications.filter(n => ids.includes(n.id) &&
        (n.status === 'FAILED' || (n.status === 'QUEUED' && new Date(n.queuedAt || 0) <= staleBefore())))
    : await db.notification.findMany({
        where: { id: { in: ids }, referenceId: orderId, channel: 'EMAIL', OR: eligible() },
        select: { id: true },
      });
  return types.filter(type => rows.some(n => n.id === type + ':' + orderId));
}

// The notification primary key reserves one delivery per audience across API replicas.
export async function notifyPaid(order: OrderRecord, db: MailDb, retry?: string): Promise<boolean> {
  if (order.financialStatus !== 'PAID' || !isEmailConfigured()) return false;
  const skus = order.lineItems.map(l => l.sku);
  const details: Details = { street: '', images: new Map() };
  if ('getState' in db) {
    details.street = order.deliveryStreet || '';
    for (const p of db.getState().products) if (skus.includes(p.sku) && p.imageUrl) details.images.set(p.sku, p.imageUrl);
  } else {
    const row = await db.orderMetadata.findUniqueOrThrow({ where: { id: order.id }, select: { shippingAddressJson: true } });
    const addr = row.shippingAddressJson as Record<string, unknown>;
    details.street = [addr.line1, addr.line2].filter(Boolean).join(', ');
    const products = await db.productMetadata.findMany({ where: { sku: { in: skus } }, select: { sku: true, imageUrl: true, images: { orderBy: [{ isPrimary: "desc" }, { sortOrder: "asc" }], take: 1, select: { url: true } } } });
    for (const p of products) {
      const src = p.imageUrl || p.images[0]?.url;
      if (src) details.images.set(p.sku, src);
    }
  }
  let claimed = false;
  await Promise.all([false, true].map(async store => {
    const to = store ? storeNotifyAddress() : order.customerEmail;
    if (!to) return;
    const eventType = store ? 'NEW_ORDER' : 'ORDER_CONFIRMATION';
    if (retry && retry !== eventType) return;
    const now = new Date();
    const id = eventType + ':' + order.id;
    const message = orderEmail(order, details, store);
    const record = { id, recipientEmail: to, subject: message.subject, body: '', channel: 'EMAIL' as const };
    let finish: (status: 'SENT' | 'FAILED') => Promise<void>;
    if ('getState' in db) {
      const rows = db.getState().notifications;
      const prior = rows.find(n => n.id === id);
      if (retry) {
        if (!prior || !(prior.status === 'FAILED' ||
          (prior.status === 'QUEUED' && new Date(prior.queuedAt || 0) <= staleBefore()))) return;
        Object.assign(prior, { status: 'QUEUED', queuedAt: now.toISOString(), recipientEmail: to });
      } else {
        if (prior) return;
        rows.push({ ...record, templateCode: eventType, status: 'QUEUED', sentAt: '', queuedAt: now.toISOString() });
      }
      if (!db.persist()) throw new Error('Email reservation failed');
      finish = async status => {
        const row = rows.find(n => n.id === id)!;
        row.status = status;
        if (status === 'SENT') row.sentAt = new Date().toISOString();
        if (!db.persist()) throw new Error('Email status update failed');
      };
    } else {
      const data = { ...record, eventType, referenceId: order.id, status: 'QUEUED', sentAt: null, createdAt: now };
      const claim = retry
        ? await db.notification.updateMany({
            where: { id, channel: 'EMAIL', referenceId: order.id, eventType, OR: eligible() },
            data: { status: 'QUEUED', createdAt: now, sentAt: null, recipientEmail: to },
          })
        : await db.notification.createMany({ data: [data], skipDuplicates: true });
      if (!claim.count) return;
      finish = async status => {
        await db.notification.updateMany({ where: { id, createdAt: now, status: 'QUEUED' }, data: { status, sentAt: status === 'SENT' ? new Date() : null } });
      };
    }
    claimed = true;
    return sendEmail({ to, ...message }).then(() => 'SENT' as const, () => 'FAILED' as const).then(finish);

  }));
  return claimed;
}
