/**
 * Single source of truth for "Catalogue & Studio Enquiry" mode.
 *
 * While NEXT_PUBLIC_ONLINE_CHECKOUT_ENABLED is anything other than "true" the storefront runs in enquiry mode:
 * no cart/bag, no order tracking, no "secure checkout" claim, no price-band collections or price sorting, and no
 * "live pricing" copy. Every one of those features stays in the code and returns unchanged once the flag is
 * set to "true" at build time (deploy/production/docker-compose.app.yml build args + environment).
 *
 * The value is inlined by Next.js at build time, so it is safe to read in client and server components and in
 * next.config.ts.
 */
export const CHECKOUT_ENABLED = process.env.NEXT_PUBLIC_ONLINE_CHECKOUT_ENABLED === 'true';

/** Inverse alias, for readability at call sites that gate enquiry-only UI. */
export const ENQUIRY_MODE = !CHECKOUT_ENABLED;

// Price-band collection redirects (/collections/under-15k etc. -> /collections/all) live in next.config.ts,
// keyed off the same environment variable.

/** Collection banner copy. The "live transparent pricing" claim is only made when prices are live. */
export const COLLECTION_BANNER_COPY = CHECKOUT_ENABLED
  ? 'IGI-certified lab-grown diamond jewellery crafted in BIS-hallmarked gold with live transparent pricing.'
  : 'IGI-certified lab-grown diamond jewellery crafted in BIS-hallmarked gold.';
