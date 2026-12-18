'use client';

import React, { useState } from 'react';
import { fetchDeliveryCheck, deliveryWhatsappMessage, FREE_SHIPPING_TEXT, type DeliveryCheckResult } from '../../lib/delivery-check';
import { whatsappHref } from '../../lib/site-links';

/**
 * "Check delivery" box for the product page: PIN code -> courier serviceability + estimated delivery date.
 * Shows "Delivered by <date>" or "Not serviceable — contact us on WhatsApp".
 */
export function DeliveryCheck({ idPrefix = 'pdp' }: { idPrefix?: string }) {
  const [pincode, setPincode] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<DeliveryCheckResult | null>(null);

  const run = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setResult(await fetchDeliveryCheck(pincode));
    setBusy(false);
  };

  return (
    <form className="pdp-delivery" onSubmit={run} data-testid="delivery-check">
      <label htmlFor={`${idPrefix}-pincode`} className="pdp__label">
        Check delivery
      </label>
      <div className="pdp-delivery__row">
        <input
          id={`${idPrefix}-pincode`}
          type="text"
          inputMode="numeric"
          autoComplete="postal-code"
          maxLength={6}
          value={pincode}
          onChange={(e) => {
            setPincode(e.target.value.replace(/\D/g, ''));
            setResult(null);
          }}
          placeholder="Enter 6-digit PIN code"
          className="pdp-delivery__input"
        />
        <button type="submit" className="pdp-delivery__btn" disabled={busy}>
          {busy ? 'Checking…' : 'Check'}
        </button>
      </div>
      <DeliveryMessage result={result} fallback={`${FREE_SHIPPING_TEXT} · secure, tracked delivery across India.`} />
    </form>
  );
}

export function DeliveryMessage({ result, fallback }: { result: DeliveryCheckResult | null; fallback?: string }) {
  if (!result) {
    return fallback ? (
      <p className="pdp-delivery__msg" aria-live="polite">
        {fallback}
      </p>
    ) : null;
  }
  if (result.state === 'NOT_SERVICEABLE') {
    return (
      <p className="pdp-delivery__msg pdp-delivery__msg--bad" role="status" aria-live="polite" data-state="NOT_SERVICEABLE">
        Not serviceable —{' '}
        <a href={whatsappHref(deliveryWhatsappMessage(result.pincode))} target="_blank" rel="noopener noreferrer">
          contact us on WhatsApp
        </a>
      </p>
    );
  }
  if (result.state === 'SERVICEABLE') {
    return (
      <p className="pdp-delivery__msg pdp-delivery__msg--ok" role="status" aria-live="polite" data-state="SERVICEABLE">
        <strong>{result.message}</strong>
        {result.city ? ` · ${result.city}` : ''}
        {' · '}
        {FREE_SHIPPING_TEXT}
      </p>
    );
  }
  return (
    <p className="pdp-delivery__msg" role="status" aria-live="polite" data-state={result.state}>
      {result.message}
    </p>
  );
}
