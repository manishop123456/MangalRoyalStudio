import type { Express, NextFunction, Request, RequestHandler, Response } from 'express';
import { z } from 'zod';
import { createRateLimiter, getJwtSecret, requireAuth, requireCustomerAuth, requirePermission } from '../middleware/auth.js';
import { verifyInvoiceLink } from './invoice-file.js';
import { customerStatusLabel, PICKUP_SLOTS } from './sequel-domain.js';
import { ShippingError, type Actor, type OrderLite } from './sequel-service.js';
import type { ShippingRuntime } from './shipping-runtime.js';
import { renderInvoicePdf } from './invoice-file.js';
import type { ReturnRequestRecord, ShipmentRecord } from './shipping-store.js';

/**
 * HTTP surface of the courier integration. Nothing here ever returns the Sequel token or a raw Sequel request:
 *   public    GET  /api/public/shipping/check?pincode=      pincode check + delivery date (rate-limited, cached 24h)
 *             GET  /api/public/sequel/invoice/:order.pdf    signed, short-lived invoice file for the courier
 *   customer  GET  /api/customer/orders/:orderId/shipments  tracking timeline (own orders only)
 *             GET/POST /api/customer/orders/:orderId/returns  return / exchange request (7-day policy)
 *   admin     /api/admin/orders/:orderId/shipping[...], /api/admin/shipments/:id/..., /api/admin/returns/...
 */

const asyncHandler =
  (fn: (req: Request, res: Response, next: NextFunction) => Promise<void>): RequestHandler =>
  (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch((err) => {
      if (err instanceof ShippingError) {
        res.status(err.status).json({ error: err.code, message: err.message, ...(err.details ? { details: err.details } : {}) });
        return;
      }
      next(err);
    });
  };

const param = (v: unknown): string => (Array.isArray(v) ? String(v[0] ?? '') : String(v ?? ''));

const BoxSchema = z.object({
  boxNumber: z.string().trim().min(1).max(30),
  lockNumber: z.string().trim().min(1).max(30),
  lengthCm: z.coerce.number(),
  breadthCm: z.coerce.number(),
  heightCm: z.coerce.number(),
  grossWeightG: z.coerce.number(),
});

const BookSchema = z.object({
  pickUpDate: z.enum(['Today', 'Tomorrow']),
  pickUpTime: z.string().trim(),
  boxes: z.array(BoxSchema).min(1).max(20),
  remark: z.string().trim().max(120).optional(),
});

const ReturnRequestSchema = z.object({
  kind: z.enum(['RETURN', 'EXCHANGE']).default('RETURN'),
  reason: z.string().trim().min(5).max(500),
});

const DecisionSchema = z.object({ decision: z.enum(['APPROVED', 'REJECTED']), note: z.string().trim().max(500).optional() });
const CancelSchema = z.object({ reason: z.string().trim().min(3).max(200) });

/** What an admin sees: everything operational, nothing raw (no request bodies, no brn-less internals). */
export function adminShipmentView(s: ShipmentRecord) {
  return {
    id: s.id,
    orderId: s.orderId,
    direction: s.direction,
    returnRequestId: s.returnRequestId,
    environment: s.environment,
    docketNumber: s.docketNumber,
    brn: s.brn,
    status: s.status,
    statusLabel: customerStatusLabel(s.status),
    pickUpDate: s.pickUpDate,
    pickUpTime: s.pickUpTime,
    estimatedDelivery: s.estimatedDelivery,
    boxes: s.boxes,
    netWeightG: s.netWeightG,
    netValueInr: s.netValueInr,
    invoiceNumber: s.invoiceNumber,
    trackingEvents: s.trackingEvents,
    lastPolledAt: s.lastPolledAt,
    hasLabel: s.hasLabel,
    hasPod: s.hasPod,
    cancelledAt: s.cancelledAt,
    cancelReason: s.cancelReason,
    canCancel: s.status === 'SCREATED' && Boolean(s.docketNumber),
    createdBy: s.createdBy,
    createdAt: s.createdAt,
  };
}

/** What the customer sees on their order page: a timeline, never operational data. */
export function customerShipmentView(s: ShipmentRecord) {
  const events = s.trackingEvents.map((e) => ({
    description: e.description,
    location: e.location,
    at: e.at,
    label: e.code ? customerStatusLabel(e.code) : null,
  }));
  if (!events.length && s.status !== 'SCANCELLED') {
    events.push({ description: 'Shipment booked', location: null, at: s.createdAt, label: 'Shipment booked' });
  }
  return {
    id: s.id,
    direction: s.direction,
    docketNumber: s.docketNumber,
    status: s.status,
    statusLabel: customerStatusLabel(s.status),
    estimatedDelivery: s.estimatedDelivery,
    cancelled: s.status === 'SCANCELLED',
    events,
  };
}

