'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { resolveProductImageUrl } from '@mrs/shared';
import { API_ORIGIN, formatInr } from '../../lib/storefront-data';
import { useStorefront } from '../../components/StorefrontShell';
import { SafeImage } from '../../components/SafeImage';
import { productThumbnailSources } from '../../lib/product-image-sources';
import { CHECKOUT_ENABLED } from '../../lib/commerce-mode';

export default function CartPage() {
  const {
    cart,
    updateCartQty,
    removeFromCart,
    clearCart,
    discountCode,
    discountPercent,
    applyDiscountCode,
    canPurchase,
  } = useStorefront();

  const [couponInput, setCouponInput] = useState(discountCode || '');
  const [couponStatus, setCouponStatus] = useState<string>('');

  const subtotal = cart.reduce((sum, i) => sum + i.unitPriceInr * i.quantity, 0);
  const discountInr = Math.round((subtotal * discountPercent) / 100);
  const finalTotal = Math.max(0, subtotal - discountInr);
  const gstIncluded = Math.round(finalTotal - finalTotal / 1.03);

  return (
    <div style={{ maxWidth: '1280px', margin: '0 auto', padding: '48px clamp(16px, 4vw, 36px) 80px' }}>
      <div style={{ textAlign: 'center', marginBottom: '40px' }}>
        <p className="mrs-section-eyebrow-script" style={{ fontSize: '46px' }}>
          Your selection
        </p>
        <h1 className="mrs-section-heading-serif">SHOPPING BAG</h1>
      </div>

      {cart.length === 0 ? (
        <div style={{ textAlign: 'center', padding: '64px 20px', background: '#FAF7F4' }}>
          <p style={{ fontSize: '16px', color: '#6B5B5B', marginBottom: '24px' }}>
            Your shopping bag is currently empty.
          </p>
          <Link
            href="/collections/all"
            style={{
              display: 'inline-block',
              padding: '14px 36px',
              background: 'var(--mrs-burgundy)',
              color: '#FFFFFF',
              fontSize: '12px',
              letterSpacing: '1.2px',
              textTransform: 'uppercase',
            }}
          >
            Continue Shopping
          </Link>
        </div>
      ) : (
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 320px), 1fr))',
            gap: '44px',
            alignItems: 'start',
          }}
        >
          <div style={{ gridColumn: 'span 1' }}>
            {cart.map((item) => (
              <div
                key={item.id}
                style={{
                  display: 'grid',
                  gridTemplateColumns: '84px 1fr',
                  gap: '16px',
                  padding: '20px 0',
                  borderBottom: '1px solid #E6E0DE',
                  alignItems: 'start',
                }}
              >
                <SafeImage
                  src={resolveProductImageUrl(item.imageUrl, API_ORIGIN)}
                  {...productThumbnailSources(resolveProductImageUrl(item.imageUrl, API_ORIGIN), '84px')}
                  alt={item.title}
                  style={{ width: '84px', height: '105px', objectFit: 'cover', background: '#F6F3F1' }}
                />
                <div>
                  <Link
                    href={`/products/${item.handle}`}
                    style={{
                      fontFamily: 'var(--font-serif)',
                      fontSize: '20px',
                      textTransform: 'uppercase',
                      display: 'block',
                      marginBottom: '6px',
                    }}
                  >
                    {item.title}
                  </Link>
                  <div style={{ fontSize: '12px', color: '#6B5B5B', marginBottom: '10px' }}>
                    SKU: {item.sku} • {item.metalPurity} • {item.metalColor} • Ring Size {item.ringSize}
                  </div>
                  {item.selectionSnapshot && item.selectionSnapshot.length > 0 ? (
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', marginBottom: '10px' }}>
                      {item.selectionSnapshot.map((s) => (
                        <span
                          key={s.groupCode}
                          style={{
                            fontSize: '11px',
                            background: '#FAF7F4',
                            border: '1px solid #E6E0DE',
                            padding: '2px 8px',
                            color: '#4A433E',
                          }}
                        >
                          {s.groupName}: <strong>{s.label}</strong>
                        </span>
                      ))}
                    </div>
                  ) : null}
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '12px' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                      <button
                        type="button"
                        onClick={() => updateCartQty(item.id, item.quantity - 1)}
                        style={{ width: '28px', height: '28px', border: '1px solid #D5CBC8', background: '#fff', cursor: 'pointer' }}
                      >
                        −
                      </button>
                      <span>{item.quantity}</span>
                      <button
                        type="button"
                        onClick={() => updateCartQty(item.id, item.quantity + 1)}
                        style={{ width: '28px', height: '28px', border: '1px solid #D5CBC8', background: '#fff', cursor: 'pointer' }}
                      >
                        +
                      </button>
                      <button
                        type="button"
                        onClick={() => removeFromCart(item.id)}
                        style={{
                          marginLeft: '14px',
                          background: 'none',
                          border: 0,
                          color: 'var(--mrs-burgundy)',
                          fontSize: '12px',
                          cursor: 'pointer',
                          textDecoration: 'underline',
                        }}
                      >
                        Remove
                      </button>
                    </div>
                    <div style={{ fontSize: '16px', fontWeight: 600 }}>
                      {formatInr(item.unitPriceInr * item.quantity)}
                    </div>
                  </div>
                </div>
              </div>
            ))}
          </div>

          <div
            style={{
              background: '#FAF7F4',
              border: '1px solid #E6E0DE',
              padding: '28px',
            }}
          >
            <h2
              style={{
                fontFamily: 'var(--font-serif)',
                fontSize: '24px',
                textTransform: 'uppercase',
                margin: '0 0 18px 0',
              }}
            >
              Order Summary
            </h2>

            <div style={{ marginBottom: '20px' }}>
              <label style={{ display: 'block', fontSize: '12px', marginBottom: '6px' }}>
                Promo / Privilege Code
              </label>
              <div style={{ display: 'flex', gap: '8px' }}>
                <input
                  type="text"
                  value={couponInput}
                  onChange={(e) => setCouponInput(e.target.value)}
                  placeholder="Enter privilege code"
                  style={{ flex: 1, padding: '10px 12px', border: '1px solid #D5CBC8', fontSize: '13px' }}
                />
                <button
                  type="button"
                  onClick={() => {
                    const res = applyDiscountCode(couponInput);
                    setCouponStatus(res.message);
                  }}
                  style={{
                    padding: '10px 18px',
                    background: '#2D2021',
                    color: '#FFFFFF',
                    border: 0,
                    fontSize: '11px',
                    textTransform: 'uppercase',
                    cursor: 'pointer',
                  }}
                >
                  Apply
                </button>
              </div>
              {couponStatus && (
                <div style={{ fontSize: '12px', color: 'var(--mrs-burgundy)', marginTop: '6px' }}>
                  {couponStatus}
                </div>
              )}
            </div>

            <div style={{ display: 'grid', gap: '10px', fontSize: '14px', borderTop: '1px solid #E6E0DE', paddingTop: '16px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                <span>Bag Subtotal</span>
                <span>{formatInr(subtotal)}</span>
              </div>
              {discountInr > 0 && (
                <div style={{ display: 'flex', justifyContent: 'space-between', color: 'var(--mrs-burgundy)' }}>
                  <span>Discount ({discountCode})</span>
                  <span>−{formatInr(discountInr)}</span>
                </div>
              )}
              <div style={{ display: 'flex', justifyContent: 'space-between', color: '#6B5B5B', fontSize: '13px' }}>
                <span>Included 3% GST</span>
                <span>{formatInr(gstIncluded)}</span>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', color: '#6B5B5B', fontSize: '13px' }}>
                <span>Insured Vault Delivery</span>
                <span>FREE</span>
              </div>
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  borderTop: '1px solid #E6E0DE',
                  paddingTop: '12px',
                  fontSize: '18px',
                  fontWeight: 700,
                }}
              >
                <span>Total Payable</span>
                <span style={{ color: 'var(--mrs-burgundy)' }}>{formatInr(finalTotal)}</span>
              </div>
            </div>

            {canPurchase ? (
              <Link
                href="/checkout"
                style={{
                  display: 'block',
                  width: '100%',
                  marginTop: '22px',
                  padding: '15px',
                  background: 'var(--mrs-burgundy)',
                  color: '#FFFFFF',
                  textAlign: 'center',
                  fontSize: '13px',
                  letterSpacing: '1.2px',
                  textTransform: 'uppercase',
                }}
              >
                Proceed To Secure Checkout
              </Link>
            ) : (
              <div style={{ marginTop: '22px' }}>
                <div
                  style={{
                    padding: '12px 14px',
                    background: '#FBF7F4',
                    border: '1px solid #E5D6D2',
                    fontSize: '12px',
                    color: '#5C4A4B',
                    marginBottom: '12px',
                    lineHeight: 1.5,
                  }}
                >
                  Online checkout and automated shipping are currently unavailable. Please enquire with our studio concierge to reserve or order these pieces.
                </div>
                <Link
                  href="/contact"
                  style={{
                    display: 'block',
                    width: '100%',
                    padding: '15px',
                    background: 'var(--mrs-burgundy)',
                    color: '#FFFFFF',
                    textAlign: 'center',
                    fontSize: '13px',
                    letterSpacing: '1.2px',
                    textTransform: 'uppercase',
                  }}
                >
                  Enquire With Studio Concierge
                </Link>
              </div>
            )}

            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: '14px', gap: '12px' }}>
              <Link
                href="/collections/all"
                style={{ fontSize: '12.5px', color: '#2D2021', textDecoration: 'underline' }}
              >
                ← Continue Shopping
              </Link>
              <button
                type="button"
                onClick={() => clearCart()}
                style={{
                  background: 'none',
                  border: 0,
                  color: 'var(--mrs-burgundy)',
                  fontSize: '12.5px',
                  cursor: 'pointer',
                  textDecoration: 'underline',
                }}
              >
                Clear Bag
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

