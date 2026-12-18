import crypto from 'node:crypto';
import type { Prisma, PrismaClient } from '@prisma/client';
import type { SequelBox, SequelCallRecord } from './sequel-client.js';
import { isFinalStatus, resolvePieceWeightG, type AddressInput, type SequelTrackingEvent } from './sequel-domain.js';

/**
 * Persistence for Sequel dockets, return requests and the raw API log.
 * PostgresShippingStore is the production implementation; MemoryShippingStore backs the JSON dev backend and tests.
 */

export type ShipmentDirection = 'OUTBOUND' | 'RETURN';

export interface ShipmentRecord {
  id: string;
  orderId: string;
  direction: ShipmentDirection;
  returnRequestId: string | null;
  environment: string;
  docketNumber: string | null;
  brn: string | null;
  /** Sequel's own code: SCREATED, SCHECKIN, SLINREC, SLINORIN, SLINDEST, SDELASN, SDELVD, SCANCELLED. */
  status: string;
  pickUpDate: string | null;
  pickUpTime: string | null;
  estimatedDelivery: string | null;
  boxes: SequelBox[];
  netWeightG: number;
  netValueInr: number;
  invoiceNumber: string | null;
  requestJson: unknown;
  trackingEvents: SequelTrackingEvent[];
  lastPolledAt: string | null;
  lastPickedUpAt: string | null;
  lastNotifiedStatus: string | null;
  hasLabel: boolean;
  labelStoredAt: string | null;
  hasPod: boolean;
  podStoredAt: string | null;
  podAttempts: number;
  cancelledAt: string | null;
  cancelReason: string | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export type NewShipment = Pick<
  ShipmentRecord,
  'orderId' | 'direction' | 'returnRequestId' | 'environment' | 'docketNumber' | 'brn' | 'pickUpDate' | 'pickUpTime' | 'estimatedDelivery' | 'boxes' | 'netWeightG' | 'netValueInr' | 'invoiceNumber' | 'requestJson' | 'createdBy'
> & { status?: string };

export type ShipmentPatch = Partial<
  Pick<
    ShipmentRecord,
    'status' | 'estimatedDelivery' | 'trackingEvents' | 'lastPolledAt' | 'lastPickedUpAt' | 'lastNotifiedStatus' | 'podAttempts' | 'cancelledAt' | 'cancelReason'
  >
>;

export type ReturnKind = 'RETURN' | 'EXCHANGE';
export type ReturnStatus = 'REQUESTED' | 'APPROVED' | 'REJECTED' | 'PICKUP_BOOKED' | 'CLOSED';

export interface ReturnRequestRecord {
  id: string;
  orderId: string;
  kind: ReturnKind;
  status: ReturnStatus;
  reason: string;
  requestedBy: string;
  decidedBy: string | null;
  decidedAt: string | null;
  decisionNote: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface OrderShipContext {
  shippingAddress: AddressInput;
  invoiceNumber: string | null;
}

export interface ShippingStore {
  insertShipment(input: NewShipment): Promise<ShipmentRecord>;
  getShipment(id: string): Promise<ShipmentRecord | null>;
  listShipmentsForOrder(orderId: string): Promise<ShipmentRecord[]>;
  /** Dockets still moving: has a docket number and no final status. */
  listOpenShipments(): Promise<ShipmentRecord[]>;
  /** Delivered dockets whose proof of delivery has not been stored yet (and is still worth retrying). */
  listPodPending(): Promise<ShipmentRecord[]>;
  updateShipment(id: string, patch: ShipmentPatch): Promise<ShipmentRecord>;
  saveLabel(id: string, pdf: Buffer): Promise<void>;
  getLabel(id: string): Promise<Buffer | null>;
  savePod(id: string, file: Buffer, contentType: string): Promise<void>;
  getPod(id: string): Promise<{ file: Buffer; contentType: string } | null>;

  getOrderShipContext(orderId: string): Promise<OrderShipContext | null>;
  /** Net gold weight in grams per SKU from the product records (null = not recorded). */
  netWeightsBySku(skus: string[]): Promise<Map<string, number | null>>;

