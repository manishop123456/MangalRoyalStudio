import type { SequelConfig } from './sequel-config.js';
import { parseSequelDateTime, resolveShipmentStatus, type SequelTrackingEvent } from './sequel-domain.js';

/**
 * Server-side client for the Sequel 24/7 API (https://sequel247.com/api/).
 *
 * Every endpoint is a JSON POST with the token INSIDE the body (there is no auth header), so:
 *  - the body is never logged as-is: `redactSecrets` strips the token (by key and by value) and the signed query
 *    string of any S3 link before anything is stored or thrown;
 *  - errors carry Sequel's own message and error list, never the request.
 *
 * Retries happen on network errors only (connection reset, DNS, timeout), never on an HTTP or API error.
 * `shipment/create` is never retried: a timeout there does not prove the docket was not booked, and a blind retry
 * could book twice; the caller is told the outcome is unknown instead.
 */

export type SequelErrorKind = 'NETWORK' | 'TIMEOUT' | 'HTTP' | 'API' | 'BAD_RESPONSE';

export class SequelError extends Error {
  constructor(
    message: string,
    readonly kind: SequelErrorKind,
    readonly details: { endpoint: string; httpStatus?: number; code?: number | string; errorInfo?: unknown; attempts?: number } = {
      endpoint: '',
    }
  ) {
    super(message);
    this.name = 'SequelError';
  }
  /** True when we do not know whether Sequel processed the request. */
  get outcomeUnknown(): boolean {
    return this.kind === 'NETWORK' || this.kind === 'TIMEOUT';
  }
}

export interface SequelCallRecord {
  endpoint: string;
  httpStatus?: number;
  ok: boolean;
  durationMs: number;
  attempts: number;
  environment: string;
  request: unknown;
  response: unknown;
  error?: string;
}

export interface SequelClientOptions {
  config: SequelConfig;
  fetchImpl?: typeof fetch;
  /** Called after every call with already-redacted request/response, for the audit log. */
  onCall?: (record: SequelCallRecord) => void | Promise<void>;
  sleep?: (ms: number) => Promise<void>;
}

const REDACTED = '[REDACTED]';
const SIGNED_QUERY = /[?&]X-Amz-[A-Za-z0-9-]+=/;

/** Deep copy with the token removed (by key and by value) and signed S3 query strings cut off. */
export function redactSecrets<T>(value: T, token?: string): T {
  const walk = (v: unknown, key?: string): unknown => {
    if (v === null || v === undefined) return v;
    if (key && /^(token|authorization|password|secret)$/i.test(key)) return REDACTED;
    if (typeof v === 'string') {
      let out = v;
      if (token && out.includes(token)) out = out.split(token).join(REDACTED);
      if (/^https?:\/\//i.test(out) && SIGNED_QUERY.test(out)) out = `${out.split('?')[0]}?${REDACTED}`;
      return out;
    }
    if (Array.isArray(v)) return v.map((item) => walk(item));
    if (typeof v === 'object') {
      return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, item]) => [k, walk(item, k)]));
    }
    return v;
  };
  return walk(value) as T;
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const asString = (v: unknown): string => (v === null || v === undefined ? '' : String(v));
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
/** Sequel returns status as the string "true"/"false" (and sometimes a boolean). */
const isTrue = (v: unknown): boolean => v === true || (typeof v === 'string' && v.toLowerCase() === 'true');

export interface ServiceabilityResult {
  serviceable: boolean;
  message: string;
  city?: string;
  hub?: string;
  state?: string;
  firstCallTime?: string;
  lastCallTime?: string;
  lastPickupTime?: string;
  pickupAvailability?: string;
  deliveryAvailability?: string;
}

export interface EddResult {
  /** ISO timestamp (IST converted), or null when Sequel's value could not be read. */
  estimatedDelivery: string | null;
  raw: string;
  day?: string;
}

export interface SequelBox {
  box_number: string;
  lock_number: string;
  length: string;
  breadth: string;
  height: string;
  gross_weight: string;
}

