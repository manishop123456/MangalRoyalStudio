import { describe, expect, it, vi } from 'vitest';
import { ShippingService, ShippingError, NOT_SERVICEABLE_MESSAGE, type Milestone, type OrderLite, type ShippingHooks } from './sequel-service.js';
import { MemoryShippingStore } from './shipping-store.js';
import { created, edd, fakeSequel, LABEL_URL, makeClient, NOT_FOUND, ok, SERVICEABLE_ORIGIN, serviceable, tracked, type Handler } from './sequel-test-kit.js';

const NOW = new Date('2026-12-18T04:30:00Z'); // Friday 10:00 IST
const actor = { email: 'owner@mangalroyalstudio.com', role: 'OWNER' };

const order = (patch: Partial<OrderLite> = {}): OrderLite => ({
  id: 'ord-1',
  orderNumber: 'MRS-TEST-1',
  customerId: 'cust-1',
  customerName: 'Asha Rao',
  customerEmail: 'asha@example.com',
  customerPhone: '+91 98765 43210',
  shippingPincode: '590001',
  totalPriceInr: '23303.00',
  financialStatus: 'PAID',
  fulfillmentStatus: 'CONFIRMED',
  lineItems: [{ sku: 'SKU-A', quantity: 1 }, { sku: 'SKU-B', quantity: 2 }],
  ...patch,
});

const boxes = [{ boxNumber: 'BX1', lockNumber: 'LK1', lengthCm: 10, breadthCm: 8, heightCm: 5, grossWeightG: 60 }];
const book = { boxes, pickUpDate: 'Tomorrow' as const, pickUpTime: '10:00-11:00' };

const pdf = Buffer.from('%PDF-1.4\n%fake label\n');

function setup(opts: { handlers?: Record<string, Handler | (Handler | Error)[]>; order?: OrderLite; sequel?: boolean; files?: Parameters<typeof fakeSequel>[1] } = {}) {
  const store = new MemoryShippingStore();
  store.orders.set('ord-1', { shippingAddress: { line1: '12 Lake View Road', line2: 'Near Park', city: 'Belgaum', state: 'Karnataka', pincode: '590001' }, invoiceNumber: null });
  store.netWeights.set('SKU-A', 1.5);
  store.netWeights.set('SKU-B', 1.35);
  let current = opts.order ?? order();
  const events: string[] = [];
  const hooks: ShippingHooks = {
    getOrder: async (id) => (id === current.id || id === current.orderNumber ? { ...current } : null),
    invoiceNumberFor: (o) => `INV-MRS-${o.orderNumber.replace('MRS-', '')}`,
    invoiceUrlFor: () => 'https://mangalroyalstudio.com/api/v1/public/sequel/invoice/ord-1.pdf?exp=1&sig=abcdefabcdefabcdefabcdef',
    audit: vi.fn(async () => undefined),
    onBooked: vi.fn(async () => undefined),
    onOutboundStatus: vi.fn(async (_o, _s, from, to) => {
      events.push(`order:${from}->${to}`);
    }),
    notifyCustomer: vi.fn(async (_o, _s, m: Milestone) => {
      events.push(`mail:${m}`);
      return 'sent' as const;
    }),
  };
  const sequel = fakeSequel(
    {
      checkServiceability: [((b: Record<string, unknown>) => (b.pin_code === '400057' ? SERVICEABLE_ORIGIN : serviceable())) as Handler],
      'shipment/calculateEDD': edd() as never,
      'shipment/create': created() as never,
      cancel: ok({ message: 'Shipment is cancelled successfully' }) as never,
      track: ok({ data: tracked('0610065926', 'SCREATED') }) as never,
      ...opts.handlers,
    },
    { [LABEL_URL.split('?')[0]!]: { body: pdf }, ...(opts.files ?? {}) }
  );
  const service = new ShippingService({
    client: opts.sequel === false ? null : makeClient(sequel.impl),
    store,
    hooks,
    now: () => NOW,
    fetchImpl: sequel.impl,
  });
  return { service, store, hooks, sequel, events, setOrder: (o: OrderLite) => (current = o) };
}

