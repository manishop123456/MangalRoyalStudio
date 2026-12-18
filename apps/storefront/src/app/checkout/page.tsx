'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { PAN_REQUIRED_FROM_INR } from '@mrs/shared';
import { API_BASE_URL, formatInr, storefrontFetch } from '../../lib/storefront-data';
import { validateCheckoutInput } from '../../lib/storefront-helpers';
import { useStorefront } from '../../components/StorefrontShell';
import { friendlyApiError, hasCustomerSessionHint } from '../../lib/customer-messages';
import { CHECKOUT_ENABLED } from '../../lib/commerce-mode';
import { GoogleSignInButton } from '../../components/GoogleSignInButton';
import { DeliveryMessage } from '../../components/shipping/DeliveryCheck';
import { ADDRESS_LINE_MAX, FREE_SHIPPING_TEXT, fetchDeliveryCheck, type DeliveryCheckResult } from '../../lib/delivery-check';

/** Same shape the API checks (Income Tax PAN): 5 letters, 4 digits, 1 letter. */
const PAN_PATTERN = /^[A-Z]{5}[0-9]{4}[A-Z]$/;

declare global {
  interface Window {
    Razorpay?: new (options: Record<string, unknown>) => {
      open: () => void;
      on?: (event: string, handler: (response: { error?: { description?: string; reason?: string } }) => void) => void;
    };
  }
}

type CheckoutPaymentState =
  | 'PREPARING'
  | 'OPENING_CHECKOUT'
  | 'PROCESSING'
  | 'SUCCESS'
  | 'FAILED'
  | 'CANCELLED'
  | 'PENDING_VERIFICATION';

async function loadRazorpayCheckout(): Promise<boolean> {
  if (window.Razorpay) return true;
  return new Promise((resolve) => {
    const script = document.createElement('script');
    script.src = 'https://checkout.razorpay.com/v1/checkout.js';
    script.onload = () => resolve(Boolean(window.Razorpay));
    script.onerror = () => resolve(false);
    document.body.appendChild(script);
  });
}

