/**
 * HTTP-level tests for the courier integration: pincode check, checkout gates, admin booking, label, cancel,
 * tracking poll (order status + e-mails + POD), customer timeline, signed invoice link and the 7-day return flow.
 * Sequel, S3 and Razorpay are replaced by a fetch stub; every key and token here is synthetic.
 */
import crypto from 'node:crypto';
import request from 'supertest';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { ROLE_PERMISSIONS } from '@mrs/shared';
import { createApp } from '../app.js';
import { signAdminToken, signCustomerToken } from '../middleware/auth.js';
import { dbStore } from '../store/data-store.js';
import { ensureCustomer, ownerAdminToken } from '../test-support/tester-session.js';
import { setMailTransportForTests } from '../services/mailer.js';
import { MemoryShippingStore } from './shipping-store.js';
import { created, edd, LABEL_URL, NOT_FOUND, ok, SERVICEABLE_ORIGIN, serviceable, TEST_TOKEN, tracked } from './sequel-test-kit.js';

const ENV: Record<string, string> = {
  SEQUEL_ENV: 'test',
  SEQUEL_TEST_TOKEN: TEST_TOKEN,
  SEQUEL_BASE_URL: 'https://test.sequel247.com/',
  SEQUEL_STORE_CODE: 'MRJV',
  STOREFRONT_PUBLIC_URL: 'https://shop.test.invalid',
  EMAIL_FROM: 'Mangal Royal Studio <support@mangalroyalstudio.com>',
  RAZORPAY_MODE: 'test',
  RAZORPAY_KEY_ID: 'rzp_test_sequelroutes',
  RAZORPAY_KEY_SECRET: 'synthetic-razorpay-test-secret',
  RAZORPAY_WEBHOOK_SECRET: 'synthetic-webhook-test-secret',
  PII_ENCRYPTION_KEY: crypto.randomBytes(32).toString('hex'),
};
const prior = new Map<string, string | undefined>();

// ---- fake Sequel + S3 + Razorpay ---------------------------------------------------------------------------------
let blockedPins = new Set<string>();
let sequelDown = false;
let trackStatus: { status: string; events: Array<[string, string, string, string]> } = { status: 'SCREATED', events: [] };
let nextDocket = 6100000000;
const sequelCalls: Array<{ endpoint: string; body: Record<string, unknown> }> = [];
const providerOrders = new Map<string, number>();
let remoteOrderStatus: 'attempted' | 'paid' = 'attempted';
const POD_URL = 'https://bucket.s3.ap-south-1.amazonaws.com/exportPOD/pod.zip';

