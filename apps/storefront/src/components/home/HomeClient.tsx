'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { resolveProductImageUrl, type JewelleryProductSpec } from '@mrs/shared';
import { API_ORIGIN } from '../../lib/storefront-data';
import { useStorefront } from '../StorefrontShell';
import { ProductCard, ProductCardSkeleton } from '../ProductCard';
import { SafeImage } from '../SafeImage';
import { Reveal } from '../Reveal';
import { HeroSlideshow } from './HeroSlideshow';
import { CHECKOUT_ENABLED } from '../../lib/commerce-mode';
import { APPOINTMENT_HREF, STORE_MAPS_HREF } from '../../lib/site-links';
import { BUSINESS_INFO } from '../../lib/business-info';
import { categoryTileImage, NAV_CATEGORIES, visibleCategories } from '../../lib/catalogue-nav';
import { productImageSources } from '../../lib/product-image-sources';
import { DiamondLineIcon, HallmarkLineIcon, MapPinIcon, ReturnLineIcon } from '../chrome/icons';

/** Real catalogue photograph used beside the studio details (SKUDNG00003, necklace and earring set). */
const STUDIO_IMAGE = '/api/public/product-images/FULL_SET/SKUDNG00003/SKUDNG00003_p01_r1c1.png';

const PROMISES = [
  {
    Icon: DiamondLineIcon,
    logo: { src: '/certs/igi.png', alt: 'IGI – International Gemological Institute', width: 485, height: 239 },
    title: 'IGI, SGL & IDT Certified Lab-Grown Diamonds',
    text: 'Lab-grown diamonds certified by the International Gemological Institute.',
    href: null,
  },
  {
    Icon: HallmarkLineIcon,
    logo: { src: '/certs/bis.png', alt: 'BIS Hallmark – Bureau of Indian Standards', width: 310, height: 231 },
    title: 'BIS-Hallmarked Gold',
    text: 'Gold purity hallmarked under the Bureau of Indian Standards.',
    href: null,
  },
  {
    Icon: ReturnLineIcon,
    logo: null,
    title: `${BUSINESS_INFO.returnWindowDays}-Day Returns`,
    text: `Return or exchange within ${BUSINESS_INFO.returnWindowDays} days of delivery, as set out in our policy.`,
    href: '/pages/return-policy',
  },
];

