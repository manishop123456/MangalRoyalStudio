import { SequelClient, SequelError, type SequelBox, type SequelInvoiceRef, type TrackedShipment } from './sequel-client.js';
import {
  addDaysIso,
  advanceStatus,
  checkNetWeight,
  consigneeLines,
  formatDeliveryDate,
  isFinalStatus,
  isValidPincode,
  istParts,
  nextPickupDay,
  normalisePhone,
  NOTIFY_STATUSES,
  PICKUP_SLOTS,
  STATUS_RANK,
  validateAddressLines,
  validateBoxes,
  type BoxInput,
  type PickupDay,
} from './sequel-domain.js';
import type { ReturnRequestRecord, ShipmentRecord, ShippingStore } from './shipping-store.js';

/**
 * Business rules around Sequel: pincode check + delivery date, booking, cancelling, tracking, returns.
 * Pure orchestration: the HTTP client, the store and the order/e-mail side effects are all injected, so each rule is
 * tested against mocked Sequel responses.
 */

export interface OrderLite {
  id: string;
  orderNumber: string;
  customerId?: string;
  customerName: string;
  customerEmail: string;
  customerPhone: string;
  shippingPincode: string;
  totalPriceInr: string;
  financialStatus: string;
  fulfillmentStatus: string;
  placedAt?: string;
  lineItems: Array<{ sku: string; quantity: number }>;
}

export type Milestone = 'SCHECKIN' | 'SDELASN' | 'SDELVD';

export interface ShippingHooks {
  getOrder(orderIdOrNumber: string): Promise<OrderLite | null>;
  /** Docket booked: record the tracking number on the order and an order event. */
  onBooked(order: OrderLite, shipment: ShipmentRecord, actor: Actor): Promise<void>;
  /** Outbound docket moved: advance the order (Shipped / Delivered) and record the event. */
  onOutboundStatus(order: OrderLite, shipment: ShipmentRecord, from: string, to: string): Promise<void>;
  /** E-mail the customer about a milestone. 'failed' is retried on the next poll. */
  notifyCustomer(order: OrderLite, shipment: ShipmentRecord, milestone: Milestone): Promise<'sent' | 'not_configured' | 'failed'>;
  audit(entry: { actorEmail: string; actorRole: string; action: string; entityId: string; summary: string }): Promise<void>;
  /** Signed, short-lived link Sequel can fetch the invoice PDF from; null when no public origin is configured. */
  invoiceUrlFor(order: OrderLite): string | null;
  invoiceNumberFor(order: OrderLite): string;
}

export interface Actor {
  email: string;
  role: string;
}

export class ShippingError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown
  ) {
    super(message);
    this.name = 'ShippingError';
  }
}

export type PincodeState = 'SERVICEABLE' | 'NOT_SERVICEABLE' | 'UNAVAILABLE' | 'DISABLED' | 'INVALID';

export interface PincodeCheck {
  state: PincodeState;
  pincode: string;
  city?: string;
  /** ISO timestamp of the estimated delivery. */
  estimatedDelivery?: string;
  /** "Mon, 22 Dec" */
  deliveryDateLabel?: string;
  message: string;
}

export const NOT_SERVICEABLE_MESSAGE = 'Not serviceable — contact us on WhatsApp';
const CACHE_TTL_MS = 24 * 3600_000;
const LABEL_MAX_BYTES = 5 * 1024 * 1024;
const POD_MAX_BYTES = 25 * 1024 * 1024;
const POD_MAX_ATTEMPTS = 12;
const TRACK_CHUNK = 20;

interface CacheEntry<T> {
  value: T;
  expires: number;
}

export interface ShippingServiceOptions {
  client: SequelClient | null;
  store: ShippingStore;
  hooks: ShippingHooks;
  now?: () => Date;
  fetchImpl?: typeof fetch;
  cacheTtlMs?: number;
}

export interface BookInput {
  boxes: BoxInput[];
  pickUpDate: 'Today' | 'Tomorrow';
  pickUpTime: string;
  remark?: string;
}

