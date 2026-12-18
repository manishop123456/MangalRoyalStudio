import { describe, expect, it } from 'vitest';
import { loadSequelConfig } from './sequel-config.js';
import { redactSecrets, SequelError, type SequelCallRecord } from './sequel-client.js';
import { created, edd, fakeSequel, LABEL_URL, makeClient, NOT_FOUND, ok, serviceable, TEST_TOKEN, tracked } from './sequel-test-kit.js';

const customer = {
  consignee_name: 'Asha Rao',
  address_line1: '12 Lake View Road',
  address_line2: 'Belgaum, KARNATAKA',
  pinCode: '590001',
  auth_receiver_name: 'Asha Rao',
  auth_receiver_phone: '9876543210',
};
const box = { box_number: 'BX1', lock_number: 'LK1', length: '10', breadth: '8', height: '5', gross_weight: '60' };
const bookingInput = (direction: 'OUTBOUND' | 'RETURN' = 'OUTBOUND') => ({
  direction,
  pickUpDate: 'Tomorrow' as const,
  pickUpTime: '10:00-11:00',
  customer,
  netWeightG: 4.2,
  grossWeightG: 60,
  netValueInr: 23303,
  boxes: [box],
  invoice: [{ invoiceNumber: 'INV-MRS-1', invoiceURL: 'https://mangalroyalstudio.com/api/v1/public/sequel/invoice/x.pdf?exp=1&sig=abc' }],
  orderNumber: 'MRS-TEST-1',
});

describe('config', () => {
  it('is dark without a token and refuses a test token on a production URL (and the reverse)', () => {
    expect(loadSequelConfig({ SEQUEL_ENV: 'test' })).toMatchObject({ ok: false, reason: 'NOT_CONFIGURED' });
    expect(loadSequelConfig({ SEQUEL_ENV: 'test', SEQUEL_TEST_TOKEN: 't', SEQUEL_BASE_URL: 'https://api.sequel247.com/' })).toMatchObject({ ok: false, reason: 'INVALID' });
    expect(loadSequelConfig({ SEQUEL_ENV: 'production', SEQUEL_PRODUCTION_TOKEN: 't', SEQUEL_BASE_URL: 'https://test.sequel247.com/' })).toMatchObject({ ok: false, reason: 'INVALID' });
    expect(loadSequelConfig({ SEQUEL_ENV: 'production', SEQUEL_TEST_TOKEN: 't' })).toMatchObject({ ok: false, reason: 'NOT_CONFIGURED' });
    // A live deployment never runs against the test server, even with a valid test token.
    const live = { NODE_ENV: 'production', SEQUEL_TEST_TOKEN: 't', SEQUEL_BASE_URL: 'https://test.sequel247.com/' };
    expect(loadSequelConfig(live)).toMatchObject({ ok: false, reason: 'NOT_CONFIGURED' });
    expect(loadSequelConfig({ ...live, SEQUEL_ENV: 'test' })).toMatchObject({ ok: false, reason: 'NOT_CONFIGURED' });
    expect(loadSequelConfig({ NODE_ENV: 'production', SEQUEL_ENV: 'production', SEQUEL_TEST_TOKEN: 't' })).toMatchObject({ ok: false, reason: 'NOT_CONFIGURED' });
    expect(loadSequelConfig({ NODE_ENV: 'production', SEQUEL_ENV: 'production', SEQUEL_PRODUCTION_TOKEN: 'p', SEQUEL_BASE_URL: 'https://prod.example.com/' })).toMatchObject({ ok: true });
    const good = loadSequelConfig({ SEQUEL_TEST_TOKEN: 't', SEQUEL_BASE_URL: 'https://test.sequel247.com/' });
    expect(good).toMatchObject({ ok: true, config: { environment: 'test', baseUrl: 'https://test.sequel247.com', storeCode: 'MRJV', originPincode: '400057' } });
  });
});

describe('redaction', () => {
  it('removes the token by key and by value, and cuts signed S3 query strings', () => {
    const out = redactSecrets({ token: TEST_TOKEN, nested: { note: `uses ${TEST_TOKEN} here`, link: LABEL_URL }, list: [{ Token: 'x' }] }, TEST_TOKEN);
    const text = JSON.stringify(out);
    expect(text).not.toContain(TEST_TOKEN);
    expect(text).not.toContain('Signature');
    expect(text).not.toContain('AKIA');
    expect(text).toContain('[REDACTED]');
    expect(text).toContain('0610065926.pdf');
  });
});

