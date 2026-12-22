import { describe, it, expect, vi } from 'vitest';
import { resetEmail, verificationEmail, sendEmail, setMailTransportForTests } from './mailer.js';
import { enquiryEmail, metalLabel, orderEmail } from './transactions.js';
import type { OrderRecord } from '../store/data-store.js';

const order = { id: '1', orderNumber: 'MRS-123', customerName: 'Test', customerPhone: '123', customerEmail: 'buyer@test.invalid',
  totalPriceInr: '123600', totalTaxInr: '3600', lineItems: [{ sku: 'ABC', title: 'Pendant', metalPurity: '18K',
    quantity: 1, purchaseTimePriceInr: '123600', priceBreakup: { goldValueInr: 100000, makingChargeValueInr: 10000, diamondValueInr: 10000, gstAmountInr: 3600 } }]
} as unknown as OrderRecord;

describe('Transactional mail', () => {
  it('labels metal once and hides a zero diamond value', () => {
    expect(metalLabel('18K YELLOW GOLD')).toBe('18K Yellow Gold · ');
    expect(metalLabel('18K')).toBe('18K gold · ');
    expect(metalLabel(undefined)).toBe('');
    const band = { ...order, lineItems: [{ ...order.lineItems[0]!, metalPurity: '18K YELLOW GOLD', priceBreakup: { goldValueInr: 1, makingChargeValueInr: 1, diamondValueInr: 0, gstAmountInr: 1 } }] } as OrderRecord;
    const { text } = orderEmail(band, { street: '', images: new Map() }, false);
    expect(text).not.toMatch(/gold gold|undefined/i);
    expect(text).not.toContain('Diamonds');
  });

  for (const [name, message] of Object.entries({
    verification: verificationEmail('https://test.invalid'), reset: resetEmail('https://test.invalid'),
    enquiry: enquiryEmail('APT-1', { notes: '<hello>' }),
    customer: orderEmail(order, { street: 'Road', images: new Map() }, false),
    store: orderEmail(order, { street: 'Road', images: new Map() }, true),
  })) it(name, () => {
    for (const part of [message.html, message.text]) {
      expect(part).not.toMatch(/undefined|NaN/);
      expect(part).toContain('9867898400');
      if (['customer','store'].includes(name)) {
        expect(part).toContain('MRS-123');
        expect(part).toContain('₹1,23,600');
        expect(part).toContain('Diamonds');
      } else if (name !== 'enquiry') expect(part).toContain('30 minutes');
    }
    expect(message.html).not.toContain('<hello>');
  });

  it('backs off twice before success', async () => {
    vi.useFakeTimers();
    const transport = vi.fn().mockRejectedValueOnce(Error()).mockRejectedValueOnce(Error()).mockResolvedValue(undefined);
    setMailTransportForTests(transport);
    try {
      const task = sendEmail({ to: 'buyer@test.invalid', subject: 'test', ...resetEmail('https://test.invalid') });
      await vi.advanceTimersByTimeAsync(499);
      expect(transport).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(2001);
      await task;
      expect(transport).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
      setMailTransportForTests(null);
    }
  });
});