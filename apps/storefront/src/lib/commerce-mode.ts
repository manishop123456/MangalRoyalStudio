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
  ? 'IGI, SGL & IDT certified lab-grown diamond jewellery crafted in BIS-hallmarked gold with live transparent pricing.'
  : 'IGI, SGL & IDT certified lab-grown diamond jewellery crafted in BIS-hallmarked gold.';

/**
 * Demo switch (build time): while Razorpay is in TEST mode the API can let any signed-in account buy
 * (CHECKOUT_TEST_OPEN_TO_ALL=true). With this flag also on, signed-out visitors see a "Buy now" button that
 * takes them through sign-in to checkout instead of only "Enquire". Never charges real money: test mode only.
 */
export const DEMO_OPEN_CHECKOUT = process.env.NEXT_PUBLIC_DEMO_OPEN_CHECKOUT === 'true';