const toSequelBoxes = (boxes: BoxInput[]): SequelBox[] =>
  boxes.map((b) => ({
    box_number: b.boxNumber,
    lock_number: b.lockNumber,
    length: String(b.lengthCm),
    breadth: String(b.breadthCm),
    height: String(b.heightCm),
    gross_weight: String(b.grossWeightG),
  }));

export class ShippingService {
  private readonly client: SequelClient | null;
  private readonly store: ShippingStore;
  private readonly hooks: ShippingHooks;
  private readonly now: () => Date;
  private readonly fetchImpl: typeof fetch;
  private readonly ttl: number;
  private readonly pincodeCache = new Map<string, CacheEntry<PincodeCheck>>();
  private readonly pincodeInFlight = new Map<string, Promise<PincodeCheck>>();
  private originCache: CacheEntry<{ pickupAvailability?: string; lastCallTime?: string }> | null = null;
  private readonly bookingLocks = new Set<string>();
  /** Short-lived signed docket-print links, kept in memory only, so a failed label download can be retried. */
  private readonly pendingLabelLinks = new Map<string, { url: string; expires: number }>();
  private polling = false;

  constructor(options: ShippingServiceOptions) {
    this.client = options.client;
    this.store = options.store;
    this.hooks = options.hooks;
    this.now = options.now ?? (() => new Date());
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.ttl = options.cacheTtlMs ?? CACHE_TTL_MS;
  }

  get enabled(): boolean {
    return this.client !== null;
  }
  get environment(): string | null {
    return this.client?.environment ?? null;
  }

  private requireClient(): SequelClient {
    if (!this.client) throw new ShippingError(503, 'SHIPPING_NOT_CONFIGURED', 'Courier integration is not configured.');
    return this.client;
  }

  // -------------------------------------------------------------------------------------------------------------
  // Pincode check + delivery date (storefront, checkout)
  // -------------------------------------------------------------------------------------------------------------

  private async originInfo() {
    const hit = this.originCache;
    if (hit && hit.expires > this.now().getTime()) return hit.value;
    const client = this.requireClient();
    const origin = await client.checkServiceability(client.originPincode);
    const value = { pickupAvailability: origin.pickupAvailability, lastCallTime: origin.lastCallTime };
    this.originCache = { value, expires: this.now().getTime() + this.ttl };
    return value;
  }

  /** Next day a pickup can happen at the store (IST), from the origin PIN's own pickup days and call time. */
  async nextPickup(): Promise<PickupDay> {
    let origin: { pickupAvailability?: string; lastCallTime?: string } = {};
    try {
      origin = await this.originInfo();
    } catch {
      /* fall back to Monday-Saturday, before any cut-off */
    }
    return nextPickupDay(this.now(), origin);
  }

  async checkPincode(rawPincode: string): Promise<PincodeCheck> {
    const pincode = rawPincode.trim();
    if (!isValidPincode(pincode)) {
      return { state: 'INVALID', pincode, message: 'Please enter a valid 6-digit Indian PIN code.' };
    }
    if (!this.client) {
      return { state: 'DISABLED', pincode, message: 'Secure, tracked delivery across India.' };
    }
    const pickup = await this.nextPickup();
    const key = `${pincode}|${pickup.date}`;
    const cached = this.pincodeCache.get(key);
    if (cached && cached.expires > this.now().getTime()) return cached.value;
    const running = this.pincodeInFlight.get(key);
    if (running) return running;
    const promise = this.lookupPincode(pincode, pickup)
      .then((result) => {
        // Only definite answers are cached for 24h; an outage must not stick.
        if (result.state === 'SERVICEABLE' || result.state === 'NOT_SERVICEABLE') {
          this.pincodeCache.set(key, { value: result, expires: this.now().getTime() + this.ttl });
        }
        return result;
      })
      .finally(() => this.pincodeInFlight.delete(key));
    this.pincodeInFlight.set(key, promise);
    return promise;
  }

