import { SequelClient, type SequelCallRecord } from './sequel-client.js';
import { loadSequelConfig, type SequelConfig } from './sequel-config.js';

/** Shared fixtures for the Sequel tests: a mocked Sequel server and canned responses shaped like the real docs. */

export const TEST_TOKEN = 'tok-SECRET-do-not-leak-123456';

export function testConfig(overrides: NodeJS.ProcessEnv = {}): SequelConfig {
  const result = loadSequelConfig({
    SEQUEL_ENV: 'test',
    SEQUEL_TEST_TOKEN: TEST_TOKEN,
    SEQUEL_STORE_CODE: 'MRJV',
    ...overrides,
  });
  if (!result.ok) throw new Error(result.message);
  return result.config;
}

export interface RecordedCall {
  url: string;
  endpoint: string;
  body: Record<string, unknown>;
}

export type Handler = (body: Record<string, unknown>, call: RecordedCall) => { status?: number; json?: unknown; text?: string } | Error;

/** A fetch() stand-in. Sequel endpoints go to `handlers`; any other URL is served by `files`. */
export function fakeSequel(handlers: Record<string, Handler | (Handler | Error)[]>, files: Record<string, { body: Buffer | string; type?: string; status?: number }> = {}) {
  const calls: RecordedCall[] = [];
  const downloads: string[] = [];
  const counters: Record<string, number> = {};
  const impl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const m = /\/api\/(.+)$/.exec(url);
    if (!m || !/sequel247\.com/.test(url)) {
      downloads.push(url);
      const f = files[url.split('?')[0]!];
      if (!f) return new Response('not found', { status: 404 });
      return new Response(typeof f.body === 'string' ? f.body : new Uint8Array(f.body), { status: f.status ?? 200, headers: { 'content-type': f.type ?? 'application/pdf' } });
    }
    const endpoint = m[1]!;
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    const call = { url, endpoint, body };
    calls.push(call);
    const entry = handlers[endpoint];
    if (!entry) return new Response(JSON.stringify({ status: 'false', message: `no handler for ${endpoint}` }), { status: 404 });
    const n = (counters[endpoint] = (counters[endpoint] ?? 0) + 1);
    const handler = Array.isArray(entry) ? entry[Math.min(n, entry.length) - 1]! : entry;
    const out = typeof handler === 'function' ? handler(body, call) : handler;
    if (out instanceof Error) throw out;
    return new Response(out.text ?? JSON.stringify(out.json ?? {}), { status: out.status ?? 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  return { impl, calls, downloads, callsTo: (endpoint: string) => calls.filter((c) => c.endpoint === endpoint) };
}

export function makeClient(fetchImpl: typeof fetch, log?: SequelCallRecord[]): SequelClient {
  return new SequelClient({
    config: testConfig(),
    fetchImpl,
    sleep: async () => undefined,
    onCall: (r) => {
      log?.push(r);
    },
  });
}

export const ok = (json: Record<string, unknown>) => ({ json: { status: 'true', errorInfo: [], ...json } });

export const SERVICEABLE_ORIGIN = ok({
  message: 'Pincode is servieceable',
  data: {
    city: 'MUMBAI', hub: 'MUMBAI', state: 'MAHARASHTRA', region: 'WEST 1', Tier_Classification: 'TIER 1',
    First_Call_Time: '09:00', Last_Call_Time: '17:00', Last_Pickup_Time: '19:00',
    Pickup_Availability: 'Mo, Tu, We, Th, Fr, Sa', Delivery_Availability: 'Mo, Tu, We, Th, Fr, Sa',
  },
});

export const serviceable = (city = 'BELGAUM') =>
  ok({ message: 'Pincode is servieceable', data: { city, hub: 'BANGALORE', state: 'KARNATAKA', Pickup_Availability: 'Mo, Tu, We, Th, Fr, Sa', Delivery_Availability: 'Mo, Tu, We, Th, Fr, Sa' } });

export const NOT_FOUND = { json: { status: 'false', message: 'Pincode not found.', errorInfo: [] } };

export const edd = (value = '24-12-2026 20:00') => ok({ data: { estimated_delivery: value, estimated_day: 'Thursday' } });

export const LABEL_URL = 'https://test-javelin-log-simplefiles.s3.ap-south-1.amazonaws.com/api_docket_print/0610065926.pdf?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=AKIAEXAMPLE%2F20261218&X-Amz-Signature=deadbeef';

export const created = (docket = '0610065926') =>
  ok({
    data: {
      docketNumber: docket, brn: 'A303737', senders_name: 'MRS', geography: 'domestic', client_code: '31576',
      sender_store_code: 'MRJV', receiver_store_code: 'EEPWHC9KH', actual_value: '23303', no_of_packages: '1',
      total_net_weight: '4.2', total_gross_weight: '60', cod: '', estiimated_delivery: '24-12-2026 20:00',
      docket_print: LABEL_URL,
    },
  });

export const tracked = (docket: string, status: string, events: Array<[string, string, string, string]> = []) => ({
  docket_no: docket, requestID: 'abc', client_code: '31576', br_number: 'A303737', estimated_delivery: '24-12-2026 20:00',
  actual_pickedup_date_time: status === 'SCREATED' ? '' : '2026-12-19 11:05', shipment_status: status,
  tracking: events.map(([code, description, location, date_time]) => ({ code, description, location, date_time })),
});