describe('pincode check + delivery date', () => {
  it('serviceable PIN: "Delivered by <date>", using the next pickup day from the origin PIN', async () => {
    const { service, sequel } = setup();
    const res = await service.checkPincode('590001');
    expect(res).toMatchObject({ state: 'SERVICEABLE', city: 'BELGAUM', estimatedDelivery: '2026-12-24T14:30:00.000Z' });
    expect(res.message).toMatch(/^Delivered by Thu.*24 Dec/);
    // Friday 10:00 IST, origin last call time 17:00 -> pickup today
    expect(sequel.callsTo('shipment/calculateEDD')[0]!.body).toMatchObject({ origin_pincode: '400057', destination_pincode: '590001', pickup_date: '2026-12-18' });
  });

  it('unserviceable PIN: the WhatsApp message', async () => {
    const { service } = setup({ handlers: { checkServiceability: [((b: Record<string, unknown>) => (b.pin_code === '400057' ? SERVICEABLE_ORIGIN : NOT_FOUND)) as Handler] } });
    expect(await service.checkPincode('999999')).toMatchObject({ state: 'NOT_SERVICEABLE', message: NOT_SERVICEABLE_MESSAGE });
    expect(NOT_SERVICEABLE_MESSAGE).toBe('Not serviceable — contact us on WhatsApp');
  });

  it('caches definite answers per pincode for 24h (one Sequel round trip)', async () => {
    const { service, sequel } = setup();
    await service.checkPincode('590001');
    await service.checkPincode('590001');
    await service.checkPincode(' 590001 ');
    expect(sequel.callsTo('checkServiceability').filter((c) => c.body.pin_code === '590001')).toHaveLength(1);
    expect(sequel.callsTo('shipment/calculateEDD')).toHaveLength(1);
    expect(sequel.callsTo('checkServiceability').filter((c) => c.body.pin_code === '400057')).toHaveLength(1);
  });

  it('shares one lookup between simultaneous checks', async () => {
    const { service, sequel } = setup();
    await Promise.all([service.checkPincode('590001'), service.checkPincode('590001'), service.checkPincode('590001')]);
    expect(sequel.callsTo('shipment/calculateEDD')).toHaveLength(1);
  });

  it('does not cache an outage, and reports UNAVAILABLE instead of blocking', async () => {
    const down = new TypeError('fetch failed');
    const { service, sequel } = setup({ handlers: { checkServiceability: [((b: Record<string, unknown>) => (b.pin_code === '400057' ? SERVICEABLE_ORIGIN : down)) as Handler] } });
    const first = await service.checkPincode('590001');
    expect(first.state).toBe('UNAVAILABLE');
    const calls = sequel.callsTo('checkServiceability').length;
    await service.checkPincode('590001');
    expect(sequel.callsTo('checkServiceability').length).toBeGreaterThan(calls);
  });

  it('serviceable without a date when EDD fails', async () => {
    const { service } = setup({ handlers: { 'shipment/calculateEDD': { json: { status: 'false', message: 'Invalid Date format', code: 105 } } as never } });
    const res = await service.checkPincode('590001');
    expect(res.state).toBe('SERVICEABLE');
    expect(res.estimatedDelivery).toBeUndefined();
  });

  it('rejects malformed PINs and is dark when the courier is not configured', async () => {
    expect((await setup().service.checkPincode('12345')).state).toBe('INVALID');
    expect((await setup({ sequel: false }).service.checkPincode('590001')).state).toBe('DISABLED');
  });
});