export default function CheckoutPage() {
  const { cart, discountCode, discountPercent, clearCart, customer, canPurchase } = useStorefront();

  const [fullName, setFullName] = useState(customer ? `${customer.firstName} ${customer.lastName}` : '');
  const [email, setEmail] = useState(customer?.email || '');
  const [phone, setPhone] = useState(customer?.phone || '');
  const [line1, setLine1] = useState('');
  const [line2, setLine2] = useState('');
  const [delivery, setDelivery] = useState<DeliveryCheckResult | null>(null);
  const [deliveryBusy, setDeliveryBusy] = useState(false);
  const [city, setCity] = useState(customer?.city || '');
  const [stateName, setStateName] = useState(customer?.state || '');
  const [pincode, setPincode] = useState('');
  // Courier serviceability + delivery date, checked as soon as the PIN code is complete.
  useEffect(() => {
    const pin = pincode.trim();
    if (!/^[1-9][0-9]{5}$/.test(pin)) {
      setDelivery(null);
      return;
    }
    let cancelled = false;
    setDeliveryBusy(true);
    fetchDeliveryCheck(pin).then((result) => {
      if (!cancelled) {
        setDelivery(result);
        setDeliveryBusy(false);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [pincode]);
  // Razorpay is the only online payment method; studio payments are arranged by enquiry, not through checkout.
  const paymentMethod = 'RAZORPAY' as const;
  const [pan, setPan] = useState('');
  const [serverAskedForPan, setServerAskedForPan] = useState(false);
  const [sessionPending, setSessionPending] = useState(true);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');
  const [createdOrder, setCreatedOrder] = useState<{
    id: string;
    orderNumber: string;
    totalPriceInr: string;
    placedAt: string;
    paymentMethod: 'RAZORPAY' | 'COD_STUDIO_PICKUP';
    orderAccessToken?: string;
    razorpayOrder: { id: string; amountPaise: number; currency: string; keyId: string } | null;
  } | null>(null);
  const [paymentState, setPaymentState] = useState<CheckoutPaymentState>('PENDING_VERIFICATION');
  const [idempotencyKey] = useState<string | undefined>(() =>
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : undefined
  );

  const subtotal = cart.reduce((sum, i) => sum + i.unitPriceInr * i.quantity, 0);
  const discountInr = Math.round((subtotal * discountPercent) / 100);
  const finalTotal = Math.max(0, subtotal - discountInr);
  // PAN is required by law for jewellery purchases of Rs 2,00,000 or more. The API decides on its own recalculated
  // total; this only shows the field early. A PAN already saved on the account is reused.
  const panNeeded = (finalTotal >= PAN_REQUIRED_FROM_INR || serverAskedForPan) && !customer?.panOnFile;

  // The customer session loads asynchronously; fill the form once it arrives and stop showing "loading".
  useEffect(() => {
    if (customer) {
      setFullName((v) => v || `${customer.firstName} ${customer.lastName}`.trim());
      setEmail(customer.email);
      setPhone((v) => v || customer.phone || '');
      setCity((v) => v || customer.city || '');
      setStateName((v) => v || customer.state || '');
      setSessionPending(false);
      return;
    }
    if (!hasCustomerSessionHint()) {
      setSessionPending(false);
      return;
    }
    const timer = window.setTimeout(() => setSessionPending(false), 4000);
    return () => window.clearTimeout(timer);
  }, [customer]);

  const openRazorpay = async (order: NonNullable<typeof createdOrder>) => {
    if (!order.razorpayOrder) {
      setPaymentState('PENDING_VERIFICATION');
      setErrorMessage('Online payment is unavailable for this order. Its payment remains pending.');
      return;
    }
    setPaymentState('OPENING_CHECKOUT');
    setErrorMessage('');
    const loaded = await loadRazorpayCheckout();
    if (!loaded || !window.Razorpay) {
      setPaymentState('FAILED');
      setErrorMessage('Razorpay Checkout could not be loaded. Your order remains pending; retry payment when available.');
      return;
    }
    const checkout = new window.Razorpay({
      key: order.razorpayOrder.keyId,
      order_id: order.razorpayOrder.id,
      amount: order.razorpayOrder.amountPaise,
      currency: order.razorpayOrder.currency,
      name: 'Mangal Royal Studio',
      description: `Order ${order.orderNumber}`,
      notes: {
        internal_order_id: order.id,
        order_number: order.orderNumber,
      },
      prefill: { name: fullName, email, contact: phone },
      handler: async (result: { razorpay_order_id: string; razorpay_payment_id: string; razorpay_signature: string }) => {
        setPaymentState('PROCESSING');
        try {
          const verifyRes = await storefrontFetch(`${API_BASE_URL}/payments/razorpay/verify`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              ...(order.orderAccessToken ? { 'x-order-access-token': order.orderAccessToken } : {}),
            },
            body: JSON.stringify({
              orderId: order.id,
              razorpayOrderId: result.razorpay_order_id,
              razorpayPaymentId: result.razorpay_payment_id,
              razorpaySignature: result.razorpay_signature,
              orderAccessToken: order.orderAccessToken,
            }),
          });
          const verified = await verifyRes.json();
          if (!verifyRes.ok || verified.verified !== true) {
            setPaymentState(verifyRes.status === 409 && verified.error === 'PAYMENT_NOT_CAPTURED' ? 'PENDING_VERIFICATION' : 'FAILED');
            setErrorMessage(verified.message || 'Payment could not be verified. The order remains pending.');
            return;
          }
          setPaymentState('SUCCESS');
          clearCart();
          setErrorMessage('');
        } catch {
          setPaymentState('PENDING_VERIFICATION');
          setErrorMessage('Payment status could not be confirmed yet. The order remains pending verification.');
        }
      },
      modal: {
        ondismiss: () => {
          setPaymentState((prev) => (prev === 'SUCCESS' || prev === 'PROCESSING' ? prev : 'CANCELLED'));
        },
      },
    });
    if (typeof checkout.on === 'function') {
      checkout.on('payment.failed', (resp) => {
        setPaymentState('FAILED');
        setErrorMessage(
          resp?.error?.description || 'Payment failed in Razorpay Checkout. Your order remains pending and you can retry.'
        );
      });
    }
    checkout.open();
  };

  const handleRetryPayment = async () => {
    if (!createdOrder) return;
    setPaymentState('PREPARING');
    setErrorMessage('');
    try {
      const retryRes = await storefrontFetch(
        `${API_BASE_URL}/checkout/orders/${encodeURIComponent(createdOrder.id)}/razorpay-order`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(createdOrder.orderAccessToken
              ? { 'x-order-access-token': createdOrder.orderAccessToken }
              : {}),
          },
          body: JSON.stringify({ orderAccessToken: createdOrder.orderAccessToken }),
        }
      );
      const retryData = await retryRes.json();
      if (!retryRes.ok || !retryData.razorpayOrder) {
        setPaymentState('FAILED');
        setErrorMessage(retryData.message || 'Unable to start a new payment attempt. Please try again.');
        return;
      }
      const refreshedOrder = {
        ...createdOrder,
        razorpayOrder: retryData.razorpayOrder,
      };
      setCreatedOrder(refreshedOrder);
      await openRazorpay(refreshedOrder);
    } catch {
      setPaymentState('FAILED');
      setErrorMessage('Unable to reach payment service for retry. Your order remains pending.');
    }
  };

  const handlePlaceOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage('');

    const validation = validateCheckoutInput({
      fullName,
      email,
      phone,
      line1,
      line2,
      city,
      stateName,
      pincode,
      itemCount: cart.length,
    });
    if (!validation.ok) {
      setErrorMessage(validation.message);
      return;
    }
    if (delivery?.state === 'NOT_SERVICEABLE') {
      setErrorMessage('Not serviceable — contact us on WhatsApp');
      return;
    }
    const normalisedPan = pan.replace(/\s+/g, '').toUpperCase();
    if (panNeeded && !PAN_PATTERN.test(normalisedPan)) {
      setErrorMessage(`Please enter a valid PAN (for example ABCDE1234F). PAN is required for purchases of ${formatInr(PAN_REQUIRED_FROM_INR)} or more.`);
      return;
    }

    setIsSubmitting(true);

    try {
      // Revalidate live product availability against backend before order creation
      const catalogRes = await fetch(`${API_BASE_URL}/products`);
      if (catalogRes.ok) {
        const catalogData = await catalogRes.json().catch(() => null);
        const liveProducts = Array.isArray(catalogData?.products) ? catalogData.products : [];
        for (const item of cart) {
          const match = liveProducts.find((p: any) => p.sku === item.sku);
          if (!match) {
            setErrorMessage(`${item.title} (${item.sku}) is no longer available.`);
            return;
          }
          if (typeof match.inventoryQuantity === 'number' && match.inventoryQuantity < item.quantity) {
            setErrorMessage(
              `Insufficient stock for ${item.title}: requested ${item.quantity}, available ${match.inventoryQuantity}.`
            );
            return;
          }
          if (item.selections && Object.keys(item.selections).length > 0) {
            const quoteRes = await fetch(`${API_BASE_URL}/public/customization/quote`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                sku: item.sku,
                selections: item.selections,
                quantity: item.quantity,
              }),
            });
            if (!quoteRes.ok) {
              const qErr = await quoteRes.json().catch(() => ({}));
              setErrorMessage(
                friendlyApiError(quoteRes.status, qErr, `The custom options for ${item.title} could not be confirmed. Please contact our studio.`)
              );
              return;
            }
          }
        }
      }

      const headers: Record<string, string> = { 'Content-Type': 'application/json' };

      const createRes = await storefrontFetch(`${API_BASE_URL}/checkout/create-order`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          customerEmail: email,
          customerName: fullName,
          customerPhone: phone,
          shippingAddress: {
            line1,
            ...(line2.trim() ? { line2: line2.trim() } : {}),
            city,
            state: stateName,
            pincode,
          },
          items: cart.map((i) => ({
            sku: i.sku,
            quantity: i.quantity,
            metalPurity: i.metalPurity,
            metalColor: i.metalColor,
            ringSize: i.ringSize,
            selections: i.selections,
            customerDesignId: i.customerDesignId,
          })),
          discountCode: discountCode || undefined,
          paymentMethod,
          idempotencyKey,
          ...(panNeeded ? { pan: normalisedPan } : {}),
        }),
      });

      const data = await createRes.json();
      if (createRes.status === 422 && data.error === 'PAN_REQUIRED') {
        setServerAskedForPan(true);
        setErrorMessage(`PAN is required for purchases of ${formatInr(PAN_REQUIRED_FROM_INR)} or more. Please enter your PAN below and place the order again.`);
        return;
      }
      if (!createRes.ok || !data.order?.id || !['PENDING', 'PAID'].includes(data.paymentStatus)) {
        setErrorMessage(friendlyApiError(createRes.status, data, 'We could not create your order. Your cart has been kept unchanged.'));
        return;
      }
      if (data.orderAccessToken) {
        try {
          sessionStorage.setItem(`mrs_order_token_${data.order.id}`, data.orderAccessToken);
          sessionStorage.setItem(`mrs_order_token_${data.order.orderNumber}`, data.orderAccessToken);
        } catch {
          // Order remains available in this screen; only guest self-service lookup is unavailable.
        }
      }
      const order = {
        id: data.order.id as string,
        orderNumber: data.order.orderNumber as string,
        totalPriceInr: data.order.totalPriceInr as string,
        placedAt: data.order.placedAt as string,
        paymentMethod,
        orderAccessToken: data.orderAccessToken as string | undefined,
        razorpayOrder: data.razorpayOrder || null,
      };
      setCreatedOrder(order);
      if (data.paymentStatus === 'PAID') {
        setPaymentState('SUCCESS');
        clearCart();
      } else if (paymentMethod === 'RAZORPAY') {
        await openRazorpay(order);
      } else {
        setPaymentState('PENDING_VERIFICATION');
        clearCart();
      }
    } catch {
      setErrorMessage('The checkout service is unavailable. No confirmation was created and your cart is unchanged.');
    } finally {
      setIsSubmitting(false);
    }
  };

  // Checkout always needs an account, so every order appears in My Orders.
  if (!customer && !createdOrder) {
    if (sessionPending) {
      return <div style={{ maxWidth: '520px', margin: '0 auto', padding: '72px 24px', textAlign: 'center', color: '#6B5B5B' }}>Loading your account…</div>;
    }
    return (
      <div style={{ maxWidth: '460px', margin: '0 auto', padding: '64px 24px 80px' }} data-testid="checkout-signin">
        <div style={{ textAlign: 'center', marginBottom: '24px' }}>
          <h1 className="mrs-section-heading-serif" style={{ fontSize: '28px', marginBottom: '10px' }}>
            SIGN IN TO CHECK OUT
          </h1>
          <p style={{ fontSize: '14px', color: '#6B5B5B', lineHeight: 1.6 }}>
            Your order, invoice and delivery updates are kept in your account.
          </p>
        </div>
        <div style={{ display: 'grid', gap: '14px' }}>
          <GoogleSignInButton returnTo="/checkout" />
          <Link href="/account/login?next=%2Fcheckout" style={{ padding: '14px', background: 'var(--mrs-burgundy)', color: '#FFFFFF', textAlign: 'center', fontSize: '12px', letterSpacing: '1.2px', textTransform: 'uppercase' }}>
            Sign in with email
          </Link>
          <Link href="/account/register?next=%2Fcheckout" style={{ padding: '14px', border: '1px solid var(--mrs-burgundy)', color: 'var(--mrs-burgundy)', textAlign: 'center', fontSize: '12px', letterSpacing: '1.2px', textTransform: 'uppercase' }}>
            Create an account
          </Link>
        </div>
      </div>
    );
  }

  // Public checkout (CHECKOUT_ENABLED) or, while checkout runs in test mode, signed-in testers only.
  const onlineCheckoutEnabled = CHECKOUT_ENABLED || canPurchase;

  if (!onlineCheckoutEnabled) {
    return (
      <div style={{ maxWidth: '820px', margin: '0 auto', padding: '72px 24px' }}>
        <div
          style={{
            background: '#FFFFFF',
            border: '1px solid #E6E0DE',
            padding: '44px 36px',
            textAlign: 'center',
          }}
        >
          <p className="mrs-section-eyebrow-script" style={{ fontSize: '42px', marginBottom: '4px' }}>
            Studio Concierge
          </p>
          <h1 className="mrs-section-heading-serif" style={{ fontSize: '30px', marginBottom: '14px' }}>
            ONLINE CHECKOUT CURRENTLY UNAVAILABLE
          </h1>
          <p style={{ fontSize: '14px', color: '#6B5B5B', lineHeight: 1.7, maxWidth: '580px', margin: '0 auto 24px' }}>
            Mangal Royal Studio is currently operating in Catalogue &amp; Studio Enquiry mode. Online payment processing and automated shipping are disabled. Please contact our studio concierge to reserve selected pieces, confirm bespoke specifications, or arrange a private viewing.
          </p>
          <div style={{ display: 'flex', justifyContent: 'center', gap: '14px', flexWrap: 'wrap' }}>
            <Link
              href="/contact"
              style={{
                padding: '14px 32px',
                background: 'var(--mrs-burgundy)',
                color: '#FFFFFF',
                fontSize: '12px',
                letterSpacing: '1.2px',
                textTransform: 'uppercase',
              }}
            >
              Enquire With Our Studio
            </Link>
            <Link
              href="/collections/all"
              style={{
                padding: '14px 32px',
                border: '1px solid var(--mrs-burgundy)',
                color: 'var(--mrs-burgundy)',
                fontSize: '12px',
                letterSpacing: '1.2px',
                textTransform: 'uppercase',
              }}
            >
              Browse Catalogue
            </Link>
          </div>
        </div>
      </div>
    );
  }

  if (createdOrder) {
    const headingByState: Record<CheckoutPaymentState, string> = {
      PREPARING: 'PREPARING PAYMENT',
      OPENING_CHECKOUT: 'OPENING RAZORPAY CHECKOUT',
      PROCESSING: 'VERIFYING PAYMENT CAPTURE',
      SUCCESS: 'PAYMENT SUCCESSFUL',
      FAILED: 'PAYMENT FAILED — ORDER PENDING',
      CANCELLED: 'PAYMENT CANCELLED — ORDER PENDING',
      PENDING_VERIFICATION: 'ORDER CREATED — PAYMENT PENDING',
    };
    const subtitleByState: Record<CheckoutPaymentState, string> = {
      PREPARING: 'Preparing a fresh Razorpay Test Mode payment session for your pending order...',
      OPENING_CHECKOUT: 'Opening Razorpay Standard Checkout. Please complete payment in the modal.',
      PROCESSING: 'Verifying Razorpay signature and server-side capture status. Please wait...',
      SUCCESS: 'Razorpay has confirmed captured payment for this order.',
      FAILED: 'Your payment attempt failed, but your order is safely saved as pending. You can retry payment below.',
      CANCELLED: 'You closed the Razorpay Checkout modal before completing payment. Your order remains pending and you can retry below.',
      PENDING_VERIFICATION: 'Your order is recorded, but payment has not been confirmed. Dispatch will not begin until payment is verified.',
    };
    const statusLabelByState: Record<CheckoutPaymentState, string> = {
      PREPARING: 'Preparing payment session',
      OPENING_CHECKOUT: 'Awaiting checkout completion',
      PROCESSING: 'Verifying signature & capture',
      SUCCESS: 'Captured and verified',
      FAILED: 'Failed — pending retry',
      CANCELLED: 'Cancelled — pending retry',
      PENDING_VERIFICATION: 'Pending verification',
    };

    return (
      <div style={{ maxWidth: '820px', margin: '0 auto', padding: '64px 24px' }}>
        <div
          style={{
            background: '#FBE8DB',
            border: '1px solid #E7D1C4',
            padding: '44px 36px',
            textAlign: 'center',
          }}
        >
          <p className="mrs-section-eyebrow-script" style={{ fontSize: '48px' }}>
            Thank you
          </p>
          <h1 className="mrs-section-heading-serif" style={{ fontSize: '34px', marginBottom: '12px' }}>
            {headingByState[paymentState]} — #{createdOrder.orderNumber}
          </h1>
          <p style={{ fontSize: '14px', color: '#3E3E3E', marginBottom: '24px' }}>
            {subtitleByState[paymentState]}
          </p>

          <div
            style={{
              background: '#FFFFFF',
              padding: '24px',
              textAlign: 'left',
              marginBottom: '28px',
              border: '1px solid #E6E0DE',
              fontSize: '13px',
            }}
          >
            <div style={{ fontWeight: 600, marginBottom: '8px', textTransform: 'uppercase' }}>
              Order Summary
            </div>
            <div>Customer: {fullName} ({email})</div>
            <div>Delivery Address: {line1}, {city}, {stateName} — {pincode}</div>
            <div>Payment Status: {statusLabelByState[paymentState]}</div>
            <div style={{ marginTop: '8px', fontSize: '16px', fontWeight: 700, color: 'var(--mrs-burgundy)' }}>
              {paymentState === 'SUCCESS' ? 'Total Paid' : 'Order Total'}: {formatInr(createdOrder.totalPriceInr)}
            </div>
          </div>

          <div style={{ display: 'flex', justifyContent: 'center', gap: '16px', flexWrap: 'wrap' }}>
            <Link
              href="/account"
              style={{
                padding: '13px 28px',
                background: 'var(--mrs-burgundy)',
                color: '#FFFFFF',
                fontSize: '12px',
                letterSpacing: '1.2px',
                textTransform: 'uppercase',
              }}
            >
              View in My Orders
            </Link>
            <Link
              href="/collections/all"
              style={{
                padding: '13px 28px',
                border: '1px solid var(--mrs-burgundy)',
                color: 'var(--mrs-burgundy)',
                fontSize: '12px',
                letterSpacing: '1.2px',
                textTransform: 'uppercase',
              }}
            >
              Continue Shopping
            </Link>
          </div>
          {errorMessage ? <div role="alert" style={{ color: 'var(--mrs-error)', marginTop: 18 }}>{errorMessage}</div> : null}
          {createdOrder.paymentMethod === 'RAZORPAY' && paymentState !== 'SUCCESS' && paymentState !== 'PROCESSING' ? (
            <button
              type="button"
              onClick={handleRetryPayment}
              disabled={paymentState === 'PREPARING' || paymentState === 'OPENING_CHECKOUT'}
              style={{ marginTop: 18, padding: '12px 24px', background: 'var(--mrs-burgundy)', color: '#FFFFFF', border: 0, cursor: 'pointer' }}
            >
              {paymentState === 'PREPARING' ? 'Preparing Retry...' : 'Retry Payment'}
            </button>
          ) : null}
        </div>
      </div>
    );
  }

  return (
    <div style={{ maxWidth: '1200px', margin: '0 auto', padding: '48px clamp(16px, 4vw, 32px) 80px' }}>
      <h1 className="mrs-section-heading-serif" style={{ marginBottom: '32px', textAlign: 'center' }}>
        SECURE INSURED CHECKOUT
      </h1>

      <form
        onSubmit={handlePlaceOrder}
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 340px), 1fr))',
          gap: '44px',
          alignItems: 'start',
        }}
      >
        <div style={{ display: 'grid', gap: '16px' }}>
          <h2 style={{ fontFamily: 'var(--font-serif)', fontSize: '22px', margin: 0 }}>
            1. Insured Delivery Recipient Details
          </h2>
          {errorMessage && (
            <div role="alert" style={{ padding: '12px', background: '#FEE2E2', color: 'var(--mrs-error)', fontSize: '13px' }}>{errorMessage}</div>
          )}
          <input
            type="text"
            required
            value={fullName}
            onChange={(e) => setFullName(e.target.value)}
            placeholder="Full Name (as on Government ID for Insured Delivery)"
            style={{ padding: '12px', border: '1px solid #D5CBC8' }}
          />
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
            <input
              type="email"
              required
              readOnly
              value={email}
              aria-label="Account email"
              title="Orders are placed on your signed-in account"
              placeholder="Email Address"
              style={{ padding: '12px', border: '1px solid #D5CBC8', background: '#F6F2F0' }}
            />
            <input
              type="tel"
              required
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              placeholder="Mobile Number (for OTP Delivery)"
              style={{ padding: '12px', border: '1px solid #D5CBC8' }}
            />
          </div>
          <input
            type="text"
            required
            value={line1}
            onChange={(e) => setLine1(e.target.value)}
            maxLength={ADDRESS_LINE_MAX}
            aria-describedby="line1-count"
            placeholder="Address line 1 — street / flat / building"
            style={{ padding: '12px', border: '1px solid #D5CBC8' }}
          />
          <input
            type="text"
            value={line2}
            onChange={(e) => setLine2(e.target.value)}
            maxLength={ADDRESS_LINE_MAX}
            placeholder="Address line 2 — area / landmark (optional)"
            style={{ padding: '12px', border: '1px solid #D5CBC8' }}
          />
          <span id="line1-count" style={{ fontSize: '11px', color: '#6B5B5B', marginTop: '-6px' }}>
            Each address line can be up to {ADDRESS_LINE_MAX} characters ({line1.length}/{ADDRESS_LINE_MAX} used on line 1).
          </span>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '12px' }}>
            <input
              type="text"
              required
              value={city}
              onChange={(e) => setCity(e.target.value)}
              placeholder="City"
              style={{ padding: '12px', border: '1px solid #D5CBC8' }}
            />
            <input
              type="text"
              required
              value={stateName}
              onChange={(e) => setStateName(e.target.value)}
              placeholder="State"
              style={{ padding: '12px', border: '1px solid #D5CBC8' }}
            />
            <input
              type="text"
              required
              maxLength={6}
              value={pincode}
              inputMode="numeric"
              autoComplete="postal-code"
              onChange={(e) => setPincode(e.target.value.replace(/\D/g, ''))}
              placeholder="PIN Code"
              style={{ padding: '12px', border: '1px solid #D5CBC8' }}
            />
          </div>
          <div data-testid="checkout-delivery" style={{ minHeight: '20px' }}>
            {deliveryBusy ? <span style={{ fontSize: '13px', color: '#6B5B5B' }}>Checking delivery…</span> : <DeliveryMessage result={delivery} />}
          </div>

          <h2 style={{ fontFamily: 'var(--font-serif)', fontSize: '22px', margin: '16px 0 0' }}>
            2. Payment Method
          </h2>
          {panNeeded ? (
            <div style={{ display: 'grid', gap: '6px' }} data-testid="pan-field">
              <label htmlFor="checkout-pan" style={{ fontSize: '13px', fontWeight: 600 }}>
                PAN (required for purchases of {formatInr(PAN_REQUIRED_FROM_INR)} or more)
              </label>
              <input
                id="checkout-pan"
                required
                value={pan}
                onChange={(e) => setPan(e.target.value.toUpperCase())}
                placeholder="ABCDE1234F"
                maxLength={10}
                autoComplete="off"
                style={{ padding: '12px', border: '1px solid #D5CBC8', letterSpacing: '2px' }}
              />
              <span style={{ fontSize: '11px', color: '#6B5B5B' }}>
                Stored encrypted on your account and shown on your invoice only as XXXXXX and the last 4 characters.
              </span>
            </div>
          ) : null}
          {customer?.panOnFile && finalTotal >= PAN_REQUIRED_FROM_INR ? (
            <div style={{ fontSize: '12px', color: '#6B5B5B' }}>The PAN saved on your account will be used for this order.</div>
          ) : null}

          <label
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '10px',
              padding: '14px',
              border: '1.5px solid var(--mrs-burgundy)',
              background: '#FBE8DB',
            }}
          >
            <input type="radio" checked readOnly />
            <div>
              <div style={{ fontWeight: 600, fontSize: '13px' }}>
                Razorpay Secure Payment (UPI, Credit/Debit Cards, NetBanking, No-Cost EMI)
              </div>
              <div style={{ fontSize: '11px', color: '#6B5B5B' }}>
                Payment is confirmed only after server-side capture verification
              </div>
            </div>
          </label>

          {(customer?.checkoutMode === 'TEST_TESTERS_ONLY' || customer?.checkoutMode === 'TEST_OPEN_DEMO') && !CHECKOUT_ENABLED ? (
            <div data-testid="test-mode-note" style={{ padding: '10px 12px', background: '#FFF8E6', border: '1px solid #E8D29A', fontSize: '12px', color: '#5C4A1E' }}>
              Test mode: payments use Razorpay test cards and UPI only; no real money is charged.
            </div>
          ) : null}
        </div>

        <div style={{ background: '#FAF7F4', border: '1px solid #E6E0DE', padding: '28px' }}>
          <h2 style={{ fontFamily: 'var(--font-serif)', fontSize: '22px', margin: '0 0 16px 0' }}>
            Purchase-Time Price Summary
          </h2>
          {cart.map((item) => (
            <div
              key={item.id}
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                fontSize: '13px',
                padding: '8px 0',
                borderBottom: '1px solid #E6E0DE',
              }}
            >
              <span>
                {item.title} ({item.metalPurity}) × {item.quantity}
              </span>
              <strong>{formatInr(item.unitPriceInr * item.quantity)}</strong>
            </div>
          ))}
          <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: '14px', fontSize: '14px' }}>
            <span>Subtotal</span>
            <span>{formatInr(subtotal)}</span>
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: '6px', fontSize: '14px' }} data-testid="shipping-line">
            <span>Shipping</span>
            <span>{FREE_SHIPPING_TEXT}</span>
          </div>
          {discountInr > 0 && (
            <div style={{ display: 'flex', justifyContent: 'space-between', color: 'var(--mrs-burgundy)', fontSize: '14px', marginTop: '6px' }}>
              <span>Privilege Discount ({discountCode})</span>
              <span>−{formatInr(discountInr)}</span>
            </div>
          )}
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              marginTop: '14px',
              paddingTop: '14px',
              borderTop: '1px solid #E6E0DE',
              fontSize: '18px',
              fontWeight: 700,
            }}
          >
            <span>Total Payable (INR)</span>
            <span style={{ color: 'var(--mrs-burgundy)' }}>{formatInr(finalTotal)}</span>
          </div>

          <button
            type="submit"
            disabled={isSubmitting || cart.length === 0 || delivery?.state === 'NOT_SERVICEABLE'}
            style={{
              width: '100%',
              marginTop: '22px',
              padding: '15px',
              background: 'var(--mrs-burgundy)',
              color: '#FFFFFF',
              border: 0,
              fontSize: '13px',
              letterSpacing: '1.2px',
              textTransform: 'uppercase',
              cursor: 'pointer',
            }}
          >
            {isSubmitting ? 'Verifying & Locking Price Snapshot...' : `Pay & Place Order — ${formatInr(finalTotal)}`}
          </button>
        </div>
      </form>
    </div>
  );
}

