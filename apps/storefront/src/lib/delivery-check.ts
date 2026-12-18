import { API_BASE_URL } from './storefront-data';

/** Answer of GET /public/shipping/check (courier serviceability + delivery date). */
export type DeliveryState = 'SERVICEABLE' | 'NOT_SERVICEABLE' | 'UNAVAILABLE' | 'DISABLED' | 'INVALID';

export interface DeliveryCheckResult {
  state: DeliveryState;
  pincode: string;
  city?: string;
  estimatedDelivery?: string;
  deliveryDateLabel?: string;
  message: string;
}

export const NOT_SERVICEABLE_TEXT = 'Not serviceable — contact us on WhatsApp';
export const FREE_SHIPPING_TEXT = 'Free insured shipping';

/** Sequel accepts at most 50 characters on each address line. */
export const ADDRESS_LINE_MAX = 50;

export const deliveryWhatsappMessage = (pincode: string): string =>
  `Hi, I'd like to check delivery to PIN code ${pincode}.`;

const cache = new Map<string, DeliveryCheckResult>();

/** Asks the API (which caches for 24h). A network failure never blocks a customer: it reports UNAVAILABLE. */
export async function fetchDeliveryCheck(pincode: string): Promise<DeliveryCheckResult> {
  const pin = pincode.trim();
  if (!/^[1-9][0-9]{5}$/.test(pin)) {
    return { state: 'INVALID', pincode: pin, message: 'Please enter a valid 6-digit Indian PIN code.' };
  }
  const hit = cache.get(pin);
  if (hit) return hit;
  try {
    const res = await fetch(`${API_BASE_URL}/public/shipping/check?pincode=${encodeURIComponent(pin)}`, { credentials: 'include' });
    const body = (await res.json().catch(() => null)) as DeliveryCheckResult | null;
    if (!body || typeof body.state !== 'string') throw new Error('bad response');
    if (body.state === 'SERVICEABLE' || body.state === 'NOT_SERVICEABLE') cache.set(pin, body);
    return body;
  } catch {
    return {
      state: 'UNAVAILABLE',
      pincode: pin,
      message: 'We could not check delivery just now. Please try again, or contact us on WhatsApp.',
    };
  }
}