describe('booking an outbound shipment', () => {
  it('books, stores docket + brn + EDD, downloads the label immediately and tells the order', async () => {
    const { service, store, sequel, hooks } = setup();
    const { shipment, labelStored } = await service.bookOutbound('ord-1', book, actor);
    expect(labelStored).toBe(true);
    expect(shipment).toMatchObject({ docketNumber: '0610065926', brn: 'A303737', status: 'SCREATED', direction: 'OUTBOUND', environment: 'test', estimatedDelivery: '2026-12-24T14:30:00.000Z', hasLabel: true, invoiceNumber: 'INV-MRS-TEST-1' });
    expect(await store.getLabel(shipment.id)).toEqual(pdf);
    expect(sequel.downloads[0]).toContain('0610065926.pdf');

    const body = sequel.callsTo('shipment/create')[0]!.body;
    expect(body).toMatchObject({
      location: 'domestic', shipmentType: 'D&J', serviceType: 'valuable', fromStoreCode: 'MRJV', OrderNumber: 'MRS-TEST-1',
      pickUpDate: 'Tomorrow', pickUpTime: '10:00-11:00', no_of_packages: '1', net_value: '23303', gross_weight: '60',
    });
    expect(body.net_weight).toBe('4.2'); // 1.5 + 2 x 1.35 from the product records
    expect(body).not.toHaveProperty('codValue');
    expect(body.toAddress).toMatchObject({ consignee_name: 'Asha Rao', address_line1: '12 Lake View Road', address_line2: 'Near Park', pinCode: '590001', auth_receiver_phone: '9876543210' });
    expect((body.invoice as Array<Record<string, string>>)[0]).toMatchObject({ invoiceNumber: 'INV-MRS-TEST-1', invoiceURL: expect.stringContaining('/api/v1/public/sequel/invoice/') });
    expect(hooks.onBooked).toHaveBeenCalledTimes(1);
    expect(hooks.audit).toHaveBeenCalledWith(expect.objectContaining({ action: 'SEQUEL_SHIPMENT_BOOKED' }));
  });

  it('keeps the booking when the label cannot be fetched, and says so', async () => {
    const { service, store } = setup({ files: { [LABEL_URL.split('?')[0]!]: { body: 'nope', status: 403 } } });
    const { shipment, labelStored } = await service.bookOutbound('ord-1', book, actor);
    expect(labelStored).toBe(false);
    expect(shipment.docketNumber).toBe('0610065926');
    expect(await store.getLabel(shipment.id)).toBeNull();
  });

  it('refuses to store something that is not a PDF', async () => {
    const { service } = setup({ files: { [LABEL_URL.split('?')[0]!]: { body: '<html>error</html>', type: 'text/html' } } });
    expect((await service.bookOutbound('ord-1', book, actor)).labelStored).toBe(false);
  });

  it('only fetches the label from an S3 host', async () => {
    const evil = created();
    ((evil.json as unknown as { data: Record<string, unknown> }).data).docket_print = 'http://169.254.169.254/latest/meta-data';
    const { service, sequel } = setup({ handlers: { 'shipment/create': evil as never } });
    expect((await service.bookOutbound('ord-1', book, actor)).labelStored).toBe(false);
    expect(sequel.downloads).toHaveLength(0);
  });

  const rejects = async (promise: Promise<unknown>, code: string) => {
    const err = await promise.catch((e) => e);
    expect(err).toBeInstanceOf(ShippingError);
    expect((err as ShippingError).code).toBe(code);
    return err as ShippingError;
  };

  it('requires a paid order', async () => {
    const { service, sequel } = setup({ order: order({ financialStatus: 'PENDING' }) });
    await rejects(service.bookOutbound('ord-1', book, actor), 'ORDER_NOT_PAID');
    expect(sequel.callsTo('shipment/create')).toHaveLength(0);
  });

  it('refuses a second live docket for the same order, but allows rebooking after a cancel', async () => {
    const { service, store } = setup({ handlers: { 'shipment/create': [created('0610065926') as never, created('0610065927') as never] } });
    const first = await service.bookOutbound('ord-1', book, actor);
    await rejects(service.bookOutbound('ord-1', book, actor), 'SHIPMENT_EXISTS');
    await store.updateShipment(first.shipment.id, { status: 'SCANCELLED' });
    const second = await service.bookOutbound('ord-1', { ...book, boxes: [{ ...boxes[0]!, boxNumber: 'BX2' }] }, actor);
    expect(second.shipment.docketNumber).toBe('0610065927');
  });

  it('blocks address lines over 50 characters before calling Sequel', async () => {
    const { service, store, sequel } = setup();
    store.orders.set('ord-1', { shippingAddress: { line1: 'x'.repeat(51), city: 'Belgaum', state: 'Karnataka', pincode: '590001' }, invoiceNumber: null });
    const err = await rejects(service.bookOutbound('ord-1', book, actor), 'ADDRESS_INVALID');
    expect(err.message).toContain('50');
    expect(sequel.callsTo('shipment/create')).toHaveLength(0);
  });

  it('blocks an unserviceable PIN', async () => {
    const { service, sequel } = setup({ handlers: { checkServiceability: [((b: Record<string, unknown>) => (b.pin_code === '400057' ? SERVICEABLE_ORIGIN : NOT_FOUND)) as Handler] } });
    await rejects(service.bookOutbound('ord-1', book, actor), 'PINCODE_NOT_SERVICEABLE');
    expect(sequel.callsTo('shipment/create')).toHaveLength(0);
  });

  it('never invents a weight: missing net weight blocks the booking and names the SKU', async () => {
    const { service, store } = setup();
    store.netWeights.set('SKU-B', null);
    const err = await rejects(service.bookOutbound('ord-1', book, actor), 'NET_WEIGHT_MISSING');
    expect(err.message).toContain('SKU-B');
  });

  it('blocks a total net weight the courier would reject (under 1 g)', async () => {
    const { service, store } = setup();
    store.netWeights.set('SKU-A', 0.2);
    store.netWeights.set('SKU-B', 0.1);
    await rejects(service.bookOutbound('ord-1', book, actor), 'NET_WEIGHT_OUT_OF_RANGE');
  });

  it('validates boxes, pickup day and slot', async () => {
    const { service } = setup();
    await rejects(service.bookOutbound('ord-1', { ...book, boxes: [] }, actor), 'VALIDATION_ERROR');
    await rejects(service.bookOutbound('ord-1', { ...book, boxes: [{ ...boxes[0]!, lengthCm: 0 }] }, actor), 'VALIDATION_ERROR');
    await rejects(service.bookOutbound('ord-1', { ...book, pickUpTime: '3am' }, actor), 'VALIDATION_ERROR');
    await rejects(service.bookOutbound('ord-1', { ...book, pickUpDate: 'Monday' as never }, actor), 'VALIDATION_ERROR');
  });

  it('surfaces Sequel validation errors and saves nothing', async () => {
    const { service, store } = setup({
      handlers: { 'shipment/create': { json: { status: 'false', message: 'Sent Data is not valid', code: 103, errorInfo: { boxes: 'Boxes data count should be equal to Number of packages.' } } } as never },
    });
    const err = await rejects(service.bookOutbound('ord-1', book, actor), 'COURIER_REJECTED');
    expect(err.details).toMatchObject({ code: 103, errorInfo: { boxes: expect.stringContaining('Number of packages') } });
    expect(store.shipments.size).toBe(0);
  });

  it('on a network failure the outcome is "unknown": exactly one attempt, nothing saved, order number named', async () => {
    const { service, store, sequel } = setup({ handlers: { 'shipment/create': new TypeError('fetch failed') as never } });
    const err = await rejects(service.bookOutbound('ord-1', book, actor), 'BOOKING_OUTCOME_UNKNOWN');
    expect(err.details).toMatchObject({ orderNumber: 'MRS-TEST-1' });
    expect(sequel.callsTo('shipment/create')).toHaveLength(1);
    expect(store.shipments.size).toBe(0);
  });

  it('is dark when the courier is not configured', async () => {
    await expect(setup({ sequel: false }).service.bookOutbound('ord-1', book, actor)).rejects.toMatchObject({ code: 'SHIPPING_NOT_CONFIGURED' });
  });
});

