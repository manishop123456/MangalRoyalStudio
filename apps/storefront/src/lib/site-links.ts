import { BUSINESS_INFO } from './business-info';

/** Studio appointment / enquiry form. */
export const APPOINTMENT_HREF = '/pages/contact#appointment';

/**
 * Where the "CUSTOMIZE" navigation entry points. No active product currently has a customization profile
 * (the bespoke customizer shows "not configured for online option overrides" for every live SKU), so bespoke
 * requests go to the studio appointment form. Point this at /customize/<sku> once a live SKU is configured.
 */
export const CUSTOMIZE_HREF = APPOINTMENT_HREF;

/** Enquiry form for a specific piece: /pages/contact?sku=<SKU>#appointment (prefills "Piece of interest"). */
export function enquiryHref(sku?: string | null): string {
  const clean = (sku || '').trim();
  return clean ? `/pages/contact?sku=${encodeURIComponent(clean)}#appointment` : APPOINTMENT_HREF;
}

/** Google Maps search link for the studio address. Opens in a new tab. */
export const STORE_MAPS_HREF = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(
  'Shop No 2, Shyam Kamal, 27, Tejpal Rd, Agarwal Market, Vile Parle East, Mumbai, Maharashtra 400057'
)}`;

/** WhatsApp number in international format without "+" (wa.me requires digits only). */
export const WHATSAPP_NUMBER = `91${BUSINESS_INFO.supportPhone}`;

export const DEFAULT_WHATSAPP_MESSAGE = "Hi, I'd like to know more about Mangal Royal Studio jewellery.";

export function whatsappHref(message: string = DEFAULT_WHATSAPP_MESSAGE): string {
  return `https://wa.me/${WHATSAPP_NUMBER}?text=${encodeURIComponent(message)}`;
}

export function productWhatsappMessage(title: string, sku: string): string {
  return `Hi, I'm interested in ${title} (${sku})`;
}