describe('SequelClient', () => {
  it('puts the token in the JSON body, posts to /api/<endpoint>, and never logs it', async () => {
    const log: SequelCallRecord[] = [];
    const sequel = fakeSequel({ checkServiceability: serviceable() as never });
    const client = makeClient(sequel.impl, log);
    const result = await client.checkServiceability('590001');
    expect(result).toMatchObject({ serviceable: true, city: 'BELGAUM', pickupAvailability: 'Mo, Tu, We, Th, Fr, Sa' });
    expect(sequel.calls[0]).toMatchObject({ url: 'https://test.sequel247.com/api/checkServiceability', body: { token: TEST_TOKEN, pin_code: '590001' } });
    expect(JSON.stringify(log)).not.toContain(TEST_TOKEN);
    expect(log[0]?.request).toMatchObject({ pin_code: '590001', token: '[REDACTED]' });
  });

  it('treats "Pincode not found." as a clean not-serviceable answer, not an error', async () => {
    const client = makeClient(fakeSequel({ checkServiceability: NOT_FOUND as never }).impl);
    await expect(client.checkServiceability('999999')).resolves.toMatchObject({ serviceable: false, message: 'Pincode not found.' });
  });

  it('raises API errors with Sequel code and field errors, without retrying', async () => {
    const sequel = fakeSequel({
      checkServiceability: { json: { status: 'false', message: 'No Proper data found', code: 103, errorInfo: { pin_code: 'bad' } } } as never,
    });
    const err = await makeClient(sequel.impl).checkServiceability('12').catch((e) => e);
    expect(err).toBeInstanceOf(SequelError);
    expect(err).toMatchObject({ kind: 'API', details: { code: 103, errorInfo: { pin_code: 'bad' } } });
    expect(sequel.calls).toHaveLength(1);
  });

  it('retries network errors only, then succeeds', async () => {
    const sequel = fakeSequel({ checkServiceability: [new TypeError('fetch failed'), new TypeError('fetch failed'), serviceable() as never] });
    await expect(makeClient(sequel.impl).checkServiceability('590001')).resolves.toMatchObject({ serviceable: true });
    expect(sequel.calls).toHaveLength(3);
  });

  it('does not retry an HTTP 500', async () => {
    const sequel = fakeSequel({ checkServiceability: { status: 500, json: { status: 'false', message: 'boom' } } as never });
    await expect(makeClient(sequel.impl).checkServiceability('590001')).rejects.toMatchObject({ kind: 'HTTP' });
    expect(sequel.calls).toHaveLength(1);
  });

  it('gives up after the retry budget on persistent network failure and flags the outcome as unknown', async () => {
    const sequel = fakeSequel({ track: new TypeError('fetch failed') as never });
    const err = await makeClient(sequel.impl).track('0610065926').catch((e) => e);
    expect(err).toMatchObject({ kind: 'NETWORK', outcomeUnknown: true });
    expect(sequel.calls).toHaveLength(3);
  });

  it('never retries shipment/create: a lost response must not book twice', async () => {
    const sequel = fakeSequel({ 'shipment/create': new TypeError('fetch failed') as never });
    await expect(makeClient(sequel.impl).createShipment(bookingInput())).rejects.toMatchObject({ kind: 'NETWORK', outcomeUnknown: true });
    expect(sequel.callsTo('shipment/create')).toHaveLength(1);
  });

  it('calculateEDD sends YYYY-MM-DD and parses the IST date', async () => {
    const sequel = fakeSequel({ 'shipment/calculateEDD': edd('24-12-2026 20:00') as never });
    const res = await makeClient(sequel.impl).calculateEdd({ originPincode: '400057', destinationPincode: '590001', pickupDate: '2026-12-19' });
    expect(sequel.calls[0]!.body).toMatchObject({ origin_pincode: '400057', destination_pincode: '590001', pickup_date: '2026-12-19' });
    expect(res.estimatedDelivery).toBe('2026-12-24T14:30:00.000Z');
  });

  it('builds the outbound booking: store MRJV -> customer, valuable D&J, no codValue, invoice URL object', async () => {
    const sequel = fakeSequel({ 'shipment/create': created() as never });
    const result = await makeClient(sequel.impl).createShipment(bookingInput());
    const body = sequel.calls[0]!.body;
    expect(body).toMatchObject({
      location: 'domestic', shipmentType: 'D&J', serviceType: 'valuable', pickUpDate: 'Tomorrow', pickUpTime: '10:00-11:00',
      fromStoreCode: 'MRJV', toAddress: customer, net_weight: '4.2', gross_weight: '60', net_value: '23303', no_of_packages: '1', OrderNumber: 'MRS-TEST-1',
    });
    expect(body).not.toHaveProperty('codValue');
    expect(body.boxes).toEqual([box]);
    expect((body.invoice as Array<{ invoiceNumber: string }>)[0]).toMatchObject({ invoiceNumber: 'INV-MRS-1' });
    expect(result).toMatchObject({ docketNumber: '0610065926', brn: 'A303737', estimatedDelivery: '2026-12-24T14:30:00.000Z' });
    expect(result.docketPrintUrl).toBe(LABEL_URL);
    expect(JSON.stringify(result.data)).not.toContain('Signature');
  });

  it('builds the Secure Reverse Booking: customer -> store MRJV', async () => {
    const sequel = fakeSequel({ 'shipment/create': created('0610000001') as never });
    await makeClient(sequel.impl).createShipment(bookingInput('RETURN'));
    expect(sequel.calls[0]!.body).toMatchObject({ fromStoreCode: customer, toAddress: 'MRJV' });
    expect(sequel.calls[0]!.body).not.toHaveProperty('codValue');
  });

  it('reads the docket whichever way the docs spell it', async () => {
    for (const key of ['docketNumber', 'docket_number']) {
      const sequel = fakeSequel({ 'shipment/create': ok({ data: { [key]: '0699999999', brn: 'B1', estimated_delivery: '2026-12-24 20:00' } }) as never });
      await expect(makeClient(sequel.impl).createShipment(bookingInput())).resolves.toMatchObject({ docketNumber: '0699999999' });
    }
    const none = fakeSequel({ 'shipment/create': ok({ data: { brn: 'B1' } }) as never });
    await expect(makeClient(none.impl).createShipment(bookingInput())).rejects.toMatchObject({ kind: 'BAD_RESPONSE' });
  });

  it('surfaces field-level validation errors from create', async () => {
    const sequel = fakeSequel({
      'shipment/create': { json: { status: 'false', message: 'Sent Data is not valid', code: 103, errorInfo: { net_weight: 'Net Weight should be between 1 and 9999' } } } as never,
    });
    await expect(makeClient(sequel.impl).createShipment(bookingInput())).rejects.toMatchObject({
      kind: 'API',
      message: 'Sent Data is not valid',
      details: { code: 103, errorInfo: { net_weight: 'Net Weight should be between 1 and 9999' } },
    });
  });

  it('cancel sends docket + reason; "already picked up" comes back as an API error', async () => {
    const good = fakeSequel({ cancel: ok({ message: 'Shipment is cancelled successfully' }) as never });
    await expect(makeClient(good.impl).cancelShipment('0610065926', 'Pickup not ready')).resolves.toMatchObject({ message: 'Shipment is cancelled successfully' });
    expect(good.calls[0]!.body).toMatchObject({ docket: '0610065926', cancelReason: 'Pickup not ready' });
    const bad = fakeSequel({ cancel: { json: { status: 'false', message: 'Docket number is already pickedup', code: 103, errorInfo: {} } } as never });
    await expect(makeClient(bad.impl).cancelShipment('0610065926', 'x')).rejects.toMatchObject({ kind: 'API', message: 'Docket number is already pickedup' });
  });

  it('trackMultiple maps successShipments and errorShipments, and derives a status when shipment_status is empty', async () => {
    const sequel = fakeSequel({
      trackMultiple: ok({
        successShipments: {
          '0610065926': tracked('0610065926', 'SLINORIN', [
            ['SCREATED', 'Shipment is created', 'MUMBAI', '2026-12-18 16:38:00'],
            ['SCHECKIN', 'Shipment Checked in at MUMBAI Hub', 'MUMBAI', '2026-12-19 11:52:00'],
          ]),
          '0524758920': { ...tracked('0524758920', '', [['SCREATED', 'Shipment is created', 'X', '2018-01-25 16:38:00'], ['SPU', 'Shipment Picked up', 'X', '2018-01-25 18:00:00'], ['SDELVD', 'Shipment delivered', 'hyd', '2018-01-27 13:50:00']]) },
        },
        errorShipments: { '321321': { docket: 'Docket Number has to be 10 character long' }, '0524758862': { docketNo: 'No Tracking Information found' } },
      }) as never,
    });
    const res = await makeClient(sequel.impl).trackMultiple(['0610065926', '0524758920', '321321', '0524758862']);
    expect(res.shipments.get('0610065926')).toMatchObject({ status: 'SLINORIN', pickedUpAt: '2026-12-19T05:35:00.000Z' });
    expect(res.shipments.get('0524758920')?.status).toBe('SDELVD');
    expect(res.errors.get('321321')).toContain('10 character');
    expect(res.errors.get('0524758862')).toContain('No Tracking');
  });

  it('podDownload returns the link; a docket-error body is an API error', async () => {
    const good = fakeSequel({ podDownload: ok({ link: 'https://bucket.s3.ap-south-1.amazonaws.com/exportPOD/x.zip?X-Amz-Signature=1', message: 'ok' }) as never });
    const res = await makeClient(good.impl).podDownload({ dockets: ['0610065926'], fromDate: '2026-12-18', toDate: '2026-12-21' });
    expect(res.link).toContain('x.zip');
    expect(good.calls[0]!.body).toMatchObject({ requestType: 'docket', dockets: ['0610065926'], fromDate: '2026-12-18', toDate: '2026-12-21' });
    const bad = fakeSequel({ podDownload: { json: { status: 'false', message: 'No Proper data found', code: 103, errorInfo: { '321321': { docket: 'Docket Number has to be 10 character long' } } } } as never });
    await expect(makeClient(bad.impl).podDownload({ dockets: ['321321'], fromDate: 'a', toDate: 'b' })).rejects.toMatchObject({ kind: 'API', details: { code: 103 } });
  });

  it('rejects a non-JSON body as BAD_RESPONSE', async () => {
    const sequel = fakeSequel({ track: { text: '<html>gateway</html>' } as never });
    await expect(makeClient(sequel.impl).track('0610065926')).rejects.toMatchObject({ kind: 'BAD_RESPONSE' });
  });
});
