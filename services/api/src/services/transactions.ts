import type { PrismaClient } from '@prisma/client';
import type { DataStore, OrderRecord } from '../store/data-store.js';
import { isEmailConfigured, renderEmail, sendEmail, storeNotifyAddress } from './mailer.js';

const site = 'https://mangalroyalstudio.com';
const money = (v: unknown) => '₹' + Number(v).toLocaleString('en-IN', { maximumFractionDigits: 2 });
type Details = { street: string; images: Map<string, string> };

export function orderEmail(order: OrderRecord, details: Details, store: boolean) {
  const paragraphs = [store ? 'Payment received' : 'Thank you, ' + order.customerName + '. We have received your payment.'];
  const images: Record<number, string> = {};
  for (const line of order.lineItems) {
    const src = details.images.get(line.sku);
    if (src && /^(https:\/\/|\/(?!\/))/i.test(src)) {
      images[paragraphs.length] = src.startsWith('/') ? site + src : src;
    }
    paragraphs.push(line.title + ' · ' + line.sku + '\n' + line.metalPurity + ' gold · ' + line.quantity + ' × ' + money(line.purchaseTimePriceInr));
    const b = line.priceBreakup;
    if (b && b.matchesChargedPrice !== false) {
      const components = Object.entries({ 'Gold value': b.goldValueInr, Making: b.makingChargeValueInr, Diamonds: b.diamondValueInr, 'GST (3%)': b.gstAmountInr })
        .filter(([,v]) => Number.isFinite(Number(v))).map(([k,v]) => k + ' ' + money(v));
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

// The notification primary key reserves one delivery per audience across API replicas.
export async function notifyPaid(order: OrderRecord, db: PrismaClient | DataStore) {
  if (order.financialStatus !== 'PAID' || !isEmailConfigured()) return;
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
  await Promise.all([false, true].map(async store => {
    const to = store ? storeNotifyAddress() : order.customerEmail;
    if (!to) return;
    const eventType = store ? 'NEW_ORDER' : 'ORDER_CONFIRMATION';
    const id = eventType + ':' + order.id;
    const message = orderEmail(order, details, store);
    const record = { id, recipientEmail: to, subject: message.subject, body: '', channel: 'EMAIL' as const };
    let finish: (status: 'SENT' | 'FAILED') => Promise<void>;
    if ('getState' in db) {
      const rows = db.getState().notifications;
      if (rows.some(n => n.id === id)) return;
      rows.push({ ...record, templateCode: eventType, status: 'QUEUED', sentAt: '' });
      if (!db.persist()) throw new Error('Email reservation failed');
      finish = async status => {
        const row = rows.find(n => n.id === id)!;
        row.status = status;
        if (status === 'SENT') row.sentAt = new Date().toISOString();
        if (!db.persist()) throw new Error('Email status update failed');
      };
    } else {
      const claim = await db.notification.createMany({ data: [{ ...record, eventType, referenceId: order.id, status: 'QUEUED', sentAt: null }], skipDuplicates: true });
      if (!claim.count) return;
      finish = async status => {
        await db.notification.update({ where: { id }, data: { status, sentAt: status === 'SENT' ? new Date() : null } });
      };
    }
    const status = await sendEmail({ to, ...message }).then(() => 'SENT' as const, () => 'FAILED' as const);
    await finish(status);
  }));
}