function fakeFetch(input: string | URL | Request, init?: RequestInit): Promise<Response> {
  const url = String(input);
  const json = (v: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json' } }));
  if (url.startsWith('https://test.sequel247.com/api/')) {
    if (sequelDown) return Promise.reject(new TypeError('fetch failed'));
    const endpoint = url.slice('https://test.sequel247.com/api/'.length);
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    sequelCalls.push({ endpoint, body });
    if (endpoint === 'checkServiceability') {
      if (body.pin_code === '400057') return json(SERVICEABLE_ORIGIN.json);
      return json(blockedPins.has(String(body.pin_code)) ? NOT_FOUND.json : serviceable('MUMBAI').json);
    }
    if (endpoint === 'shipment/calculateEDD') return json(edd().json);
    if (endpoint === 'shipment/create') return json(created(String(nextDocket++).padStart(10, '0')).json);
    if (endpoint === 'cancel') return json(ok({ message: 'Shipment is cancelled successfully' }).json);
    if (endpoint === 'track') return json(ok({ data: tracked(String(body.docket), trackStatus.status, trackStatus.events) }).json);
    if (endpoint === 'trackMultiple') {
      const dockets = body.dockets as string[];
      return json({ status: 'true', successShipments: Object.fromEntries(dockets.map((d) => [d, tracked(d, trackStatus.status, trackStatus.events)])), errorShipments: {} });
    }
    if (endpoint === 'podDownload') return json(ok({ link: `${POD_URL}?X-Amz-Signature=abc`, message: 'Successfully created file POD zip.' }).json);
    return json({ status: 'false', message: 'unknown' }, 404);
  }
  if (url.startsWith(LABEL_URL.split('?')[0]!)) return Promise.resolve(new Response(new Uint8Array(Buffer.from('%PDF-1.4\nlabel')), { status: 200, headers: { 'content-type': 'application/pdf' } }));
  if (url.startsWith(POD_URL)) return Promise.resolve(new Response(new Uint8Array(Buffer.from('PKzip')), { status: 200, headers: { 'content-type': 'application/zip' } }));
  if (url === 'https://api.razorpay.com/v1/orders' && init?.method === 'POST') {
    const body = JSON.parse(String(init.body)) as { amount: number };
    const id = `order_${crypto.randomBytes(6).toString('hex')}`;
    providerOrders.set(id, body.amount);
    return json({ id, amount: body.amount, currency: 'INR', status: 'created' });
  }
  if (url.startsWith('https://api.razorpay.com/v1/orders/')) {
    const id = decodeURIComponent(url.split('/').pop()!);
    const amount = providerOrders.get(id) ?? 0;
    return json({ id, amount, amount_paid: remoteOrderStatus === 'paid' ? amount : 0, currency: 'INR', status: remoteOrderStatus });
  }
  if (url.startsWith('https://api.razorpay.com/v1/payments/')) {
    const paymentId = decodeURIComponent(url.split('/').pop()!);
    const [orderId, amount] = [...providerOrders.entries()].at(-1)!;
    return json({ id: paymentId, order_id: orderId, amount, currency: 'INR', status: 'captured', captured: true, method: 'card' });
  }
  return Promise.resolve(new Response('{}', { status: 503 }));
}

// Env and the fetch stub must be in place before createApp() runs (at describe collection time).
for (const [k, v] of Object.entries(ENV)) {
  prior.set(k, process.env[k]);
  process.env[k] = v;
}
for (const k of ['RESEND_API_KEY', 'SMTP_HOST']) {
  prior.set(k, process.env[k]);
  delete process.env[k];
}
vi.stubGlobal('fetch', fakeFetch);
afterAll(() => {
  vi.unstubAllGlobals();
  for (const [k, v] of prior) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

const bearer = (t: string) => ({ authorization: `Bearer ${t}` });
const owner = () => ownerAdminToken();
const manager = () => signAdminToken({ id: 'usr-manager-1', email: 'manager@mangalroyalstudio.com', role: 'MANAGER', permissions: [...ROLE_PERMISSIONS.MANAGER] });
const pricingOperator = () => signAdminToken({ id: 'usr-operator-1', email: 'pricing@mangalroyalstudio.com', role: 'PRICING_OPERATOR', permissions: [...ROLE_PERMISSIONS.PRICING_OPERATOR] });
const ist = (d: Date) => new Date(d.getTime() + 5.5 * 3600_000).toISOString().replace('T', ' ').slice(0, 19);

describe('courier integration over HTTP', () => {
  const app = createApp();
  const shipping = app.locals.shipping as { service: { enabled: boolean }; store: MemoryShippingStore };
  const sku = 'MRS-PND-4001';
  const checkoutBody = (shippingAddress: Record<string, string>) => ({
    customerEmail: 'typed@example.test',
    customerName: 'Test Buyer',
    customerPhone: '+91 9820012345',
    shippingAddress,
    items: [{ sku, quantity: 1 }],
    paymentMethod: 'RAZORPAY',
  });
  const goodAddress = { line1: '1 Test Road', line2: 'Near the park', city: 'Mumbai', state: 'Maharashtra', pincode: '400050' };

  async function tester() {
    const email = `tester-${crypto.randomUUID()}@example.test`;
    const id = await ensureCustomer(email);
    expect((await request(app).post('/api/admin/purchase-testers').set(bearer(owner())).send({ email })).status).toBe(201);
    return { id, email, auth: bearer(signCustomerToken({ id, email })) };
  }
  const product = () => dbStore.getState().products.find((p) => p.sku === sku)!;

  async function paidOrder(address: Record<string, string> = goodAddress) {
    product().inventoryQuantity = 5;
    const t = await tester();
    const res = await request(app).post('/api/checkout/create-order').set(t.auth).send(checkoutBody(address));
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const orderId = res.body.order.id as string;
    const paymentId = `pay_${crypto.randomBytes(7).toString('hex')}`;
    const signature = crypto.createHmac('sha256', ENV.RAZORPAY_KEY_SECRET!).update(`${res.body.razorpayOrder.id}|${paymentId}`).digest('hex');
    remoteOrderStatus = 'paid';
    const verify = await request(app).post('/api/payments/razorpay/verify').set(t.auth).send({ orderId, razorpayOrderId: res.body.razorpayOrder.id, razorpayPaymentId: paymentId, razorpaySignature: signature });
    remoteOrderStatus = 'attempted';
    expect(verify.status, JSON.stringify(verify.body)).toBe(200);
    shipping.store.orders.set(orderId, { shippingAddress: address, invoiceNumber: null });
    shipping.store.netWeights.set(sku, 4.2);
    return { orderId, orderNumber: res.body.order.orderNumber as string, t };
  }

  const bookBody = { pickUpDate: 'Tomorrow', pickUpTime: '10:00-11:00', boxes: [{ boxNumber: `BX-${crypto.randomBytes(3).toString('hex')}`, lockNumber: 'LK1', lengthCm: 10, breadthCm: 8, heightCm: 5, grossWeightG: 60 }] };

  it('is enabled by the test token', () => {
    expect(shipping.service.enabled).toBe(true);
  });

  describe('pincode check', () => {
    it('answers "Delivered by <date>" for a serviceable PIN, "Not serviceable" for a blocked one, 400 for junk', async () => {
      const good = await request(app).get('/api/public/shipping/check?pincode=400050');
      expect(good.status).toBe(200);
      expect(good.body).toMatchObject({ state: 'SERVICEABLE', pincode: '400050' });
      expect(good.body.message).toMatch(/^Delivered by /);
      blockedPins.add('999999');
      const bad = await request(app).get('/api/v1/public/shipping/check?pincode=999999');
      expect(bad.body).toMatchObject({ state: 'NOT_SERVICEABLE', message: 'Not serviceable — contact us on WhatsApp' });
      expect((await request(app).get('/api/public/shipping/check?pincode=12')).status).toBe(400);
      // the old simulated route now returns the real answer, never fake couriers
      const legacy = await request(app).get('/api/shipping/serviceability?pincode=400050');
      expect(legacy.body.couriers).toBeUndefined();
      expect(legacy.body.state).toBe('SERVICEABLE');
    });

    it('never exposes the token, hub, tier or call times', async () => {
      const res = await request(app).get('/api/public/shipping/check?pincode=400051');
      const text = JSON.stringify(res.body);
      expect(text).not.toContain(TEST_TOKEN);
      expect(text).not.toMatch(/hub|tier|region|Call_Time/i);
    });
  });

  describe('checkout gates', () => {
    it('blocks an unserviceable PIN with the WhatsApp message', async () => {
      blockedPins.add('999998');
      product().inventoryQuantity = 5;
      const t = await tester();
      const res = await request(app).post('/api/checkout/create-order').set(t.auth).send(checkoutBody({ ...goodAddress, pincode: '999998' }));
      expect(res.status).toBe(422);
      expect(res.body).toMatchObject({ error: 'PINCODE_NOT_SERVICEABLE', message: 'Not serviceable — contact us on WhatsApp' });
    });

    it('enforces 50 characters per address line', async () => {
      product().inventoryQuantity = 5;
      const t = await tester();
      const long1 = await request(app).post('/api/checkout/create-order').set(t.auth).send(checkoutBody({ ...goodAddress, line1: 'x'.repeat(51) }));
      expect(long1.status).toBe(400);
      expect(JSON.stringify(long1.body)).toContain('50 characters');
      const long2 = await request(app).post('/api/checkout/create-order').set(t.auth).send(checkoutBody({ ...goodAddress, line2: 'y'.repeat(51) }));
      expect(long2.status).toBe(400);
      const exact = await request(app).post('/api/checkout/create-order').set(t.auth).send(checkoutBody({ ...goodAddress, line1: 'x'.repeat(50), line2: 'y'.repeat(50) }));
      expect(exact.status).toBe(201);
    });

    it('does not block a sale when the courier is unreachable', async () => {
      sequelDown = true;
      try {
        product().inventoryQuantity = 5;
        const t = await tester();
        const res = await request(app).post('/api/checkout/create-order').set(t.auth).send(checkoutBody({ ...goodAddress, pincode: '411001' }));
        expect(res.status).toBe(201);
        expect((await request(app).get('/api/public/shipping/check?pincode=411002')).body.state).toBe('UNAVAILABLE');
      } finally {
        sequelDown = false;
      }
    });

    it('still refuses cash on delivery', async () => {
      product().inventoryQuantity = 5;
      const t = await tester();
      const res = await request(app).post('/api/checkout/create-order').set(t.auth).send({ ...checkoutBody(goodAddress), paymentMethod: 'COD_STUDIO_PICKUP' });
      expect(res.status).toBe(422);
    });
  });

  describe('admin booking, label, cancel', () => {
    it('needs ORDERS_MANAGE to book; ORDERS_VIEW alone can read', async () => {
      const { orderId } = await paidOrder();
      expect((await request(app).post(`/api/admin/orders/${orderId}/shipping/book`).send(bookBody)).status).toBe(401);
      expect((await request(app).post(`/api/admin/orders/${orderId}/shipping/book`).set(bearer(pricingOperator())).send(bookBody)).status).toBe(403);
      expect((await request(app).get(`/api/admin/orders/${orderId}/shipping`).set(bearer(manager()))).status).toBe(200);
    });

    it('books a shipment, stores the label PDF, records the tracking number, then cancels it', async () => {
      const { orderId, orderNumber } = await paidOrder();
      const before = sequelCalls.length;
      const res = await request(app).post(`/api/admin/orders/${orderId}/shipping/book`).set(bearer(manager())).send(bookBody);
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      expect(res.body).toMatchObject({ labelStored: true, shipment: { status: 'SCREATED', direction: 'OUTBOUND', hasLabel: true, canCancel: true, environment: 'test' } });
      const docket = res.body.shipment.docketNumber as string;
      const create = sequelCalls.slice(before).find((c) => c.endpoint === 'shipment/create')!.body;
      expect(create).toMatchObject({ fromStoreCode: 'MRJV', serviceType: 'valuable', shipmentType: 'D&J', OrderNumber: orderNumber, net_weight: '4.2' });
      expect(create).not.toHaveProperty('codValue');
      expect(JSON.stringify(res.body)).not.toContain(TEST_TOKEN);

      // label is served from our copy, as a PDF, to admins only
      const label = await request(app).get(`/api/admin/shipments/${res.body.shipment.id}/label`).set(bearer(manager()));
      expect(label.status).toBe(200);
      expect(label.headers['content-type']).toContain('application/pdf');
      expect((await request(app).get(`/api/admin/shipments/${res.body.shipment.id}/label`)).status).toBe(401);

      // order carries the docket as its tracking number
      const workflow = await request(app).get(`/api/admin/orders/${orderId}/workflow`).set(bearer(owner()));
      expect(workflow.body.tracking).toEqual({ trackingNumber: docket, carrier: 'Sequel 24/7 Secure' });

      // booking twice is refused
      const again = await request(app).post(`/api/admin/orders/${orderId}/shipping/book`).set(bearer(manager())).send({ ...bookBody, boxes: [{ ...bookBody.boxes[0], boxNumber: 'OTHER-1' }] });
      expect(again.status).toBe(409);
      expect(again.body.error).toBe('SHIPMENT_EXISTS');

      const cancel = await request(app).post(`/api/admin/shipments/${res.body.shipment.id}/cancel`).set(bearer(manager())).send({ reason: 'Customer asked us to hold' });
      expect(cancel.status, JSON.stringify(cancel.body)).toBe(200);
      expect(cancel.body.shipment).toMatchObject({ status: 'SCANCELLED', canCancel: false });
      expect(sequelCalls.some((c) => c.endpoint === 'cancel' && c.body.docket === docket && c.body.cancelReason === 'Customer asked us to hold')).toBe(true);
      const audit = dbStore.getState().auditLogs.filter((l) => l.entityId === orderId).map((l) => l.action);
      expect(audit).toEqual(expect.arrayContaining(['SEQUEL_SHIPMENT_BOOKED', 'SEQUEL_SHIPMENT_CANCELLED']));
    });

    it('refuses to book an unpaid order', async () => {
      product().inventoryQuantity = 5;
      const t = await tester();
      const res = await request(app).post('/api/checkout/create-order').set(t.auth).send(checkoutBody(goodAddress));
      const r = await request(app).post(`/api/admin/orders/${res.body.order.id}/shipping/book`).set(bearer(owner())).send(bookBody);
      expect(r.status).toBe(409);
      expect(r.body.error).toBe('ORDER_NOT_PAID');
    });

    it('validates the form server-side', async () => {
      const { orderId } = await paidOrder();
      const bad = await request(app).post(`/api/admin/orders/${orderId}/shipping/book`).set(bearer(owner())).send({ ...bookBody, pickUpDate: 'Friday' });
      expect(bad.status).toBe(400);
      const slot = await request(app).post(`/api/admin/orders/${orderId}/shipping/book`).set(bearer(owner())).send({ ...bookBody, pickUpTime: '03:00-04:00' });
      expect(slot.status).toBe(400);
      expect(slot.body.error).toBe('VALIDATION_ERROR');
    });
  });

  describe('tracking, customer timeline, POD, invoice link', () => {
    it('poll -> order Shipped, e-mail at picked up / out for delivery / delivered, POD stored, timeline shown to the owner only', async () => {
      const mails: Array<{ to: string; subject: string; replyTo?: string }> = [];
      setMailTransportForTests(async (m) => {
        mails.push({ to: String(m.to), subject: m.subject, replyTo: m.replyTo });
      });
      try {
        const { orderId, orderNumber, t } = await paidOrder();
        const booked = await request(app).post(`/api/admin/orders/${orderId}/shipping/book`).set(bearer(owner())).send(bookBody);
        const docket = booked.body.shipment.docketNumber as string;
        const poll = () => request(app).post('/api/admin/shipping/poll').set(bearer(owner()));
        const now = new Date();
        const events = (codes: string[]): Array<[string, string, string, string]> => codes.map((c, i) => [c, `desc ${c}`, 'MUMBAI', ist(new Date(now.getTime() - (codes.length - i) * 3600_000))]);

        trackStatus = { status: 'SCHECKIN', events: events(['SCREATED', 'SCHECKIN']) };
        expect((await poll()).body.changed).toBeGreaterThanOrEqual(1);
        trackStatus = { status: 'SDELASN', events: events(['SCREATED', 'SCHECKIN', 'SLINREC', 'SDELASN']) };
        await poll();
        await poll(); // no change: no repeat mail
        trackStatus = { status: 'SDELVD', events: events(['SCREATED', 'SCHECKIN', 'SDELASN', 'SDELVD']) };
        await poll();

        const mine = mails.filter((m) => m.to === t.email);
        expect(mine.map((m) => m.subject)).toEqual([`Your order ${orderNumber} has been picked up`, `Your order ${orderNumber} is out for delivery`, `Your order ${orderNumber} has been delivered`]);
        expect(mine.every((m) => m.replyTo === 'support@mangalroyalstudio.com')).toBe(true);

        const order = await request(app).get(`/api/admin/orders/${orderId}`).set(bearer(owner()));
        expect(order.body.order.fulfillmentStatus).toBe('DELIVERED');

        // POD is on the shipment for admin
        const view = await request(app).get(`/api/admin/orders/${orderId}/shipping`).set(bearer(owner()));
        expect(view.body.shipments[0]).toMatchObject({ docketNumber: docket, status: 'SDELVD', hasPod: true });
        const pod = await request(app).get(`/api/admin/shipments/${view.body.shipments[0].id}/pod`).set(bearer(owner()));
        expect(pod.status).toBe(200);
        expect(pod.headers['content-type']).toContain('zip');

        // customer timeline: own order only, no internals
        const timeline = await request(app).get(`/api/customer/orders/${orderId}/shipments`).set(t.auth);
        expect(timeline.status).toBe(200);
        const s = timeline.body.shipments[0];
        expect(s).toMatchObject({ docketNumber: docket, status: 'SDELVD', statusLabel: 'Delivered' });
        expect(s.events.map((e: { label: string }) => e.label)).toEqual(['Shipment booked', 'Picked up', 'Out for delivery', 'Delivered']);
        expect(s.events[0]).toMatchObject({ description: 'desc SCREATED', location: 'MUMBAI' });
        expect(JSON.stringify(timeline.body)).not.toMatch(/brn|createdBy|requestJson|boxes|lock_number/i);
        const stranger = await tester();
        expect((await request(app).get(`/api/customer/orders/${orderId}/shipments`).set(stranger.auth)).status).toBe(404);
        expect((await request(app).get(`/api/customer/orders/${orderId}/shipments`)).status).toBe(401);

        // 7-day returns: open after delivery, request -> approve -> book reverse pickup
        const elig = await request(app).get(`/api/customer/orders/${orderId}/returns`).set(t.auth);
        expect(elig.body).toMatchObject({ eligible: true });
        const reqRes = await request(app).post(`/api/customer/orders/${orderId}/returns`).set(t.auth).send({ kind: 'RETURN', reason: 'Size does not fit' });
        expect(reqRes.status, JSON.stringify(reqRes.body)).toBe(201);
        const returnId = reqRes.body.request.id as string;
        expect((await request(app).post(`/api/customer/orders/${orderId}/returns`).set(t.auth).send({ kind: 'RETURN', reason: 'second request' })).status).toBe(409);
        const early = await request(app).post(`/api/admin/returns/${returnId}/book-pickup`).set(bearer(owner())).send({ ...bookBody, boxes: [{ ...bookBody.boxes[0], boxNumber: 'RET-1' }] });
        expect(early.status).toBe(409);
        expect((await request(app).post(`/api/admin/returns/${returnId}/decision`).set(bearer(owner())).send({ decision: 'APPROVED', note: 'ok' })).status).toBe(200);
        const book = await request(app).post(`/api/admin/returns/${returnId}/book-pickup`).set(bearer(owner())).send({ ...bookBody, boxes: [{ ...bookBody.boxes[0], boxNumber: 'RET-1' }] });
        expect(book.status, JSON.stringify(book.body)).toBe(201);
        expect(book.body.shipment).toMatchObject({ direction: 'RETURN', returnRequestId: returnId });
        const reverse = sequelCalls.filter((c) => c.endpoint === 'shipment/create').at(-1)!.body;
        expect(reverse).toMatchObject({ toAddress: 'MRJV' });
        expect((reverse.fromStoreCode as Record<string, string>).pinCode).toBe('400050');
        // a delivered-order return docket never moves the order or mails the customer again
        trackStatus = { status: 'SCHECKIN', events: events(['SCREATED', 'SCHECKIN']) };
        const mailCount = mails.length;
        await poll();
        expect(mails.length).toBe(mailCount);
        expect((await request(app).get(`/api/admin/orders/${orderId}`).set(bearer(owner()))).body.order.fulfillmentStatus).toBe('DELIVERED');
      } finally {
        setMailTransportForTests(null);
        trackStatus = { status: 'SCREATED', events: [] };
      }
    });

    it('serves the invoice PDF only through a valid, unexpired signed link', async () => {
      const { orderId } = await paidOrder();
      const before = sequelCalls.length;
      const booked = await request(app).post(`/api/admin/orders/${orderId}/shipping/book`).set(bearer(owner())).send(bookBody);
      expect(booked.status).toBe(201);
      const invoice = (sequelCalls.slice(before).find((c) => c.endpoint === 'shipment/create')!.body.invoice as Array<{ invoiceURL: string }>)[0]!;
      const url = new URL(invoice.invoiceURL);
      expect(url.origin).toBe('https://shop.test.invalid');
      const path = url.pathname.replace('/api/v1', '/api') + url.search;
      const good = await request(app).get(path);
      expect(good.status, good.text).toBe(200);
      expect(good.headers['content-type']).toContain('application/pdf');
      expect(Buffer.from(good.body).subarray(0, 5).toString()).toBe('%PDF-');
      expect((await request(app).get(path.replace(/sig=.{6}/, 'sig=AAAAAA'))).status).toBe(403);
      expect((await request(app).get(path.replace(/exp=\d+/, 'exp=1'))).status).toBe(403);
      expect((await request(app).get(`/api/public/sequel/invoice/${orderId}.pdf`)).status).toBe(403);
      const other = path.replace(orderId, crypto.randomUUID());
      expect((await request(app).get(other)).status).toBe(403);
    });
  });
});