  private async lookupPincode(pincode: string, pickup: PickupDay): Promise<PincodeCheck> {
    const client = this.requireClient();
    try {
      const service = await client.checkServiceability(pincode);
      if (!service.serviceable) return { state: 'NOT_SERVICEABLE', pincode, message: NOT_SERVICEABLE_MESSAGE };
      let estimatedDelivery: string | undefined;
      try {
        const edd = await client.calculateEdd({ originPincode: client.originPincode, destinationPincode: pincode, pickupDate: pickup.date });
        if (edd.estimatedDelivery) estimatedDelivery = edd.estimatedDelivery;
      } catch {
        /* serviceable without a date is still serviceable */
      }
      if (estimatedDelivery) {
        const label = formatDeliveryDate(estimatedDelivery);
        return { state: 'SERVICEABLE', pincode, city: service.city, estimatedDelivery, deliveryDateLabel: label, message: `Delivered by ${label}` };
      }
      return { state: 'SERVICEABLE', pincode, city: service.city, message: 'Secure insured delivery available to this PIN code.' };
    } catch {
      return {
        state: 'UNAVAILABLE',
        pincode,
        message: 'We could not check delivery just now. Please try again, or contact us on WhatsApp.',
      };
    }
  }

  // -------------------------------------------------------------------------------------------------------------
  // Booking (admin)
  // -------------------------------------------------------------------------------------------------------------

  private async netWeightFor(order: OrderLite): Promise<number> {
    const skus = [...new Set(order.lineItems.map((l) => l.sku))];
    const weights = await this.store.netWeightsBySku(skus);
    const missing = skus.filter((sku) => !((weights.get(sku) ?? 0) > 0));
    if (missing.length) {
      throw new ShippingError(
        422,
        'NET_WEIGHT_MISSING',
        `No jewellery weight (total piece weight, or net gold weight) is recorded for ${missing.join(', ')}. Add it to the product record before booking; it is declared to the courier.`,
        { skus: missing }
      );
    }
    const total = order.lineItems.reduce((sum, l) => sum + (weights.get(l.sku) ?? 0) * l.quantity, 0);
    const checked = checkNetWeight(total);
    if (!checked.ok) throw new ShippingError(422, 'NET_WEIGHT_OUT_OF_RANGE', checked.message);
    return checked.value;
  }

  private validateBookInput(input: BookInput): void {
    const errors = validateBoxes(input.boxes);
    if (input.pickUpDate !== 'Today' && input.pickUpDate !== 'Tomorrow') errors.push('Pickup day must be Today or Tomorrow.');
    if (!PICKUP_SLOTS.includes(input.pickUpTime)) errors.push('Choose one of the courier pickup time slots.');
    if (errors.length) throw new ShippingError(400, 'VALIDATION_ERROR', errors[0]!, { errors });
  }

  private async buildRequest(order: OrderLite, input: BookInput) {
    this.validateBookInput(input);
    const ctx = await this.store.getOrderShipContext(order.id);
    if (!ctx) throw new ShippingError(404, 'ORDER_NOT_FOUND', 'Order not found.');
    const addressErrors = validateAddressLines(ctx.shippingAddress);
    if (Object.keys(addressErrors).length) {
      throw new ShippingError(422, 'ADDRESS_INVALID', Object.values(addressErrors)[0]!, { errors: addressErrors });
    }
    const phone = normalisePhone(order.customerPhone);
    if (!phone) throw new ShippingError(422, 'PHONE_INVALID', 'The order has no valid 10-digit mobile number for the courier.');
    const pincode = (ctx.shippingAddress.pincode ?? '').trim();
    const netWeightG = await this.netWeightFor(order);
    const invoiceNumber = this.hooks.invoiceNumberFor(order);
    const invoiceUrl = this.hooks.invoiceUrlFor(order);
    const invoice: Array<string | SequelInvoiceRef> = [invoiceUrl ? { invoiceNumber, invoiceURL: invoiceUrl } : invoiceNumber];
    const boxes = toSequelBoxes(input.boxes);
    return {
      pincode,
      invoiceNumber,
      netWeightG,
      netValueInr: Number(order.totalPriceInr),
      boxes,
      grossWeightG: Math.round(input.boxes.reduce((s, b) => s + b.grossWeightG, 0) * 1000) / 1000,
      invoice,
      customer: {
        consignee_name: order.customerName,
        ...consigneeLines(ctx.shippingAddress),
        pinCode: pincode,
        auth_receiver_name: order.customerName,
        auth_receiver_phone: phone,
      },
    };
  }