export function HomeClient({
  initialBestsellers,
  initialCategoryCounts,
}: {
  initialBestsellers: JewelleryProductSpec[];
  initialCategoryCounts: Record<string, number> | null;
}) {
  const { products, productsLoading, productsError, reloadProducts } = useStorefront();
  const [seoExpanded, setSeoExpanded] = useState(false);

  const live = products.length > 0;
  // Signature pieces are only pieces flagged as bestsellers (never padded with other products).
  const bestsellers = live ? products.filter((p) => p.isFeaturedBestseller).slice(0, 4) : initialBestsellers;
  const categories = live
    ? visibleCategories(products, true)
    : initialCategoryCounts
      ? NAV_CATEGORIES.filter((c) => (initialCategoryCounts[c.handle] || 0) > 0)
      : NAV_CATEGORIES;
  const showSkeleton = bestsellers.length === 0 && productsLoading && !live;

  return (
    <div className="mrs-home">
      {productsError && !live && (
        <div className="mrs-alert" role="status">
          <span>{productsError}</span>
          <button type="button" onClick={reloadProducts} className="mrs-alert__btn">
            Try again
          </button>
        </div>
      )}

      {/* 1. HERO */}
      <HeroSlideshow />

      {/* 2. SHOP BY CATEGORY */}
      <Reveal className="mrs-section mrs-home-cats" aria-labelledby="home-cats-title">
        <div className="mrs-container">
          <p className="mrs-eyebrow mrs-center">Find what speaks to you</p>
          <h2 id="home-cats-title" className="mrs-h2 mrs-section-title">
            Shop by Category
          </h2>
          <ul className="mrs-cat-row">
            {categories.map((cat) => (
              <li key={cat.handle}>
                <Link href={`/collections/${cat.handle}`} className="mrs-cat-tile">
                  <span className="mrs-cat-tile__media mrs-shimmer">
                    <SafeImage
                      src={categoryTileImage(cat, products)}
                      {...productImageSources(categoryTileImage(cat, products), '(min-width: 1024px) 25vw, 50vw')}
                      alt=""
                      width={400}
                      height={533}
                      loading="lazy"
                      decoding="async"
                      className="mrs-cat-tile__img"
                    />
                  </span>
                  <span className="mrs-cat-tile__scrim">
                    <span className="mrs-cat-tile__name">{cat.label}</span>
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </div>
      </Reveal>

      {/* 3. SIGNATURE PIECES */}
      {(showSkeleton || bestsellers.length > 0) && (
        <Reveal className="mrs-section mrs-home-signature" aria-labelledby="home-sig-title">
          <div className="mrs-container">
            <p className="mrs-eyebrow mrs-center">Our bestsellers</p>
            <h2 id="home-sig-title" className="mrs-h2 mrs-section-title">
              Signature Pieces
            </h2>
            <div className="mrs-grid mrs-grid--four" aria-busy={showSkeleton}>
              {showSkeleton
                ? Array.from({ length: 4 }).map((_, i) => <ProductCardSkeleton key={i} />)
                : bestsellers.map((p) => <ProductCard key={p.sku} product={p} />)}
            </div>
            <div className="mrs-center mrs-view-all">
              <Link href="/collections/best-sellers" className="mrs-text-link">
                View all
              </Link>
            </div>
          </div>
        </Reveal>
      )}

      {/* 4. THE MANGAL PROMISE — only the three verified commitments */}
      <Reveal className="mrs-section mrs-promise" aria-labelledby="home-promise-title">
        <div className="mrs-container">
          <h2 id="home-promise-title" className="mrs-h2 mrs-section-title">
            The Mangal Promise
          </h2>
          <ul className="mrs-promise__grid">
            {PROMISES.map(({ Icon, title, text, href, logo }) => (
              <li key={title} className="mrs-promise__item">
                {logo ? (
                  <img src={logo.src} alt={logo.alt} width={logo.width} height={logo.height} className="mrs-promise__logo" />
                ) : (
                  <Icon size={48} className="mrs-promise__icon" />
                )}
                <h3 className="mrs-promise__title">{title}</h3>
                <p className="mrs-promise__text">
                  {text}{' '}
                  {href && (
                    <Link href={href} className="mrs-text-link mrs-text-link--inline">
                      Read the policy
                    </Link>
                  )}
                </p>
              </li>
            ))}
          </ul>
        </div>
      </Reveal>

      {/* 5. VISIT THE STUDIO */}
      <Reveal className="mrs-section mrs-studio" aria-labelledby="home-studio-title">
        <div className="mrs-container mrs-studio__grid">
          <div className="mrs-studio__media mrs-shimmer">
            <SafeImage
              src={resolveProductImageUrl(STUDIO_IMAGE, API_ORIGIN)}
              {...productImageSources(resolveProductImageUrl(STUDIO_IMAGE, API_ORIGIN), '(min-width: 1024px) 45vw, 100vw')}
              alt="Necklace and earring set displayed at Mangal Royal Studio"
              width={545}
              height={788}
              loading="lazy"
              decoding="async"
              className="mrs-studio__img"
            />
          </div>
          <div className="mrs-studio__copy">
            <p className="mrs-eyebrow">Visit the studio</p>
            <h2 id="home-studio-title" className="mrs-h2 mrs-studio__title">
              See every piece in person
            </h2>
            <p className="mrs-studio__text">
              Book a private viewing at our Vile Parle studio and our team will take you through the designs, metals
              and diamonds in person.
            </p>
            <address className="mrs-studio__address">
              <MapPinIcon size={20} className="mrs-studio__pin" />
              <span>
                {BUSINESS_INFO.address}
                <br />
                <span className="mrs-studio__hours">{BUSINESS_INFO.supportHours}</span>
              </span>
            </address>
            <div className="mrs-studio__actions">
              <a href={STORE_MAPS_HREF} target="_blank" rel="noopener noreferrer" className="mrs-btn mrs-btn--outline">
                Get directions
              </a>
              <Link href={APPOINTMENT_HREF} className="mrs-btn mrs-btn--primary">
                Book a consultation
              </Link>
            </div>
          </div>
        </div>
      </Reveal>

      {/* 6. CRAFTED TO ORDER */}
      <Reveal className="mrs-section mrs-bespoke" aria-labelledby="home-bespoke-title">
        <div className="mrs-container mrs-bespoke__inner">
          <p className="mrs-bespoke__script">Made for you</p>
          <h2 id="home-bespoke-title" className="mrs-bespoke__title">
            Crafted to Order
          </h2>
          <p className="mrs-bespoke__text">
            Have a design in mind, or want to change the metal, stone size or fit of a piece you love? Share your idea
            with our studio and we will guide you through what is possible.
          </p>
          <Link href={APPOINTMENT_HREF} className="mrs-btn mrs-btn--light">
            Start a bespoke enquiry
          </Link>
        </div>
      </Reveal>

      {/* 7. SEO NOTE (existing copy, styled as a footnote) */}
      <section className="mrs-seo-note" aria-labelledby="home-seo-title">
        <div className="mrs-container">
          <h2 id="home-seo-title" className="mrs-seo-note__title">
            Best Online Jewellery Store in India for Modern &amp; Traditional Lab-Grown Diamond Designs
          </h2>
          <p className="mrs-seo-note__text">
            Mangal Royal Studio, a proud unit of Mangal Royal Jewels Pvt Ltd (established 1975), brings together fifty
            years of Indian jewellery heritage and IGI, SGL & IDT certified EF-VVS lab-grown diamonds. Every ring, earring,
            necklace, bracelet, and bangle is crafted in BIS-hallmarked 14K, 18K, and 22K gold
            {CHECKOUT_ENABLED ? ' with transparent component-level pricing' : ''}.
          </p>
          {seoExpanded && (
            <p className="mrs-seo-note__text">
              {CHECKOUT_ENABLED
                ? 'Whether you are selecting an emerald-cut solitaire engagement ring, classic four-prong diamond studs, or a bridal graduated diamond haar, every purchase includes an itemized GST invoice showing net gold weight, purity rate per gram, diamond carat matrix valuation, making charges, and an immutable purchase-time price guarantee.'
                : 'Whether you are selecting an emerald-cut solitaire engagement ring, classic four-prong diamond studs, or a bridal graduated diamond haar, our studio team will take you through the metal, diamond and craftsmanship details of every piece when you enquire.'}
            </p>
          )}
          <button
            type="button"
            className="mrs-seo-note__toggle"
            aria-expanded={seoExpanded}
            onClick={() => setSeoExpanded(!seoExpanded)}
          >
            {seoExpanded ? 'Read less' : 'Read more'}
          </button>
        </div>
      </section>
    </div>
  );
}