describe('cancel', () => {
  it('cancels while booked, with a reason', async () => {
    const { service, sequel, store } = setup();
    const { shipment } = await service.bookOutbound('ord-1', book, actor);
    const cancelled = await service.cancel(shipment.id, 'Customer asked to hold the order', actor);
    expect(cancelled).toMatchObject({ status: 'SCANCELLED', cancelReason: 'Customer asked to hold the order' });
    expect(sequel.callsTo('cancel')[0]!.body).toMatchObject({ docket: '0610065926', cancelReason: 'Customer asked to hold the order' });
    expect((await store.getShipment(shipment.id))?.cancelledAt).toBeTruthy();
  });

  it('refuses once the status is past booked, without calling Sequel', async () => {
    const { service, sequel, store } = setup();
    const { shipment } = await service.bookOutbound('ord-1', book, actor);
    await store.updateShipment(shipment.id, { status: 'SCHECKIN' });
    await expect(service.cancel(shipment.id, 'too late', actor)).rejects.toMatchObject({ code: 'CANNOT_CANCEL' });
    expect(sequel.callsTo('cancel')).toHaveLength(0);
  });

  it('refuses when the courier has picked it up since the last poll (fresh track first)', async () => {
    const { service, sequel } = setup({ handlers: { track: ok({ data: tracked('0610065926', 'SCHECKIN', [['SCHECKIN', 'Picked up', 'MUMBAI', '2026-12-19 11:05:00']]) }) as never } });
    const { shipment } = await service.bookOutbound('ord-1', book, actor);
    await expect(service.cancel(shipment.id, 'changed my mind', actor)).rejects.toMatchObject({ code: 'CANNOT_CANCEL' });
    expect(sequel.callsTo('cancel')).toHaveLength(0);
  });

  it('passes the courier refusal through (already picked up at their end)', async () => {
    const { service } = setup({ handlers: { cancel: { json: { status: 'false', message: 'Docket number is already pickedup', code: 103, errorInfo: {} } } as never } });
    const { shipment } = await service.bookOutbound('ord-1', book, actor);
    await expect(service.cancel(shipment.id, 'whatever', actor)).rejects.toMatchObject({ code: 'COURIER_REJECTED', message: 'Docket number is already pickedup' });
  });

  it('needs a reason', async () => {
    const { service } = setup();
    const { shipment } = await service.bookOutbound('ord-1', book, actor);
    await expect(service.cancel(shipment.id, ' ', actor)).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
  });
});