  async bookOutbound(orderIdOrNumber: string, input: BookInput, actor: Actor): Promise<{ shipment: ShipmentRecord; labelStored: boolean }> {
    const client = this.requireClient();
    const order = await this.hooks.getOrder(orderIdOrNumber);
    if (!order) throw new ShippingError(404, 'ORDER_NOT_FOUND', 'Order not found.');
    if (order.financialStatus !== 'PAID') {
      throw new ShippingError(409, 'ORDER_NOT_PAID', 'A courier shipment can only be created for a paid order.');
    }
    if (['CANCELLED', 'DELIVERED'].includes(order.fulfillmentStatus)) {
      throw new ShippingError(409, 'ORDER_CLOSED', `This order is ${order.fulfillmentStatus.toLowerCase()}.`);
    }
    if (this.bookingLocks.has(order.id)) {
      throw new ShippingError(409, 'BOOKING_IN_PROGRESS', 'A booking for this order is already in progress.');
    }
    this.bookingLocks.add(order.id);
    try {
      const existing = (await this.store.listShipmentsForOrder(order.id)).find((s) => s.direction === 'OUTBOUND' && s.status !== 'SCANCELLED');
      if (existing) {
        throw new ShippingError(409, 'SHIPMENT_EXISTS', `This order already has courier docket ${existing.docketNumber ?? existing.id}. Cancel it first to book again.`);
      }
      const request = await this.buildRequest(order, input);
      const check = await this.checkPincode(request.pincode);
      if (check.state === 'NOT_SERVICEABLE') {
        throw new ShippingError(422, 'PINCODE_NOT_SERVICEABLE', `PIN code ${request.pincode} is not serviceable by the courier.`);
      }
      const created = await this.createDocket('OUTBOUND', order, request, input, null, actor);
      return created;
    } finally {
      this.bookingLocks.delete(order.id);
    }
  }

  private async createDocket(
    direction: 'OUTBOUND' | 'RETURN',
    order: OrderLite,
    request: Awaited<ReturnType<ShippingService['buildRequest']>>,
    input: BookInput,
    returnRequestId: string | null,
    actor: Actor
  ): Promise<{ shipment: ShipmentRecord; labelStored: boolean }> {
    const client = this.requireClient();
    const remark = input.remark?.slice(0, 120);
    let result;
    try {
      result = await client.createShipment({
        direction,
        pickUpDate: input.pickUpDate,
        pickUpTime: input.pickUpTime,
        customer: request.customer,
        netWeightG: request.netWeightG,
        grossWeightG: request.grossWeightG,
        netValueInr: request.netValueInr,
        boxes: request.boxes,
        invoice: request.invoice,
        orderNumber: order.orderNumber,
        remark,
      });
    } catch (err) {
      if (err instanceof SequelError) {
        if (err.outcomeUnknown) {
          throw new ShippingError(
            502,
            'BOOKING_OUTCOME_UNKNOWN',
            'The courier did not confirm the booking. It may or may not have been created: check the courier portal for this order number before trying again.',
            { orderNumber: order.orderNumber }
          );
        }
        throw new ShippingError(502, 'COURIER_REJECTED', err.message || 'The courier rejected the booking.', { errorInfo: err.details.errorInfo, code: err.details.code });
      }
      throw err;
    }

    let shipment: ShipmentRecord;
    try {
      shipment = await this.store.insertShipment({
        orderId: order.id,
        direction,
        returnRequestId,
        environment: client.environment,
        docketNumber: result.docketNumber,
        brn: result.brn || null,
        pickUpDate: input.pickUpDate,
        pickUpTime: input.pickUpTime,
        estimatedDelivery: result.estimatedDelivery,
        boxes: request.boxes,
        netWeightG: request.netWeightG,
        netValueInr: request.netValueInr,
        invoiceNumber: request.invoiceNumber,
        requestJson: {
          direction,
          pickUpDate: input.pickUpDate,
          pickUpTime: input.pickUpTime,
          customer: request.customer,
          fromStoreCode: client.storeCode,
          net_weight: request.netWeightG,
          net_value: request.netValueInr,
          boxes: request.boxes,
          invoice: request.invoice,
          OrderNumber: order.orderNumber,
        },
        createdBy: actor.email,
      });
    } catch (err) {
      // The docket exists at the courier but we could not save it: say so loudly, with the number, never retry.
      await this.hooks.audit({
        actorEmail: actor.email,
        actorRole: actor.role,
        action: 'SEQUEL_BOOKING_NOT_SAVED',
        entityId: order.id,
        summary: `Docket ${result.docketNumber} was booked for ${order.orderNumber} but could not be saved: ${err instanceof Error ? err.message : String(err)}`,
      }).catch(() => undefined);
      throw new ShippingError(500, 'BOOKING_NOT_SAVED', `The courier created docket ${result.docketNumber} but it could not be saved here. Note this number and contact support.`, {
        docketNumber: result.docketNumber,
      });
    }

    if (result.docketPrintUrl) {
      this.pendingLabelLinks.set(shipment.id, { url: result.docketPrintUrl, expires: this.now().getTime() + 35 * 60_000 });
    }
    const labelStored = result.docketPrintUrl ? await this.storeLabel(shipment.id) : false;
    shipment = (await this.store.getShipment(shipment.id)) ?? shipment;

    await this.hooks.audit({
      actorEmail: actor.email,
      actorRole: actor.role,
      action: direction === 'OUTBOUND' ? 'SEQUEL_SHIPMENT_BOOKED' : 'SEQUEL_RETURN_PICKUP_BOOKED',
      entityId: order.id,
      summary: `${direction === 'OUTBOUND' ? 'Shipment' : 'Return pickup'} booked for ${order.orderNumber}: docket ${result.docketNumber} (${client.environment} server), label ${labelStored ? 'stored' : 'NOT stored'}.`,
    });
    if (direction === 'OUTBOUND') await this.hooks.onBooked(order, shipment, actor);
    return { shipment, labelStored };
  }