export function registerSequelRoutes(app: Express, runtime: ShippingRuntime): void {
  const { service, store } = runtime;
  const pinRateLimit = createRateLimiter({ windowMs: 60_000, maxRequests: 40, keyPrefix: 'pincode-check' });
  const returnRateLimit = createRateLimiter({ windowMs: 60_000, maxRequests: 10, keyPrefix: 'return-request' });

  const actorOf = (req: Request): Actor => ({ email: req.adminUser!.email, role: req.adminUser!.role });

  const loadOrder = async (idOrNumber: string): Promise<OrderLite> => {
    const order = await runtime.getOrder(idOrNumber);
    if (!order) throw new ShippingError(404, 'ORDER_NOT_FOUND', 'Order not found.');
    return order;
  };

  const loadOwnOrder = async (req: Request): Promise<OrderLite> => {
    const order = await loadOrder(param(req.params.orderId));
    if (!order.customerId || order.customerId !== req.customerUser!.id) {
      throw new ShippingError(404, 'ORDER_NOT_FOUND', 'Order not found.');
    }
    return order;
  };

  // ------------------------------------------------------------------ public
  const check: RequestHandler = asyncHandler(async (req, res) => {
    const result = await service.checkPincode(param(req.query.pincode));
    res.set('Cache-Control', 'no-store');
    res.status(result.state === 'INVALID' ? 400 : 200).json(result);
  });
  app.get('/api/public/shipping/check', pinRateLimit, check);
  // The older simulated endpoint now answers from the real courier check.
  app.get('/api/shipping/serviceability', pinRateLimit, check);

  app.get(
    '/api/public/sequel/invoice/:file',
    asyncHandler(async (req, res) => {
      const orderId = param(req.params.file).replace(/\.pdf$/i, '');
      if (!verifyInvoiceLink(getJwtSecret(), orderId, req.query.exp, req.query.sig)) {
        res.status(403).json({ error: 'LINK_INVALID_OR_EXPIRED' });
        return;
      }
      const order = await runtime.getOrder(orderId);
      const data = order ? await runtime.buildInvoicePdfData(order) : null;
      if (!data) {
        res.status(404).json({ error: 'INVOICE_NOT_AVAILABLE' });
        return;
      }
      const pdf = await renderInvoicePdf(data);
      res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `inline; filename="${data.invoiceNumber}.pdf"`, 'Cache-Control': 'private, no-store' });
      res.send(pdf);
    })
  );

  // ---------------------------------------------------------------- customer
  app.get(
    '/api/customer/orders/:orderId/shipments',
    requireCustomerAuth,
    asyncHandler(async (req, res) => {
      const order = await loadOwnOrder(req);
      const shipments = await store.listShipmentsForOrder(order.id);
      res.json({ shipments: shipments.filter((s) => s.docketNumber).map(customerShipmentView) });
    })
  );

  app.get(
    '/api/customer/orders/:orderId/returns',
    requireCustomerAuth,
    asyncHandler(async (req, res) => {
      const order = await loadOwnOrder(req);
      const [eligibility, requests] = await Promise.all([service.returnEligibility(order), store.listReturnRequests({ orderId: order.id })]);
      res.json({
        eligible: eligibility.eligible,
        reason: eligibility.reason ?? null,
        deadline: eligibility.deadline ?? null,
        requests: requests.map(customerReturnView),
      });
    })
  );

  app.post(
    '/api/customer/orders/:orderId/returns',
    requireCustomerAuth,
    returnRateLimit,
    asyncHandler(async (req, res) => {
      const parsed = ReturnRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'VALIDATION_ERROR', details: parsed.error.flatten() });
        return;
      }
      const order = await loadOwnOrder(req);
      const created = await service.requestReturn(order, parsed.data.kind, parsed.data.reason, req.customerUser!.email);
      res.status(201).json({ request: customerReturnView(created) });
    })
  );

  // ------------------------------------------------------------------- admin
  app.get(
    '/api/admin/orders/:orderId/shipping',
    requireAuth,
    requirePermission('ORDERS_VIEW'),
    asyncHandler(async (req, res) => {
      const order = await loadOrder(param(req.params.orderId));
      const [shipments, returns, eligibility] = await Promise.all([
        store.listShipmentsForOrder(order.id),
        store.listReturnRequests({ orderId: order.id }),
        service.returnEligibility(order),
      ]);
      res.json({
        enabled: service.enabled,
        environment: service.environment,
        canBook: service.enabled && order.financialStatus === 'PAID' && !['CANCELLED', 'DELIVERED'].includes(order.fulfillmentStatus),
        slots: PICKUP_SLOTS,
        shipments: shipments.map(adminShipmentView),
        returns: returns.map(adminReturnView),
        returnEligibility: eligibility,
      });
    })
  );

  app.post(
    '/api/admin/orders/:orderId/shipping/book',
    requireAuth,
    requirePermission('ORDERS_MANAGE'),
    asyncHandler(async (req, res) => {
      const parsed = BookSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'VALIDATION_ERROR', details: parsed.error.flatten() });
        return;
      }
      const { shipment, labelStored } = await service.bookOutbound(param(req.params.orderId), parsed.data, actorOf(req));
      res.status(201).json({ shipment: adminShipmentView(shipment), labelStored });
    })
  );

  app.post(
    '/api/admin/shipments/:shipmentId/cancel',
    requireAuth,
    requirePermission('ORDERS_MANAGE'),
    asyncHandler(async (req, res) => {
      const parsed = CancelSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'VALIDATION_ERROR', details: parsed.error.flatten() });
        return;
      }
      const shipment = await service.cancel(param(req.params.shipmentId), parsed.data.reason, actorOf(req));
      res.json({ shipment: adminShipmentView(shipment) });
    })
  );

  app.post(
    '/api/admin/shipments/:shipmentId/refresh',
    requireAuth,
    requirePermission('ORDERS_MANAGE'),
    asyncHandler(async (req, res) => {
      res.json({ shipment: adminShipmentView(await service.refresh(param(req.params.shipmentId))) });
    })
  );

  app.get(
    '/api/admin/shipments/:shipmentId/label',
    requireAuth,
    requirePermission('ORDERS_VIEW'),
    asyncHandler(async (req, res) => {
      const shipment = await store.getShipment(param(req.params.shipmentId));
      const pdf = shipment ? await store.getLabel(shipment.id) : null;
      if (!shipment || !pdf) throw new ShippingError(404, 'LABEL_NOT_STORED', 'No label is stored for this shipment.');
      res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `inline; filename="docket-${shipment.docketNumber}.pdf"`, 'Cache-Control': 'private, no-store' });
      res.send(pdf);
    })
  );

  app.get(
    '/api/admin/shipments/:shipmentId/pod',
    requireAuth,
    requirePermission('ORDERS_VIEW'),
    asyncHandler(async (req, res) => {
      const shipment = await store.getShipment(param(req.params.shipmentId));
      const pod = shipment ? await store.getPod(shipment.id) : null;
      if (!shipment || !pod) throw new ShippingError(404, 'POD_NOT_STORED', 'No proof of delivery is stored yet.');
      const ext = /zip/i.test(pod.contentType) ? 'zip' : /pdf/i.test(pod.contentType) ? 'pdf' : 'bin';
      res.set({ 'Content-Type': pod.contentType, 'Content-Disposition': `attachment; filename="pod-${shipment.docketNumber}.${ext}"`, 'Cache-Control': 'private, no-store' });
      res.send(pod.file);
    })
  );

  app.post(
    '/api/admin/shipping/poll',
    requireAuth,
    requirePermission('ORDERS_MANAGE'),
    asyncHandler(async (_req, res) => {
      res.json(await service.pollOnce());
    })
  );

  app.get(
    '/api/admin/returns',
    requireAuth,
    requirePermission('ORDERS_VIEW'),
    asyncHandler(async (req, res) => {
      const status = z.enum(['REQUESTED', 'APPROVED', 'REJECTED', 'PICKUP_BOOKED', 'CLOSED']).safeParse(req.query.status);
      const list = await store.listReturnRequests(status.success ? { status: status.data } : {});
      res.json({ returns: list.map(adminReturnView) });
    })
  );

  app.post(
    '/api/admin/returns/:returnId/decision',
    requireAuth,
    requirePermission('ORDERS_MANAGE'),
    asyncHandler(async (req, res) => {
      const parsed = DecisionSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'VALIDATION_ERROR', details: parsed.error.flatten() });
        return;
      }
      const updated = await service.decideReturn(param(req.params.returnId), parsed.data.decision, parsed.data.note, actorOf(req));
      res.json({ request: adminReturnView(updated) });
    })
  );

  app.post(
    '/api/admin/returns/:returnId/book-pickup',
    requireAuth,
    requirePermission('ORDERS_MANAGE'),
    asyncHandler(async (req, res) => {
      const parsed = BookSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'VALIDATION_ERROR', details: parsed.error.flatten() });
        return;
      }
      const { shipment, labelStored } = await service.bookReturnPickup(param(req.params.returnId), parsed.data, actorOf(req));
      res.status(201).json({ shipment: adminShipmentView(shipment), labelStored });
    })
  );
}

function customerReturnView(r: ReturnRequestRecord) {
  return { id: r.id, kind: r.kind, status: r.status, reason: r.reason, decisionNote: r.status === 'REJECTED' ? r.decisionNote : null, createdAt: r.createdAt };
}

function adminReturnView(r: ReturnRequestRecord) {
  return { ...r };
}