  createReturnRequest(input: { orderId: string; kind: ReturnKind; reason: string; requestedBy: string }): Promise<ReturnRequestRecord>;
  getReturnRequest(id: string): Promise<ReturnRequestRecord | null>;
  listReturnRequests(filter: { orderId?: string; status?: ReturnStatus }): Promise<ReturnRequestRecord[]>;
  updateReturnRequest(
    id: string,
    patch: Partial<Pick<ReturnRequestRecord, 'status' | 'decidedBy' | 'decidedAt' | 'decisionNote'>>
  ): Promise<ReturnRequestRecord>;

  logApiCall(record: SequelCallRecord): Promise<void>;
}

// ---------------------------------------------------------------------------------------------------------------
// Postgres
// ---------------------------------------------------------------------------------------------------------------

type ShipmentRow = Awaited<ReturnType<PrismaClient['sequelShipment']['findFirstOrThrow']>>;
type ReturnRow = Awaited<ReturnType<PrismaClient['returnRequest']['findFirstOrThrow']>>;

const SHIPMENT_SELECT = {
  id: true, orderMetadataId: true, direction: true, returnRequestId: true, environment: true, docketNumber: true,
  brn: true, status: true, pickUpDate: true, pickUpTime: true, estimatedDelivery: true, boxes: true, netWeightG: true,
  netValueInr: true, invoiceNumber: true, requestJson: true, trackingEvents: true, lastPolledAt: true,
  lastPickedUpAt: true, lastNotifiedStatus: true, labelStoredAt: true, podStoredAt: true, podAttempts: true,
  cancelledAt: true, cancelReason: true, createdBy: true, createdAt: true, updatedAt: true,
} satisfies Prisma.SequelShipmentSelect;

type ShipmentSelected = Prisma.SequelShipmentGetPayload<{ select: typeof SHIPMENT_SELECT }>;

const iso = (d: Date | null): string | null => (d ? d.toISOString() : null);

function toShipment(r: ShipmentSelected): ShipmentRecord {
  return {
    id: r.id,
    orderId: r.orderMetadataId,
    direction: r.direction as ShipmentDirection,
    returnRequestId: r.returnRequestId,
    environment: r.environment,
    docketNumber: r.docketNumber,
    brn: r.brn,
    status: r.status,
    pickUpDate: r.pickUpDate,
    pickUpTime: r.pickUpTime,
    estimatedDelivery: iso(r.estimatedDelivery),
    boxes: (r.boxes as unknown as SequelBox[]) ?? [],
    netWeightG: Number(r.netWeightG),
    netValueInr: Number(r.netValueInr),
    invoiceNumber: r.invoiceNumber,
    requestJson: r.requestJson,
    trackingEvents: (r.trackingEvents as unknown as SequelTrackingEvent[]) ?? [],
    lastPolledAt: iso(r.lastPolledAt),
    lastPickedUpAt: iso(r.lastPickedUpAt),
    lastNotifiedStatus: r.lastNotifiedStatus,
    hasLabel: Boolean(r.labelStoredAt),
    labelStoredAt: iso(r.labelStoredAt),
    hasPod: Boolean(r.podStoredAt),
    podStoredAt: iso(r.podStoredAt),
    podAttempts: r.podAttempts,
    cancelledAt: iso(r.cancelledAt),
    cancelReason: r.cancelReason,
    createdBy: r.createdBy,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
  };
}

function toReturn(r: ReturnRow): ReturnRequestRecord {
  return {
    id: r.id,
    orderId: r.orderMetadataId,
    kind: r.kind as ReturnKind,
    status: r.status as ReturnStatus,
    reason: r.reason,
    requestedBy: r.requestedBy,
    decidedBy: r.decidedBy,
    decidedAt: iso(r.decidedAt),
    decisionNote: r.decisionNote,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
  };
}

const json = (v: unknown): Prisma.InputJsonValue => (v ?? null) as Prisma.InputJsonValue;

export class PostgresShippingStore implements ShippingStore {
  constructor(private readonly prisma: PrismaClient) {}

  async insertShipment(input: NewShipment) {
    const row = await this.prisma.sequelShipment.create({
      data: {
        orderMetadataId: input.orderId,
        direction: input.direction,
        returnRequestId: input.returnRequestId,
        environment: input.environment,
        docketNumber: input.docketNumber,
        brn: input.brn,
        status: input.status ?? 'SCREATED',
        pickUpDate: input.pickUpDate,
        pickUpTime: input.pickUpTime,
        estimatedDelivery: input.estimatedDelivery ? new Date(input.estimatedDelivery) : null,
        boxes: json(input.boxes),
        netWeightG: input.netWeightG,
        netValueInr: input.netValueInr,
        invoiceNumber: input.invoiceNumber,
        requestJson: json(input.requestJson),
        createdBy: input.createdBy,
      },
      select: SHIPMENT_SELECT,
    });
    return toShipment(row);
  }