export interface SequelInvoiceRef {
  invoiceNumber: string;
  invoiceURL?: string;
}

export interface SequelCreateInput {
  /** OUTBOUND: toAddress is the customer; RETURN: fromStoreCode is the customer. */
  direction: 'OUTBOUND' | 'RETURN';
  pickUpDate?: 'Today' | 'Tomorrow';
  pickUpTime?: string;
  customer: {
    consignee_name: string;
    address_line1: string;
    address_line2?: string;
    pinCode: string;
    auth_receiver_name: string;
    auth_receiver_phone: string;
  };
  netWeightG: number;
  grossWeightG?: number;
  netValueInr: number;
  boxes: SequelBox[];
  invoice: Array<string | SequelInvoiceRef>;
  orderNumber: string;
  remark?: string;
}

export interface CreateResult {
  docketNumber: string;
  brn: string;
  estimatedDelivery: string | null;
  estimatedDeliveryRaw: string;
  docketPrintUrl: string | null;
  data: Record<string, unknown>;
}

export interface TrackedShipment {
  docket: string;
  /** Sequel's own code for the whole shipment (SCREATED ... SDELVD, SCANCELLED), or '' if unknown. */
  status: string;
  events: SequelTrackingEvent[];
  pickedUpAt: string | null;
  estimatedDelivery: string | null;
}

export interface TrackMultipleResult {
  shipments: Map<string, TrackedShipment>;
  errors: Map<string, string>;
}

export class SequelClient {
  private readonly config: SequelConfig;
  private readonly fetchImpl: typeof fetch;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly onCall?: SequelClientOptions['onCall'];

  constructor(options: SequelClientOptions) {
    this.config = options.config;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.sleep = options.sleep ?? defaultSleep;
    this.onCall = options.onCall;
  }

  get environment() {
    return this.config.environment;
  }
  get storeCode() {
    return this.config.storeCode;
  }
  get originPincode() {
    return this.config.originPincode;
  }

