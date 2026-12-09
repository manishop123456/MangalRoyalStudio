'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';

/**
 * Hero slides use real catalogue photographs only (no stock imagery of people). The WebP files in /public/hero
 * are resized copies of the primary photographs of the named SKUs.
 */
const SLIDES = [
  {
    key: 'pdg00025',
    image: '/hero/pdg00025',
    alt: 'Floral diamond earrings, pendant and ring from Mangal Royal Studio design PDG00025',
    eyebrow: 'Tradition in trust',
    title: 'Brilliance for today',
    text: 'Every creation is designed to reflect modern elegance while carrying forward a legacy of trust.',
    pictured: 'Design PDG00025',
    position: 'pdg',
  },
  {
    key: 'dng00012',
    image: '/hero/dng00012',
    alt: 'Bridal necklace and earring set from Mangal Royal Studio design DNG00012',
    eyebrow: 'Since 1975',
    title: 'Rooted in legacy, built for today',
    text: 'A unit of Mangal Royal Jewels Pvt Ltd — five decades of hallmarked craftsmanship.',
    pictured: 'Design DNG00012',
    position: 'dng',
  },
];

const INTERVAL_MS = 6000;

export function HeroSlideshow() {
  const [active, setActive] = useState(0);
  const [paused, setPaused] = useState(false);

  useEffect(() => {
    if (paused || SLIDES.length < 2) return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const t = setTimeout(() => setActive((a) => (a + 1) % SLIDES.length), INTERVAL_MS);
    return () => clearTimeout(t);
  }, [active, paused]);

  return (
    <section
      className="mrs-hero"
      aria-roledescription="carousel"
      aria-label="Featured jewellery"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
    >
      {SLIDES.map((s, i) => {
        const isActive = i === active;
        const Heading = i === 0 ? 'h1' : 'h2';
        return (
          <div
            key={s.key}
            className={`mrs-hero__slide ${isActive ? 'is-active' : ''}`}
            role="group"
            aria-roledescription="slide"
            aria-label={`${i + 1} of ${SLIDES.length}`}
            aria-hidden={!isActive}
          >
            <img
              src={`${s.image}-1440.webp`}
              srcSet={`${s.image}-960.webp 960w, ${s.image}-1440.webp 1440w, ${s.image}-2240.webp 2240w`}
              sizes="(max-width: 767px) 1600px, 130vw"
              alt={s.alt}
              width={2240}
              height={866}
              className={`mrs-hero__img mrs-hero__img--${s.position}`}
              loading={i === 0 ? 'eager' : 'lazy'}
              fetchPriority={i === 0 ? 'high' : 'low'}
              decoding={i === 0 ? 'sync' : 'async'}
            />
            <div className="mrs-hero__scrim" aria-hidden="true" />
            {/* Photo credit, tablet/desktop: a small caption in the bottom-right corner of the photograph. Not a link. */}
            <p className="mrs-hero__pictured mrs-hero__pictured--corner">
              Pictured: {s.pictured}
            </p>
            <div className="mrs-hero__content mrs-container">
              <div className="mrs-hero__copy">
                <p className="mrs-hero__eyebrow">{s.eyebrow}</p>
                <Heading className="mrs-hero__title">{s.title}</Heading>
                <p className="mrs-hero__text">{s.text}</p>
                <Link href="/collections/all" className="mrs-btn mrs-btn--primary mrs-hero__cta" tabIndex={isActive ? 0 : -1}>
                  Explore the collection
                </Link>
                {/* Photo credit, mobile: a plain caption under the button (desktop copy sits in the corner). */}
                <p className="mrs-hero__pictured mrs-hero__pictured--inline">Pictured: {s.pictured}</p>
              </div>
            </div>
          </div>
        );
      })}

      {SLIDES.length > 1 && (
        <div className="mrs-hero__dots">
          {SLIDES.map((s, i) => (
            <button
              key={s.key}
              type="button"
              className={`mrs-hero__dot ${i === active ? 'is-active' : ''}`}
              aria-label={`Show slide ${i + 1}`}
              aria-current={i === active}
              onClick={() => setActive(i)}
            >
              <span />
            </button>
          ))}
        </div>
      )}
    </section>
  );
}