  /** Download the docket PDF while its link is valid and keep it on the shipment. */
  async storeLabel(shipmentId: string): Promise<boolean> {
    const pending = this.pendingLabelLinks.get(shipmentId);
    if (!pending || pending.expires < this.now().getTime()) return false;
    try {
      const file = await this.downloadSigned(pending.url, LABEL_MAX_BYTES);
      if (file.body.subarray(0, 5).toString('latin1') !== '%PDF-') return false;
      await this.store.saveLabel(shipmentId, file.body);
      this.pendingLabelLinks.delete(shipmentId);
      return true;
    } catch {
      return false;
    }
  }

  private async downloadSigned(url: string, maxBytes: number): Promise<{ body: Buffer; contentType: string }> {
    const parsed = new URL(url);
    // Sequel hands back S3 links; refuse anything else so a bad response cannot make us fetch an internal address.
    if (parsed.protocol !== 'https:' || !/(^|\.)amazonaws\.com$/i.test(parsed.hostname)) {
      throw new Error('Unexpected download host.');
    }
    const res = await this.fetchImpl(url, { redirect: 'error', signal: AbortSignal.timeout(30_000) });
    if (!res.ok) throw new Error(`Download failed (HTTP ${res.status}).`);
    const declared = Number(res.headers.get('content-length') || 0);
    if (declared > maxBytes) throw new Error('File too large.');
    const body = Buffer.from(await res.arrayBuffer());
    if (body.length > maxBytes) throw new Error('File too large.');
    return { body, contentType: res.headers.get('content-type') || 'application/octet-stream' };
  }

  // -------------------------------------------------------------------------------------------------------------
  // Cancel (only before pickup)
  // -------------------------------------------------------------------------------------------------------------

