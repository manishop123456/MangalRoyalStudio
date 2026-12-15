'use client';

import React, { useState } from 'react';
import { isStandardRingSize, parseRingSize, ringSizeOptions } from '../lib/stock';

/**
 * Size-picker button for rings. Standard sizes are selectable as in stock; any other size is "Made to order"
 * and sends the customer to an enquiry (the parent disables online checkout for those).
 */
export function RingSizePicker({
  pieceSize,
  selected,
  onSelect,
  enquiryHref,
}: {
  /** The size of the physical piece in stock, when the record states one. */
  pieceSize: string;
  selected: string;
  onSelect: (size: string) => void;
  enquiryHref: string;
}) {
  const [open, setOpen] = useState(false);
  const current = parseRingSize(selected);
  const madeToOrder = current !== null && !isStandardRingSize(current);
  return (
    <div className="pdp-size" data-testid="ring-size">
      <button type="button" className="pdp-size__btn" aria-expanded={open} aria-controls="pdp-size-grid" onClick={() => setOpen((o) => !o)} data-testid="ring-size-button">
        <span className="pdp-size__btn-label">Ring size</span>
        <span className="pdp-size__btn-value">{current !== null ? `Size ${current}` : 'Select size'}</span>
        <span aria-hidden="true">▾</span>
      </button>
      {open && (
        <div id="pdp-size-grid" className="pdp-size__panel" role="group" aria-label="Choose your ring size">
          <ul className="pdp-size__grid">
            {ringSizeOptions().map((s) => {
              const std = isStandardRingSize(s);
              const active = current === s;
              return (
                <li key={s}>
                  <button
                    type="button"
                    className={`pdp-size__opt${active ? ' is-active' : ''}${std ? '' : ' is-mto'}`}
                    aria-pressed={active}
                    onClick={() => {
                      onSelect(String(s));
                      setOpen(false);
                    }}
                    data-testid={`ring-size-${s}`}
                  >
                    <span className="pdp-size__num">{s}</span>
                    <span className="pdp-size__tag">{std ? 'In stock' : 'Made to order'}</span>
                  </button>
                </li>
              );
            })}
          </ul>
          <p className="pdp-size__legend">Standard sizes are ready to ship. Other sizes are made to order.</p>
        </div>
      )}
      {madeToOrder && (
        <p className="pdp-size__mto" data-testid="ring-size-mto">
          Size {current} is made to order. <a href={enquiryHref} target="_blank" rel="noopener noreferrer">Enquire on WhatsApp</a>
        </p>
      )}
      {!madeToOrder && pieceSize && parseRingSize(pieceSize) !== null && current !== parseRingSize(pieceSize) && current !== null && (
        <p className="pdp-size__mto">The piece shown is size {parseRingSize(pieceSize)}; your size {current} is confirmed with you at order.</p>
      )}
    </div>
  );
}
