/**
 * Order status rules shared by the admin API, the customer's My Orders view and emails.
 *
 * Payment and production are tracked separately on the order (financialStatus / fulfillmentStatus); the
 * customer sees one status derived from both:
 *   Pending payment -> Paid -> Confirmed -> In production -> Ready -> Shipped -> Delivered, plus Cancelled / Refunded.
 *
 * Production steps only move forward (steps may be skipped, never reversed), only on a paid order, and Shipped
 * needs a tracking number. Legacy statuses from older data map onto the same ladder.
 */

export const FULFILLMENT_STEPS = ['UNFULFILLED', 'CONFIRMED', 'IN_PRODUCTION', 'READY', 'SHIPPED', 'DELIVERED'] as const;
export type FulfillmentStep = (typeof FULFILLMENT_STEPS)[number];
export type AdminTargetStatus = Exclude<FulfillmentStep, 'UNFULFILLED'> | 'CANCELLED';

const LEGACY_RANK: Record<string, FulfillmentStep> = {
  PROCESSING: 'IN_PRODUCTION',
  IN_TRANSIT: 'SHIPPED',
  FULFILLED: 'DELIVERED',
  PENDING: 'UNFULFILLED',
};

const TERMINAL = new Set(['CANCELLED', 'DELIVERED', 'FULFILLED', 'RETURNED']);
const PAID_STATES = new Set(['PAID', 'PARTIALLY_REFUNDED']);

export function fulfillmentRank(status: string): number {
  const step = (FULFILLMENT_STEPS as readonly string[]).includes(status) ? status : LEGACY_RANK[status];
  return step ? FULFILLMENT_STEPS.indexOf(step as FulfillmentStep) : 0;
}

export interface OrderStatusInput {
  financialStatus: string;
  fulfillmentStatus: string;
}

/** Statuses an admin may move this order to next. */
export function allowedNextStatuses(order: OrderStatusInput): AdminTargetStatus[] {
  if (TERMINAL.has(order.fulfillmentStatus) || order.financialStatus === 'REFUNDED') return [];
  const rank = fulfillmentRank(order.fulfillmentStatus);
  const cancellable: AdminTargetStatus[] = rank < fulfillmentRank('SHIPPED') ? ['CANCELLED'] : [];
  if (!PAID_STATES.has(order.financialStatus)) return cancellable;
  const forward = FULFILLMENT_STEPS.slice(rank + 1) as AdminTargetStatus[];
  return [...forward, ...cancellable];
}

export type TransitionCheck = { ok: true } | { ok: false; code: string; message: string };

export function checkTransition(
  order: OrderStatusInput,
  target: AdminTargetStatus,
  trackingNumber: string | undefined
): TransitionCheck {
  if (TERMINAL.has(order.fulfillmentStatus)) {
    return { ok: false, code: 'INVALID_STATE_TRANSITION', message: `A ${order.fulfillmentStatus.toLowerCase()} order cannot change status.` };
  }
  const allowed = allowedNextStatuses(order);
  if (!allowed.includes(target)) {
    if (!PAID_STATES.has(order.financialStatus) && target !== 'CANCELLED') {
      return { ok: false, code: 'ORDER_NOT_PAID', message: 'Production steps can only be set once the payment is captured.' };
    }
    return {
      ok: false,
      code: 'INVALID_STATE_TRANSITION',
      message: `Cannot move from ${order.fulfillmentStatus} to ${target}. Allowed: ${allowed.join(', ') || 'none'}.`,
    };
  }
  if (target === 'SHIPPED' && !trackingNumber?.trim()) {
    return { ok: false, code: 'TRACKING_NUMBER_REQUIRED', message: 'Enter the tracking number to mark the order as shipped.' };
  }
  return { ok: true };
}

export type CustomerOrderStatus =
  | 'Pending payment'
  | 'Payment failed'
  | 'Paid'
  | 'Confirmed'
  | 'In production'
  | 'Ready'
  | 'Shipped'
  | 'Delivered'
  | 'Cancelled'
  | 'Refunded'
  | 'Partially refunded';

/** The single status a customer (and the admin list) sees for an order. */
export function customerOrderStatus(order: OrderStatusInput): CustomerOrderStatus {
  if (order.financialStatus === 'REFUNDED') return 'Refunded';
  if (order.fulfillmentStatus === 'CANCELLED') return 'Cancelled';
  if (order.financialStatus === 'FAILED') return 'Payment failed';
  if (!PAID_STATES.has(order.financialStatus)) return 'Pending payment';
  const label: Record<FulfillmentStep, CustomerOrderStatus> = {
    UNFULFILLED: 'Paid',
    CONFIRMED: 'Confirmed',
    IN_PRODUCTION: 'In production',
    READY: 'Ready',
    SHIPPED: 'Shipped',
    DELIVERED: 'Delivered',
  };
  const step = FULFILLMENT_STEPS[fulfillmentRank(order.fulfillmentStatus)] ?? 'UNFULFILLED';
  const base = label[step];
  return order.financialStatus === 'PARTIALLY_REFUNDED' && base === 'Paid' ? 'Partially refunded' : base;
}