  async cancel(shipmentId: string, reason: string, actor: Actor): Promise<ShipmentRecord> {
    const client = this.requireClient();
    const cleanReason = reason.trim();
    if (cleanReason.length < 3) throw new ShippingError(400, 'VALIDATION_ERROR', 'Give a reason for the cancellation.');
    const shipment = await this.store.getShipment(shipmentId);
    if (!shipment || !shipment.docketNumber) throw new ShippingError(404, 'SHIPMENT_NOT_FOUND', 'Shipment not found.');
    if (shipment.status !== 'SCREATED') {
      throw new ShippingError(409, 'CANNOT_CANCEL', 'A shipment can only be cancelled before pickup (status: booked).');
    }
    // Make sure it has not been picked up since the last poll.
    try {
      const fresh = await client.track(shipment.docketNumber);
      if (fresh.status && fresh.status !== 'SCREATED') {
        await this.applyTracked(shipment, fresh);
        throw new ShippingError(409, 'CANNOT_CANCEL', 'The courier has already picked this shipment up, so it can no longer be cancelled.');
      }
    } catch (err) {
      if (err instanceof ShippingError) throw err;
      // tracking unavailable: let the courier's own cancel rule decide
    }
    try {
      await client.cancelShipment(shipment.docketNumber, cleanReason.slice(0, 200));
    } catch (err) {
      if (err instanceof SequelError) {
        throw new ShippingError(err.kind === 'API' ? 409 : 502, 'COURIER_REJECTED', err.message || 'The courier could not cancel this shipment.', {
          errorInfo: err.details.errorInfo,
        });
      }
      throw err;
    }
    const updated = await this.store.updateShipment(shipment.id, {
      status: 'SCANCELLED',
      cancelledAt: this.now().toISOString(),
      cancelReason: cleanReason,
    });
    const order = await this.hooks.getOrder(shipment.orderId);
    await this.hooks.audit({
      actorEmail: actor.email,
      actorRole: actor.role,
      action: 'SEQUEL_SHIPMENT_CANCELLED',
      entityId: shipment.orderId,
      summary: `Docket ${shipment.docketNumber} cancelled${order ? ` for ${order.orderNumber}` : ''}: ${cleanReason}`,
    });
    return updated;
  }

  // -------------------------------------------------------------------------------------------------------------
  // Tracking
  // -------------------------------------------------------------------------------------------------------------

  /** Merge one tracking result into a stored shipment and fire the side effects of any status change. */
  private async applyTracked(shipment: ShipmentRecord, tracked: TrackedShipment | null): Promise<ShipmentRecord> {
    const nowIso = this.now().toISOString();
    if (!tracked) return this.store.updateShipment(shipment.id, { lastPolledAt: nowIso });
    const events = [...tracked.events].sort((a, b) => (a.at ?? '').localeCompare(b.at ?? ''));
    const from = shipment.status;
    const to = advanceStatus(from, tracked.status);
    let updated = await this.store.updateShipment(shipment.id, {
      status: to,
      trackingEvents: events.length ? events : shipment.trackingEvents,
      lastPolledAt: nowIso,
      ...(tracked.estimatedDelivery ? { estimatedDelivery: tracked.estimatedDelivery } : {}),
      ...(tracked.pickedUpAt ? { lastPickedUpAt: tracked.pickedUpAt } : {}),
    });
    if (to !== from) {
      const order = await this.hooks.getOrder(shipment.orderId);
      if (order && shipment.direction === 'OUTBOUND') {
        await this.hooks.onOutboundStatus(order, updated, from, to).catch((err) => {
          console.warn(`[sequel] order update for ${order.orderNumber} failed: ${err instanceof Error ? err.message : String(err)}`);
        });
      }
    }
    if (shipment.direction === 'OUTBOUND') updated = await this.notifyMilestone(updated);
    return updated;
  }

  /** E-mail the furthest milestone reached (picked up / out for delivery / delivered), once. */
  private async notifyMilestone(shipment: ShipmentRecord): Promise<ShipmentRecord> {
    const rank = STATUS_RANK[shipment.status] ?? -1;
    const reached = (['SDELVD', 'SDELASN', 'SCHECKIN'] as Milestone[]).find((m) => NOTIFY_STATUSES.has(m) && STATUS_RANK[m]! <= rank);
    if (!reached) return shipment;
    const already = shipment.lastNotifiedStatus ? STATUS_RANK[shipment.lastNotifiedStatus] ?? -1 : -1;
    if (STATUS_RANK[reached]! <= already) return shipment;
    const order = await this.hooks.getOrder(shipment.orderId);
    if (!order) return shipment;
    const outcome = await this.hooks.notifyCustomer(order, shipment, reached).catch(() => 'failed' as const);
    if (outcome === 'failed') return shipment; // tried again on the next poll
    return this.store.updateShipment(shipment.id, { lastNotifiedStatus: reached });
  }