  async getShipment(id: string) {
    const row = await this.prisma.sequelShipment.findUnique({ where: { id }, select: SHIPMENT_SELECT });
    return row ? toShipment(row) : null;
  }

  async listShipmentsForOrder(orderId: string) {
    const rows = await this.prisma.sequelShipment.findMany({
      where: { orderMetadataId: orderId },
      orderBy: { createdAt: 'asc' },
      select: SHIPMENT_SELECT,
    });
    return rows.map(toShipment);
  }

  async listOpenShipments() {
    const rows = await this.prisma.sequelShipment.findMany({
      where: { docketNumber: { not: null }, status: { notIn: ['SDELVD', 'SCANCELLED'] } },
      orderBy: { createdAt: 'asc' },
      select: SHIPMENT_SELECT,
    });
    return rows.map(toShipment);
  }

  async listPodPending() {
    const rows = await this.prisma.sequelShipment.findMany({
      where: { status: 'SDELVD', podStoredAt: null, podAttempts: { lt: 12 }, docketNumber: { not: null } },
      select: SHIPMENT_SELECT,
    });
    return rows.map(toShipment);
  }

  async updateShipment(id: string, patch: ShipmentPatch) {
    const row = await this.prisma.sequelShipment.update({
      where: { id },
      data: {
        ...(patch.status !== undefined ? { status: patch.status } : {}),
        ...(patch.estimatedDelivery !== undefined ? { estimatedDelivery: patch.estimatedDelivery ? new Date(patch.estimatedDelivery) : null } : {}),
        ...(patch.trackingEvents !== undefined ? { trackingEvents: json(patch.trackingEvents) } : {}),
        ...(patch.lastPolledAt !== undefined ? { lastPolledAt: patch.lastPolledAt ? new Date(patch.lastPolledAt) : null } : {}),
        ...(patch.lastPickedUpAt !== undefined ? { lastPickedUpAt: patch.lastPickedUpAt ? new Date(patch.lastPickedUpAt) : null } : {}),
        ...(patch.lastNotifiedStatus !== undefined ? { lastNotifiedStatus: patch.lastNotifiedStatus } : {}),
        ...(patch.podAttempts !== undefined ? { podAttempts: patch.podAttempts } : {}),
        ...(patch.cancelledAt !== undefined ? { cancelledAt: patch.cancelledAt ? new Date(patch.cancelledAt) : null } : {}),
        ...(patch.cancelReason !== undefined ? { cancelReason: patch.cancelReason } : {}),
      },
      select: SHIPMENT_SELECT,
    });
    return toShipment(row);
  }

  async saveLabel(id: string, pdf: Buffer) {
    await this.prisma.sequelShipment.update({ where: { id }, data: { labelPdf: new Uint8Array(pdf), labelStoredAt: new Date() } });
  }

  async getLabel(id: string) {
    const row = await this.prisma.sequelShipment.findUnique({ where: { id }, select: { labelPdf: true } });
    return row?.labelPdf ? Buffer.from(row.labelPdf) : null;
  }

  async savePod(id: string, file: Buffer, contentType: string) {
    await this.prisma.sequelShipment.update({
      where: { id },
      data: { podFile: new Uint8Array(file), podContentType: contentType, podStoredAt: new Date() },
    });
  }

  async getPod(id: string) {
    const row = await this.prisma.sequelShipment.findUnique({ where: { id }, select: { podFile: true, podContentType: true } });
    return row?.podFile ? { file: Buffer.from(row.podFile), contentType: row.podContentType || 'application/octet-stream' } : null;
  }

  async getOrderShipContext(orderId: string) {
    const row = await this.prisma.orderMetadata.findUnique({
      where: { id: orderId },
      select: { shippingAddressJson: true, invoiceNumber: true },
    });
    if (!row) return null;
    const a = (row.shippingAddressJson ?? {}) as Record<string, unknown>;
    const str = (v: unknown) => (typeof v === 'string' ? v : undefined);
    return {
      shippingAddress: { line1: str(a.line1), line2: str(a.line2), city: str(a.city), state: str(a.state), pincode: str(a.pincode) },
      invoiceNumber: row.invoiceNumber,
    };
  }