describe('tracking poll', () => {
  const multi = (status: string, events: Array<[string, string, string, string]> = []) =>
    ({ json: { status: 'true', successShipments: { '0610065926': tracked('0610065926', status, events) }, errorShipments: {} } }) as never;
  const ev = (code: string, d: string): [string, string, string, string] => [code, `event ${code}`, 'MUMBAI', d];

  it('moves the order and e-mails once per milestone (picked up, out for delivery, delivered)', async () => {
    const h: Handler[] = [
      () => multi('SCHECKIN', [ev('SCREATED', '2026-12-18 16:00:00'), ev('SCHECKIN', '2026-12-19 11:05:00')]),
      () => multi('SCHECKIN', [ev('SCREATED', '2026-12-18 16:00:00'), ev('SCHECKIN', '2026-12-19 11:05:00')]), // unchanged: no repeat mail
      () => multi('SLINORIN', [ev('SCHECKIN', '2026-12-19 11:05:00'), ev('SLINORIN', '2026-12-19 20:00:00')]),
      () => multi('SDELASN', [ev('SDELASN', '2026-12-23 09:00:00')]),
      () => multi('SDELVD', [ev('SDELVD', '2026-12-23 15:00:00')]),
    ];
    const { service, store, events } = setup({
      handlers: {
        trackMultiple: h,
        podDownload: ok({ link: 'https://bucket.s3.ap-south-1.amazonaws.com/exportPOD/x.zip?X-Amz-Signature=1' }) as never,
      },
      files: { 'https://bucket.s3.ap-south-1.amazonaws.com/exportPOD/x.zip': { body: Buffer.from('PK\u0003\u0004zip'), type: 'application/zip' } },
    });
    const { shipment } = await service.bookOutbound('ord-1', book, actor);
    for (let i = 0; i < 5; i += 1) await service.pollOnce();
    expect(events).toEqual(['order:SCREATED->SCHECKIN', 'mail:SCHECKIN', 'order:SCHECKIN->SLINORIN', 'order:SLINORIN->SDELASN', 'mail:SDELASN', 'order:SDELASN->SDELVD', 'mail:SDELVD']);
    const final = await store.getShipment(shipment.id);
    expect(final).toMatchObject({ status: 'SDELVD', lastNotifiedStatus: 'SDELVD' });
    expect(final!.trackingEvents.at(-1)).toMatchObject({ code: 'SDELVD' });
    // delivered -> POD fetched and stored on the order's shipment
    expect(final!.hasPod).toBe(true);
    expect((await store.getPod(shipment.id))?.contentType).toBe('application/zip');
  });

  it('sends only the furthest milestone when a docket jumps ahead', async () => {
    const { service, events } = setup({ handlers: { trackMultiple: multi('SDELVD', [ev('SDELVD', '2026-12-23 15:00:00')]), podDownload: { json: { status: 'false', message: 'x' } } as never } });
    await service.bookOutbound('ord-1', book, actor);
    await service.pollOnce();
    expect(events.filter((e) => e.startsWith('mail:'))).toEqual(['mail:SDELVD']);
  });

  it('retries a failed e-mail on the next poll, never double-sends a sent one', async () => {
    const { service, hooks } = setup({ handlers: { trackMultiple: multi('SCHECKIN', [ev('SCHECKIN', '2026-12-19 11:05:00')]) } });
    (hooks.notifyCustomer as ReturnType<typeof vi.fn>).mockResolvedValueOnce('failed');
    await service.bookOutbound('ord-1', book, actor);
    await service.pollOnce();
    await service.pollOnce();
    await service.pollOnce();
    expect(hooks.notifyCustomer).toHaveBeenCalledTimes(2);
  });

  it('ignores a poll that reports an earlier status, and ignores dockets Sequel has no tracking for yet', async () => {
    const { service, store } = setup({
      handlers: {
        trackMultiple: [
          () => multi('SLINDEST', [ev('SLINDEST', '2026-12-20 10:00:00')]),
          () => multi('SCHECKIN', [ev('SCHECKIN', '2026-12-19 11:05:00')]),
          () => ({ json: { status: 'true', successShipments: {}, errorShipments: { '0610065926': { docketNo: 'No Tracking Information found' } } } }) as never,
        ],
      },
    });
    const { shipment } = await service.bookOutbound('ord-1', book, actor);
    await service.pollOnce();
    await service.pollOnce();
    await service.pollOnce();
    expect((await store.getShipment(shipment.id))?.status).toBe('SLINDEST');
  });

  it('skips final dockets, polls in batches of 20, and survives a failed batch', async () => {
    const { service, store, sequel } = setup({ handlers: { trackMultiple: new TypeError('fetch failed') as never } });
    for (let i = 0; i < 45; i += 1) {
      await store.insertShipment({ orderId: 'ord-1', direction: 'OUTBOUND', returnRequestId: null, environment: 'test', docketNumber: String(1000000000 + i), brn: null, pickUpDate: null, pickUpTime: null, estimatedDelivery: null, boxes: [], netWeightG: 5, netValueInr: 100, invoiceNumber: null, requestJson: null, createdBy: 'x', status: i === 0 ? 'SDELVD' : 'SCREATED' });
    }
    const result = await service.pollOnce();
    expect(result.polled).toBe(0);
    const batches = sequel.callsTo('trackMultiple').map((c) => (c.body.dockets as string[]).length);
    // 44 open dockets in chunks of 20 (each chunk retried by the client on network errors)
    expect(Math.max(...batches)).toBe(20);
    expect(sequel.callsTo('trackMultiple').flatMap((c) => c.body.dockets as string[])).not.toContain('1000000000');
  });

  it('does nothing when the courier is not configured', async () => {
    expect(await setup({ sequel: false }).service.pollOnce()).toEqual({ polled: 0, changed: 0 });
  });

  it('refresh updates one docket on demand', async () => {
    const { service, store } = setup({ handlers: { track: ok({ data: tracked('0610065926', 'SLINREC', [['SLINREC', 'At hub', 'MUMBAI', '2026-12-19 18:00:00']]) }) as never } });
    const { shipment } = await service.bookOutbound('ord-1', book, actor);
    const updated = await service.refresh(shipment.id);
    expect(updated.status).toBe('SLINREC');
    expect((await store.getShipment(shipment.id))?.trackingEvents).toHaveLength(1);
  });

  it('stops asking for a POD after repeated failures', async () => {
    const { service, store, sequel } = setup({ handlers: { trackMultiple: multi('SDELVD', [ev('SDELVD', '2026-12-23 15:00:00')]), podDownload: { json: { status: 'false', message: 'No Proper data found', code: 103 } } as never } });
    const { shipment } = await service.bookOutbound('ord-1', book, actor);
    for (let i = 0; i < 20; i += 1) await service.pollOnce();
    expect((await store.getShipment(shipment.id))?.podAttempts).toBe(12);
    expect(sequel.callsTo('podDownload')).toHaveLength(12);
  });
});