  /** Poll Sequel for every docket that is not delivered or cancelled, then fetch any POD still missing. */
  async pollOnce(): Promise<{ polled: number; changed: number }> {
    if (!this.client || this.polling) return { polled: 0, changed: 0 };
    this.polling = true;
    let polled = 0;
    let changed = 0;
    try {
      const open = await this.store.listOpenShipments();
      for (let i = 0; i < open.length; i += TRACK_CHUNK) {
        const chunk = open.slice(i, i + TRACK_CHUNK);
        let result;
        try {
          result = await this.client.trackMultiple(chunk.map((s) => s.docketNumber!));
        } catch {
          continue; // the whole batch failed (logged by the client); the next poll tries again
        }
        for (const s of chunk) {
          polled += 1;
          const before = s.status;
          const updated = await this.applyTracked(s, result.shipments.get(s.docketNumber!) ?? null).catch(() => s);
          if (updated.status !== before) changed += 1;
        }
      }
      for (const s of await this.store.listPodPending()) await this.fetchPod(s).catch(() => undefined);
    } finally {
      this.polling = false;
    }
    return { polled, changed };
  }

  /** Refresh one docket on demand (admin "Refresh"). */
  async refresh(shipmentId: string): Promise<ShipmentRecord> {
    const client = this.requireClient();
    const shipment = await this.store.getShipment(shipmentId);
    if (!shipment || !shipment.docketNumber) throw new ShippingError(404, 'SHIPMENT_NOT_FOUND', 'Shipment not found.');
    if (isFinalStatus(shipment.status)) return shipment;
    try {
      return await this.applyTracked(shipment, await client.track(shipment.docketNumber));
    } catch (err) {
      if (err instanceof SequelError) throw new ShippingError(502, 'COURIER_UNAVAILABLE', err.message);
      throw err;
    }
  }

  /** Proof of delivery: ask Sequel for the POD of a delivered docket and keep the file on the shipment. */
  async fetchPod(shipment: ShipmentRecord): Promise<boolean> {
    const client = this.requireClient();
    if (shipment.status !== 'SDELVD' || !shipment.docketNumber || shipment.hasPod || shipment.podAttempts >= POD_MAX_ATTEMPTS) return false;
    const today = istParts(this.now()).date;
    const pickup = (shipment.lastPickedUpAt ?? shipment.createdAt).slice(0, 10);
    try {
      const { link } = await client.podDownload({
        dockets: [shipment.docketNumber],
        fromDate: addDaysIso(pickup, -1),
        toDate: addDaysIso(today, 1),
      });
      const file = await this.downloadSigned(link, POD_MAX_BYTES);
      await this.store.savePod(shipment.id, file.body, file.contentType);
      return true;
    } catch {
      await this.store.updateShipment(shipment.id, { podAttempts: shipment.podAttempts + 1 });
      return false;
    }
  }

  // -------------------------------------------------------------------------------------------------------------
  // Returns (7-day policy)
  // -------------------------------------------------------------------------------------------------------------

  static readonly RETURN_WINDOW_DAYS = 7;

  /** A return can be requested within 7 days of delivery. */
  async returnEligibility(order: OrderLite): Promise<{ eligible: boolean; reason?: string; deadline?: string }> {
    if (order.fulfillmentStatus !== 'DELIVERED') return { eligible: false, reason: 'Returns open once the order has been delivered.' };
    const shipments = await this.store.listShipmentsForOrder(order.id);
    const delivered = shipments.find((s) => s.direction === 'OUTBOUND' && s.status === 'SDELVD');
    const deliveredAt = delivered?.trackingEvents.filter((e) => e.code === 'SDELVD' && e.at).map((e) => e.at!).sort().pop() ?? delivered?.updatedAt;
    if (!deliveredAt) return { eligible: false, reason: 'Delivery has not been confirmed by the courier yet.' };
    const deadline = new Date(new Date(deliveredAt).getTime() + ShippingService.RETURN_WINDOW_DAYS * 86_400_000);
    if (this.now() > deadline) return { eligible: false, reason: 'The 7-day return window has passed.', deadline: deadline.toISOString() };
    return { eligible: true, deadline: deadline.toISOString() };
  }