  async netWeightsBySku(skus: string[]) {
    const out = new Map<string, number | null>();
    if (!skus.length) return out;
    const products = await this.prisma.productMetadata.findMany({
      where: { sku: { in: skus } },
      select: { sku: true, pricingSpecId: true },
    });
    const specIds = products.map((p) => p.pricingSpecId).filter((v): v is string => Boolean(v));
    const specs = specIds.length
      ? await this.prisma.productPricingSpec.findMany({ where: { id: { in: specIds } }, select: { id: true, netWeightG: true, grossWeightG: true, diamondTotalCarat: true } })
      : [];
    const byId = new Map(
      specs.map((s) => [
        s.id,
        resolvePieceWeightG({
          grossWeightG: s.grossWeightG === null ? null : Number(s.grossWeightG),
          netWeightG: s.netWeightG === null ? null : Number(s.netWeightG),
          diamondTotalCarat: s.diamondTotalCarat === null ? null : Number(s.diamondTotalCarat),
        }),
      ])
    );
    for (const sku of skus) out.set(sku, null);
    for (const p of products) out.set(p.sku, p.pricingSpecId ? byId.get(p.pricingSpecId) ?? null : null);
    return out;
  }

  async createReturnRequest(input: { orderId: string; kind: ReturnKind; reason: string; requestedBy: string }) {
    const row = await this.prisma.returnRequest.create({
      data: { orderMetadataId: input.orderId, kind: input.kind, reason: input.reason, requestedBy: input.requestedBy },
    });
    return toReturn(row);
  }

  async getReturnRequest(id: string) {
    const row = await this.prisma.returnRequest.findUnique({ where: { id } });
    return row ? toReturn(row) : null;
  }

  async listReturnRequests(filter: { orderId?: string; status?: ReturnStatus }) {
    const rows = await this.prisma.returnRequest.findMany({
      where: { ...(filter.orderId ? { orderMetadataId: filter.orderId } : {}), ...(filter.status ? { status: filter.status } : {}) },
      orderBy: { createdAt: 'desc' },
    });
    return rows.map(toReturn);
  }

  async updateReturnRequest(id: string, patch: Parameters<ShippingStore['updateReturnRequest']>[1]) {
    const row = await this.prisma.returnRequest.update({
      where: { id },
      data: {
        ...(patch.status !== undefined ? { status: patch.status } : {}),
        ...(patch.decidedBy !== undefined ? { decidedBy: patch.decidedBy } : {}),
        ...(patch.decidedAt !== undefined ? { decidedAt: patch.decidedAt ? new Date(patch.decidedAt) : null } : {}),
        ...(patch.decisionNote !== undefined ? { decisionNote: patch.decisionNote } : {}),
      },
    });
    return toReturn(row);
  }

  async logApiCall(r: SequelCallRecord) {
    await this.prisma.sequelApiLog.create({
      data: {
        endpoint: r.endpoint,
        httpStatus: r.httpStatus ?? null,
        ok: r.ok,
        durationMs: r.durationMs,
        attempts: r.attempts,
        environment: r.environment,
        requestJson: json(r.request),
        responseJson: json(r.response),
        error: r.error ?? null,
      },
    });
  }
}

// ---------------------------------------------------------------------------------------------------------------
// In memory (JSON dev backend, tests)
// ---------------------------------------------------------------------------------------------------------------

export class MemoryShippingStore implements ShippingStore {
  readonly shipments = new Map<string, ShipmentRecord>();
  readonly labels = new Map<string, Buffer>();
  readonly pods = new Map<string, { file: Buffer; contentType: string }>();
  readonly returns = new Map<string, ReturnRequestRecord>();
  readonly apiLog: SequelCallRecord[] = [];
  /** Test/dev fixtures: what the order table would hold. */
  readonly orders = new Map<string, OrderShipContext>();
  readonly netWeights = new Map<string, number | null>();