describe('returns (7-day policy, Secure Reverse Booking)', () => {
  const deliveredSetup = async (deliveredIso = '2026-12-16T10:00:00.000Z', handlers: Parameters<typeof setup>[0] extends infer O ? (O extends { handlers?: infer H } ? H : never) : never = {}) => {
    const ctx = setup({ order: order({ fulfillmentStatus: 'DELIVERED' }), handlers });
    const s = await ctx.store.insertShipment({ orderId: 'ord-1', direction: 'OUTBOUND', returnRequestId: null, environment: 'test', docketNumber: '0610065926', brn: 'A', pickUpDate: null, pickUpTime: null, estimatedDelivery: null, boxes: [], netWeightG: 4.2, netValueInr: 23303, invoiceNumber: null, requestJson: null, createdBy: 'x', status: 'SDELVD' });
    await ctx.store.updateShipment(s.id, { trackingEvents: [{ code: 'SDELVD', description: 'Delivered', location: 'BELGAUM', at: deliveredIso }] });
    return ctx;
  };

  it('is open for 7 days after delivery and closed after', async () => {
    const open = await deliveredSetup('2026-12-12T10:00:00.000Z');
    expect(await open.service.returnEligibility(order({ fulfillmentStatus: 'DELIVERED' }))).toMatchObject({ eligible: true });
    const late = await deliveredSetup('2026-12-10T10:00:00.000Z');
    expect(await late.service.returnEligibility(order({ fulfillmentStatus: 'DELIVERED' }))).toMatchObject({ eligible: false, reason: expect.stringContaining('7-day') });
    expect((await setup().service.returnEligibility(order())).eligible).toBe(false);
  });

  it('request -> approve -> book return pickup (customer address -> MRJV), then it is tracked like any docket', async () => {
    const { service, store, sequel } = await deliveredSetup(undefined, { 'shipment/create': created('0610000077') as never });
    const o = order({ fulfillmentStatus: 'DELIVERED' });
    const request = await service.requestReturn(o, 'RETURN', 'Size does not fit', 'asha@example.com');
    await expect(service.requestReturn(o, 'RETURN', 'again please', 'asha@example.com')).rejects.toMatchObject({ code: 'RETURN_EXISTS' });
    await expect(service.bookReturnPickup(request.id, book, actor)).rejects.toMatchObject({ code: 'RETURN_NOT_APPROVED' });
    await service.decideReturn(request.id, 'APPROVED', 'ok', actor);
    await expect(service.decideReturn(request.id, 'REJECTED', undefined, actor)).rejects.toMatchObject({ code: 'RETURN_DECIDED' });

    const { shipment } = await service.bookReturnPickup(request.id, book, actor);
    const body = sequel.callsTo('shipment/create')[0]!.body;
    expect(body).toMatchObject({ toAddress: 'MRJV', fromStoreCode: { consignee_name: 'Asha Rao', address_line1: '12 Lake View Road', pinCode: '590001', auth_receiver_phone: '9876543210' } });
    expect(body).not.toHaveProperty('codValue');
    expect(shipment).toMatchObject({ direction: 'RETURN', returnRequestId: request.id, docketNumber: '0610000077' });
    expect((await store.getReturnRequest(request.id))?.status).toBe('PICKUP_BOOKED');
    await expect(service.bookReturnPickup(request.id, book, actor)).rejects.toMatchObject({ code: 'RETURN_NOT_APPROVED' });
    expect((await store.listOpenShipments()).map((s) => s.direction)).toContain('RETURN');
  });

  it('a return docket is polled but never e-mails the customer or moves the customer order', async () => {
    const tm = { json: { status: 'true', successShipments: { '0610000077': tracked('0610000077', 'SDELVD', [['SCHECKIN', 'Picked up', 'BELGAUM', '2026-12-20 11:00:00'], ['SDELVD', 'Delivered', 'MUMBAI', '2026-12-22 15:00:00']]) }, errorShipments: {} } };
    const { service, store, events, hooks } = await deliveredSetup(undefined, { 'shipment/create': created('0610000077') as never, trackMultiple: tm as never, podDownload: { json: { status: 'false', message: 'x' } } as never });
    const o = order({ fulfillmentStatus: 'DELIVERED' });
    const request = await service.requestReturn(o, 'EXCHANGE', 'Prefer another design', 'asha@example.com');
    await service.decideReturn(request.id, 'APPROVED', undefined, actor);
    const { shipment } = await service.bookReturnPickup(request.id, book, actor);
    await service.pollOnce();
    expect((await store.getShipment(shipment.id))?.status).toBe('SDELVD');
    expect(events).toEqual([]);
    expect(hooks.notifyCustomer).not.toHaveBeenCalled();
    expect(hooks.onOutboundStatus).not.toHaveBeenCalled();
  });

  it('rejects an ineligible request', async () => {
    const { service } = setup();
    await expect(service.requestReturn(order(), 'RETURN', 'not delivered yet', 'a@b.c')).rejects.toMatchObject({ code: 'RETURN_NOT_ELIGIBLE' });
  });
});