  /** POST one endpoint. Returns Sequel's parsed JSON body; throws SequelError on any failure. */
  private async post(endpoint: string, body: Record<string, unknown>, opts: { retries?: number } = {}): Promise<Record<string, unknown>> {
    const maxRetries = opts.retries ?? this.config.maxRetries;
    const url = `${this.config.baseUrl}/api/${endpoint}`;
    const requestForAudit = redactSecrets({ ...body, token: REDACTED }, this.config.token);
    const started = Date.now();
    let attempts = 0;
    let httpStatus: number | undefined;
    let parsed: unknown;
    let failure: SequelError | null = null;

    while (true) {
      attempts += 1;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.config.timeoutMs);
      try {
        const res = await this.fetchImpl(url, {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: 'application/json' },
          body: JSON.stringify({ ...body, token: this.config.token }),
          signal: controller.signal,
        });
        httpStatus = res.status;
        const text = await res.text();
        try {
          parsed = text ? JSON.parse(text) : undefined;
        } catch {
          parsed = undefined;
        }
        failure = null;
        if (parsed === undefined || !isRecord(parsed)) {
          failure = new SequelError(`Sequel returned a non-JSON response (HTTP ${res.status}).`, res.ok ? 'BAD_RESPONSE' : 'HTTP', {
            endpoint,
            httpStatus: res.status,
          });
          parsed = text ? { raw: text.slice(0, 500) } : undefined;
        }
        break;
      } catch (err) {
        const aborted = controller.signal.aborted || (err instanceof Error && err.name === 'AbortError');
        failure = new SequelError(
          aborted ? 'Sequel did not respond in time.' : 'Could not reach Sequel (network error).',
          aborted ? 'TIMEOUT' : 'NETWORK',
          { endpoint }
        );
        if (attempts <= maxRetries) {
          await this.sleep(400 * 2 ** (attempts - 1));
          continue;
        }
        break;
      } finally {
        clearTimeout(timer);
      }
    }

    const redactedResponse = redactSecrets(parsed, this.config.token);
    const finish = async (error?: SequelError) => {
      try {
        await this.onCall?.({
          endpoint,
          httpStatus,
          ok: !error,
          durationMs: Date.now() - started,
          attempts,
          environment: this.config.environment,
          request: requestForAudit,
          response: redactedResponse,
          error: error?.message,
        });
      } catch {
        /* audit failure must never break the call */
      }
    };

    if (failure) {
      const error = new SequelError(failure.message, failure.kind, { ...failure.details, attempts });
      await finish(error);
      throw error;
    }
    const data = parsed as Record<string, unknown>;
    if (httpStatus && httpStatus >= 400) {
      const error = new SequelError(asString(data.message) || `Sequel returned HTTP ${httpStatus}.`, 'HTTP', {
        endpoint,
        httpStatus,
        code: data.code as number | undefined,
        errorInfo: redactSecrets(data.errorInfo, this.config.token),
        attempts,
      });
      await finish(error);
      throw error;
    }
    if (!isTrue(data.status)) {
      const error = new SequelError(asString(data.message) || 'Sequel rejected the request.', 'API', {
        endpoint,
        httpStatus,
        code: data.code as number | string | undefined,
        errorInfo: redactSecrets(data.errorInfo, this.config.token),
        attempts,
      });
      // "Pincode not found" is a normal answer, not a failure; the caller decides. Keep the body on the error.
      (error as SequelError & { body?: unknown }).body = redactedResponse;
      await finish(error);
      throw error;
    }
    await finish();
    return data;
  }

  async checkServiceability(pinCode: string): Promise<ServiceabilityResult> {
    try {
      const res = await this.post('checkServiceability', { pin_code: pinCode });
      const d = isRecord(res.data) ? res.data : {};
      return {
        serviceable: true,
        message: asString(res.message) || 'Pincode is serviceable',
        city: asString(d.city) || undefined,
        hub: asString(d.hub) || undefined,
        state: asString(d.state) || undefined,
        firstCallTime: asString(d.First_Call_Time) || undefined,
        lastCallTime: asString(d.Last_Call_Time) || undefined,
        lastPickupTime: asString(d.Last_Pickup_Time) || undefined,
        pickupAvailability: asString(d.Pickup_Availability) || undefined,
        deliveryAvailability: asString(d.Delivery_Availability) || undefined,
      };
    } catch (err) {
      // Sequel answers an unknown/unserved PIN with status "false" and "Pincode not found.": that is a clean "no".
      if (err instanceof SequelError && err.kind === 'API' && /not\s*(found|serviceable)/i.test(err.message)) {
        return { serviceable: false, message: err.message };
      }
      throw err;
    }
  }

  async calculateEdd(input: { originPincode: string; destinationPincode: string; pickupDate: string }): Promise<EddResult> {
    const res = await this.post('shipment/calculateEDD', {
      origin_pincode: input.originPincode,
      destination_pincode: input.destinationPincode,
      pickup_date: input.pickupDate,
    });
    const d = isRecord(res.data) ? res.data : {};
    const raw = asString(d.estimated_delivery);
    return { estimatedDelivery: parseSequelDateTime(raw), raw, day: asString(d.estimated_day) || undefined };
  }

  /** Secure > Ecommerce (OUTBOUND) or Secure > Reverse Booking (RETURN). Never retried. */
  async createShipment(input: SequelCreateInput): Promise<CreateResult> {
    const store = this.config.storeCode;
    const body: Record<string, unknown> = {
      location: 'domestic',
      shipmentType: 'D&J',
      serviceType: 'valuable',
      ...(input.pickUpDate ? { pickUpDate: input.pickUpDate } : {}),
      ...(input.pickUpTime ? { pickUpTime: input.pickUpTime } : {}),
      // Outbound: pick up at our registered store, deliver to the customer. Return: the reverse.
      fromStoreCode: input.direction === 'OUTBOUND' ? store : input.customer,
      toAddress: input.direction === 'OUTBOUND' ? input.customer : store,
      net_weight: String(input.netWeightG),
      ...(input.grossWeightG !== undefined ? { gross_weight: String(input.grossWeightG) } : {}),
      net_value: String(input.netValueInr),
      no_of_packages: String(input.boxes.length),
      boxes: input.boxes,
      invoice: input.invoice,
      OrderNumber: input.orderNumber,
      ...(input.remark ? { remark: input.remark } : {}),
      // codValue is deliberately never sent: every order is prepaid.
    };
    const res = await this.post('shipment/create', body, { retries: 0 });
    const d = isRecord(res.data) ? res.data : {};
    const docketNumber = asString(d.docketNumber ?? d.docket_number ?? d.docket_no);
    if (!docketNumber) {
      throw new SequelError('Sequel accepted the booking but returned no docket number.', 'BAD_RESPONSE', {
        endpoint: 'shipment/create',
      });
    }
    // The docs spell the EDD three ways (estimated_delivery / estimatedDelivery / estiimated_delivery).
    const edRaw = asString(d.estimated_delivery ?? d.estimatedDelivery ?? d.estiimated_delivery);
    return {
      docketNumber,
      brn: asString(d.brn),
      estimatedDelivery: parseSequelDateTime(edRaw),
      estimatedDeliveryRaw: edRaw,
      docketPrintUrl: asString(d.docket_print) || null,
      data: redactSecrets(d, this.config.token),
    };
  }

  async cancelShipment(docket: string, reason: string): Promise<{ message: string }> {
    const res = await this.post('cancel', { docket, cancelReason: reason });
    return { message: asString(res.message) };
  }

  async trackMultiple(dockets: string[]): Promise<TrackMultipleResult> {
    const res = await this.post('trackMultiple', { dockets });
    const shipments = new Map<string, TrackedShipment>();
    const errors = new Map<string, string>();
    const ok = isRecord(res.successShipments) ? res.successShipments : {};
    for (const [docket, value] of Object.entries(ok)) {
      if (isRecord(value)) shipments.set(docket, normaliseTracked(docket, value));
    }
    const bad = isRecord(res.errorShipments) ? res.errorShipments : {};
    for (const [docket, value] of Object.entries(bad)) {
      errors.set(docket, isRecord(value) ? Object.values(value).map(asString).join('; ') : asString(value));
    }
    return { shipments, errors };
  }

  async track(docket: string): Promise<TrackedShipment> {
    const res = await this.post('track', { docket });
    return normaliseTracked(docket, isRecord(res.data) ? res.data : {});
  }

  /** Proof of delivery: returns a link to a ZIP (the link expires, so the caller downloads it at once). */
  async podDownload(input: { dockets: string[]; fromDate: string; toDate: string }): Promise<{ link: string }> {
    const res = await this.post('podDownload', {
      requestType: 'docket',
      dockets: input.dockets,
      fromDate: input.fromDate,
      toDate: input.toDate,
    });
    const link = asString(res.link);
    if (!link) throw new SequelError('Sequel returned no POD link.', 'BAD_RESPONSE', { endpoint: 'podDownload' });
    return { link };
  }
}

function normaliseTracked(docket: string, d: Record<string, unknown>): TrackedShipment {
  const events: SequelTrackingEvent[] = (Array.isArray(d.tracking) ? d.tracking : [])
    .filter(isRecord)
    .map((e) => ({
      code: asString(e.code) || undefined,
      description: asString(e.description),
      location: asString(e.location) || null,
      at: parseSequelDateTime(asString(e.date_time)),
    }));
  const reported = asString(d.shipment_status);
  return {
    docket: asString(d.docket_no) || docket,
    status: resolveShipmentStatus(reported, events),
    events,
    pickedUpAt: parseSequelDateTime(asString(d.actual_pickedup_date_time)),
    estimatedDelivery: parseSequelDateTime(asString(d.estimated_delivery)),
  };
}