  async insertShipment(input: NewShipment) {
    if (input.docketNumber && [...this.shipments.values()].some((s) => s.docketNumber === input.docketNumber)) {
      throw new Error('DUPLICATE_DOCKET');
    }
    const now = new Date().toISOString();
    const record: ShipmentRecord = {
      id: crypto.randomUUID(),
      orderId: input.orderId,
      direction: input.direction,
      returnRequestId: input.returnRequestId,
      environment: input.environment,
      docketNumber: input.docketNumber,
      brn: input.brn,
      status: input.status ?? 'SCREATED',
      pickUpDate: input.pickUpDate,
      pickUpTime: input.pickUpTime,
      estimatedDelivery: input.estimatedDelivery,
      boxes: input.boxes,
      netWeightG: input.netWeightG,
      netValueInr: input.netValueInr,
      invoiceNumber: input.invoiceNumber,
      requestJson: input.requestJson,
      trackingEvents: [],
      lastPolledAt: null,
      lastPickedUpAt: null,
      lastNotifiedStatus: null,
      hasLabel: false,
      labelStoredAt: null,
      hasPod: false,
      podStoredAt: null,
      podAttempts: 0,
      cancelledAt: null,
      cancelReason: null,
      createdBy: input.createdBy,
      createdAt: now,
      updatedAt: now,
    };
    this.shipments.set(record.id, record);
    return { ...record };
  }
  async getShipment(id: string) {
    const s = this.shipments.get(id);
    return s ? { ...s } : null;
  }
  async listShipmentsForOrder(orderId: string) {
    return [...this.shipments.values()].filter((s) => s.orderId === orderId).map((s) => ({ ...s }));
  }
  async listOpenShipments() {
    return [...this.shipments.values()].filter((s) => s.docketNumber && !isFinalStatus(s.status)).map((s) => ({ ...s }));
  }
  async listPodPending() {
    return [...this.shipments.values()].filter((s) => s.status === 'SDELVD' && !s.hasPod && s.podAttempts < 12).map((s) => ({ ...s }));
  }
  async updateShipment(id: string, patch: ShipmentPatch) {
    const s = this.shipments.get(id);
    if (!s) throw new Error('SHIPMENT_NOT_FOUND');
    Object.assign(s, patch, { updatedAt: new Date().toISOString() });
    return { ...s };
  }
  async saveLabel(id: string, pdf: Buffer) {
    const s = this.shipments.get(id);
    if (!s) throw new Error('SHIPMENT_NOT_FOUND');
    this.labels.set(id, pdf);
    s.hasLabel = true;
    s.labelStoredAt = new Date().toISOString();
  }
  async getLabel(id: string) {
    return this.labels.get(id) ?? null;
  }
  async savePod(id: string, file: Buffer, contentType: string) {
    const s = this.shipments.get(id);
    if (!s) throw new Error('SHIPMENT_NOT_FOUND');
    this.pods.set(id, { file, contentType });
    s.hasPod = true;
    s.podStoredAt = new Date().toISOString();
  }
  async getPod(id: string) {
    return this.pods.get(id) ?? null;
  }
  async getOrderShipContext(orderId: string) {
    return this.orders.get(orderId) ?? null;
  }
  async netWeightsBySku(skus: string[]) {
    return new Map(skus.map((sku) => [sku, this.netWeights.get(sku) ?? null] as const));
  }
  async createReturnRequest(input: { orderId: string; kind: ReturnKind; reason: string; requestedBy: string }) {
    const now = new Date().toISOString();
    const r: ReturnRequestRecord = {
      id: crypto.randomUUID(), orderId: input.orderId, kind: input.kind, status: 'REQUESTED', reason: input.reason,
      requestedBy: input.requestedBy, decidedBy: null, decidedAt: null, decisionNote: null, createdAt: now, updatedAt: now,
    };
    this.returns.set(r.id, r);
    return { ...r };
  }
  async getReturnRequest(id: string) {
    const r = this.returns.get(id);
    return r ? { ...r } : null;
  }
  async listReturnRequests(filter: { orderId?: string; status?: ReturnStatus }) {
    return [...this.returns.values()]
      .filter((r) => (!filter.orderId || r.orderId === filter.orderId) && (!filter.status || r.status === filter.status))
      .map((r) => ({ ...r }));
  }
  async updateReturnRequest(id: string, patch: Parameters<ShippingStore['updateReturnRequest']>[1]) {
    const r = this.returns.get(id);
    if (!r) throw new Error('RETURN_NOT_FOUND');
    Object.assign(r, patch, { updatedAt: new Date().toISOString() });
    return { ...r };
  }
  async logApiCall(record: SequelCallRecord) {
    this.apiLog.push(record);
  }
}