  async requestReturn(order: OrderLite, kind: 'RETURN' | 'EXCHANGE', reason: string, requestedBy: string): Promise<ReturnRequestRecord> {
    const eligibility = await this.returnEligibility(order);
    if (!eligibility.eligible) throw new ShippingError(409, 'RETURN_NOT_ELIGIBLE', eligibility.reason ?? 'This order is not eligible for return.');
    const open = (await this.store.listReturnRequests({ orderId: order.id })).find((r) => ['REQUESTED', 'APPROVED', 'PICKUP_BOOKED'].includes(r.status));
    if (open) throw new ShippingError(409, 'RETURN_EXISTS', 'There is already an open return request for this order.');
    return this.store.createReturnRequest({ orderId: order.id, kind, reason: reason.trim(), requestedBy });
  }

  async decideReturn(returnId: string, decision: 'APPROVED' | 'REJECTED', note: string | undefined, actor: Actor): Promise<ReturnRequestRecord> {
    const request = await this.store.getReturnRequest(returnId);
    if (!request) throw new ShippingError(404, 'RETURN_NOT_FOUND', 'Return request not found.');
    if (request.status !== 'REQUESTED') throw new ShippingError(409, 'RETURN_DECIDED', `This request is already ${request.status.toLowerCase().replace('_', ' ')}.`);
    const updated = await this.store.updateReturnRequest(returnId, {
      status: decision,
      decidedBy: actor.email,
      decidedAt: this.now().toISOString(),
      decisionNote: note?.trim() || null,
    });
    await this.hooks.audit({
      actorEmail: actor.email,
      actorRole: actor.role,
      action: decision === 'APPROVED' ? 'RETURN_APPROVED' : 'RETURN_REJECTED',
      entityId: request.orderId,
      summary: `${request.kind} request ${returnId} ${decision.toLowerCase()}${note ? `: ${note}` : ''}`,
    });
    return updated;
  }

  /** Secure Reverse Booking: customer address -> store, with the same box fields as an outbound booking. */
  async bookReturnPickup(returnId: string, input: BookInput, actor: Actor): Promise<{ shipment: ShipmentRecord; labelStored: boolean }> {
    this.requireClient();
    const request = await this.store.getReturnRequest(returnId);
    if (!request) throw new ShippingError(404, 'RETURN_NOT_FOUND', 'Return request not found.');
    if (request.status !== 'APPROVED') throw new ShippingError(409, 'RETURN_NOT_APPROVED', 'Approve the return before booking a pickup.');
    const order = await this.hooks.getOrder(request.orderId);
    if (!order) throw new ShippingError(404, 'ORDER_NOT_FOUND', 'Order not found.');
    const lockKey = `return:${returnId}`;
    if (this.bookingLocks.has(lockKey)) throw new ShippingError(409, 'BOOKING_IN_PROGRESS', 'A booking for this return is already in progress.');
    this.bookingLocks.add(lockKey);
    try {
      const existing = (await this.store.listShipmentsForOrder(order.id)).find((s) => s.returnRequestId === returnId && s.status !== 'SCANCELLED');
      if (existing) throw new ShippingError(409, 'SHIPMENT_EXISTS', `A return pickup (docket ${existing.docketNumber ?? existing.id}) is already booked.`);
      const built = await this.buildRequest(order, input);
      const created = await this.createDocket('RETURN', order, built, input, returnId, actor);
      await this.store.updateReturnRequest(returnId, { status: 'PICKUP_BOOKED' });
      return created;
    } finally {
      this.bookingLocks.delete(lockKey);
    }
  }
}
