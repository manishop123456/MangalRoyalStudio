'use client';

import React from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { resolveProductImageUrl, type JewelleryProductSpec } from '@mrs/shared';
import {
  API_ORIGIN,
  formatInr,
  formatProductPrice,
  PRODUCT_IMAGE_PLACEHOLDER,
  withShopifyImageWidth,
} from '../lib/storefront-data';
import { useStorefront } from './StorefrontShell';
import { SafeImage } from './SafeImage';
import { productImageSources } from '../lib/product-image-sources';
import { CHECKOUT_ENABLED } from '../lib/commerce-mode';
import { enquiryHref } from '../lib/site-links';
import { stockState } from '../lib/stock';
import { HeartIcon } from './chrome/icons';

const CARD_SIZES = '(min-width: 1440px) 320px, (min-width: 1024px) 25vw, (min-width: 768px) 33vw, 50vw';

/**
 * The one product card used everywhere (homepage, collections, search, wishlist, related pieces).
 * No metal swatches, carat figures or certificate numbers: the catalogue has no verified data for them.
 */
export function ProductCard({ product, priority = false }: { product: JewelleryProductSpec; priority?: boolean }) {
  const router = useRouter();
  const { addToCart, wishlistHandles, toggleWishlist, canPurchase } = useStorefront();
  const isWished = wishlistHandles.includes(product.handle);

  const rawMainImg = resolveProductImageUrl(product.imageUrl, API_ORIGIN) || PRODUCT_IMAGE_PLACEHOLDER;
  // Hover image: the product's own second photograph (gallery image 2), never another SKU's.
  const rawAltImg = resolveProductImageUrl(product.galleryImages?.[1] || product.altImageUrl, API_ORIGIN);
  const altImg = rawAltImg && rawAltImg !== rawMainImg ? withShopifyImageWidth(rawAltImg, 1200) : '';
  // Studio photos: .webp 1x, _zoom.webp 2x, .png src as SafeImage's fallback. Shopify: width srcSet + sizes.
  const mainSources = productImageSources(rawMainImg, CARD_SIZES);
  const altSources = altImg && rawAltImg ? productImageSources(rawAltImg, CARD_SIZES) : {};

  const isPriceOnRequest = Boolean(product.priceOnRequest || product.priceBreakup?.priceOnRequest);
  const stock = stockState(product);
  // Only priced pieces that are in stock, and only for buyers allowed to purchase (public checkout or a tester).
  const canBuyOnline = canPurchase && !isPriceOnRequest && stock === 'in_stock';
  // Prices show for every piece that has one, in enquiry mode too; only the buy actions depend on checkout.
  const displayPrice = isPriceOnRequest ? 'Price on request' : formatProductPrice(product);
  const effectiveNumericPrice = Number(
    product.priceBreakup?.finalProposedPriceInr || product.effectivePriceInr || product.currentShopifyPriceInr
  );
  const hasCompare =
    !isPriceOnRequest && product.compareAtPriceInr && Number(product.compareAtPriceInr) > effectiveNumericPrice;
  const href = `/products/${product.handle}`;

  return (
    <article className="pc">
      <div className="pc__media mrs-shimmer">
        <Link href={href} className="pc__media-link" tabIndex={-1} aria-hidden="true">
          <SafeImage
            src={withShopifyImageWidth(rawMainImg, 1200)}
            {...mainSources}
            alt=""
            width={600}
            height={600}
            className={`pc__img pc__img--main ${altImg ? 'has-alt' : ''}`}
            loading={priority ? 'eager' : 'lazy'}
            fetchPriority={priority ? 'high' : undefined}
            decoding="async"
          />
          {altImg && (
            <SafeImage
              src={altImg}
              {...altSources}
              alt=""
              width={600}
              height={600}
              hideOnError
              className="pc__img pc__img--alt"
              loading="lazy"
              decoding="async"
            />
          )}
        </Link>
        {product.isFeaturedBestseller && <span className="pc__label">Best Seller</span>}
        {stock === 'in_stock' && <span className="pc__stock" data-testid="card-ready-to-ship">Ready to ship</span>}
        {stock === 'reserved' && <span className="pc__stock pc__stock--sold" data-testid="card-reserved">Reserved</span>}
        {stock === 'sold' && <span className="pc__stock pc__stock--sold" data-testid="card-sold">Sold</span>}
        <button
          type="button"
          className={`pc__wish ${isWished ? 'is-active' : ''}`}
          onClick={() => toggleWishlist(product.handle)}
          aria-pressed={isWished}
          aria-label={isWished ? `Remove ${product.title} from wishlist` : `Save ${product.title} to wishlist`}
        >
          <span className="pc__wish-dot">
            <HeartIcon size={18} filled={isWished} />
          </span>
        </button>
      </div>

      <div className="pc__body">
        <p className="pc__price">
          {displayPrice}
          {hasCompare && <s className="pc__compare">{formatInr(product.compareAtPriceInr)}</s>}
        </p>
        <h3 className="pc__title">
          <Link href={href}>{product.title}</Link>
        </h3>
        {canBuyOnline ? (
          <button
            type="button"
            className="pc__cta"
            onClick={() => {
              addToCart(product, { openDrawer: false });
              router.push('/checkout');
            }}
          >
            Buy Now
          </button>
        ) : (
          <Link href={enquiryHref(product.sku)} className="pc__cta" aria-label={`Enquire about ${product.title}`}>
            Enquire
          </Link>
        )}
      </div>
    </article>
  );
}

/** Loading placeholder with the same footprint as a card (prevents layout shift when the grid fills). */
export function ProductCardSkeleton() {
  return (
    <div className="pc pc--skeleton" aria-hidden="true">
      <div className="pc__media mrs-shimmer" />
      <div className="pc__body">
        <span className="pc-skel-line mrs-shimmer" style={{ width: '45%' }} />
        <span className="pc-skel-line mrs-shimmer" style={{ width: '90%' }} />
        <span className="pc-skel-line mrs-shimmer" style={{ width: '70%' }} />
        <span className="pc-skel-cta mrs-shimmer" />
      </div>
    </div>
  );
}
