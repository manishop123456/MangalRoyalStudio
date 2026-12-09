'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { SafeImage } from '../../../components/SafeImage';
import { buildShopifyImageSrcSet, PRODUCT_IMAGE_PLACEHOLDER, withShopifyImageWidth } from '../../../lib/storefront-data';
import { ChevronLeftIcon, ChevronRightIcon, CloseIcon, HeartIcon, ZoomIcon } from '../../../components/chrome/icons';

/**
 * Product photographs. Desktop: one large hero card, then every remaining photograph in a 2-column grid (no
 * thumbnail strip, no carousel). Mobile: a swipeable single image with dot indicators. Any image opens the
 * lightbox, which supports zoom (click / tap to toggle, move to pan), arrow keys and Escape.
 */
export function ProductGallery({
  images,
  title,
  isWished,
  onToggleWish,
}: {
  images: string[];
  title: string;
  isWished: boolean;
  onToggleWish: () => void;
}) {
  const [lightbox, setLightbox] = useState<number | null>(null);
  const [slide, setSlide] = useState(0);
  const trackRef = useRef<HTMLDivElement>(null);

  const onTrackScroll = () => {
    const el = trackRef.current;
    if (!el) return;
    setSlide(Math.round(el.scrollLeft / el.clientWidth));
  };

  const wishButton = (
    <button
      type="button"
      className={`pdp-gallery__wish ${isWished ? 'is-active' : ''}`}
      onClick={onToggleWish}
      aria-pressed={isWished}
      aria-label={isWished ? 'Remove from wishlist' : 'Save to wishlist'}
    >
      <span className="pc__wish-dot">
        <HeartIcon size={20} filled={isWished} />
      </span>
    </button>
  );

  return (
    <div className="pdp-gallery">
      {/* Desktop / tablet: hero + 2-column grid of every other photograph */}
      <div className="pdp-gallery__desktop">
        <div className="pdp-gallery__hero">
          <button type="button" className="pdp-gallery__card mrs-shimmer" onClick={() => setLightbox(0)} aria-label={`Enlarge photograph 1 of ${images.length}`}>
            <SafeImage
              src={withShopifyImageWidth(images[0], 1600)}
              {...galleryImageSources(images[0]!, '(min-width: 1024px) 58vw, 100vw')}
              alt={title}
              width={800}
              height={800}
              loading="eager"
              fetchPriority="high"
              className="pdp-gallery__img"
            />
            <span className="pdp-gallery__zoom" aria-hidden="true">
              <ZoomIcon size={18} />
            </span>
          </button>
          {wishButton}
        </div>
        {images.length > 1 && (
          <div className="pdp-gallery__grid">
            {images.slice(1).map((src, i) => (
              <button
                key={src + i}
                type="button"
                className="pdp-gallery__card mrs-shimmer"
                onClick={() => setLightbox(i + 1)}
                aria-label={`Enlarge photograph ${i + 2} of ${images.length}`}
              >
                <SafeImage
                  src={withShopifyImageWidth(src, 1000)}
                  {...galleryImageSources(src, '(min-width: 1024px) 29vw, 50vw', [400, 800, 1200])}
                  alt={`${title} — view ${i + 2}`}
                  width={600}
                  height={600}
                  loading="lazy"
                  decoding="async"
                  className="pdp-gallery__img"
                />
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Mobile: swipeable single image with dots */}
      <div className="pdp-gallery__mobile">
        <div className="pdp-gallery__track" ref={trackRef} onScroll={onTrackScroll}>
          {images.map((src, i) => (
            <button
              key={src + i}
              type="button"
              className="pdp-gallery__slide mrs-shimmer"
              onClick={() => setLightbox(i)}
              aria-label={`Enlarge photograph ${i + 1} of ${images.length}`}
            >
              <SafeImage
                src={withShopifyImageWidth(src, 1000)}
                {...galleryImageSources(src, '100vw', [400, 800, 1200])}
                alt={i === 0 ? title : `${title} — view ${i + 1}`}
                width={600}
                height={600}
                loading={i === 0 ? 'eager' : 'lazy'}
                decoding="async"
                className="pdp-gallery__img"
              />
            </button>
          ))}
        </div>
        {wishButton}
        {images.length > 1 && (
          <div className="pdp-gallery__dots" aria-hidden="true">
            {images.map((_, i) => (
              <span key={i} className={`pdp-gallery__dot ${i === slide ? 'is-active' : ''}`}>
                <span />
              </span>
            ))}
          </div>
        )}
      </div>

      {lightbox !== null && (
        <Lightbox images={images} title={title} start={lightbox} onClose={() => setLightbox(null)} />
      )}
    </div>
  );
}

/**
 * Dedicated zoom file for a studio product photograph: `<name>.png` -> `<name>_zoom.webp` in the same folder
 * (long edge 1800px, Lanczos3 + unsharp mask). Null for any other URL (e.g. Shopify CDN), which zooms as is.
 */
export function zoomVariantUrl(src: string): string | null {
  if (!src || !src.includes('/product-images/')) return null;
  const [path, query] = src.split('?');
  if (!/\.png$/i.test(path!) || /_zoom\.[a-z]+$/i.test(path!)) return null;
  return path!.replace(/\.png$/i, '_zoom.webp') + (query ? `?${query}` : '');
}

/**
 * Same-size WebP of a studio product photograph: `<name>.png` -> `<name>.webp` (800px, about 75% smaller).
 * Null for any other URL.
 */
export function webpVariantUrl(src: string): string | null {
  if (!src || !src.includes('/product-images/')) return null;
  const [path, query] = src.split('?');
  if (!/\.png$/i.test(path!) || /_zoom\.[a-z]+$/i.test(path!)) return null;
  return path!.replace(/\.png$/i, '.webp') + (query ? `?${query}` : '');
}

/**
 * srcSet/sizes for a gallery photograph. Studio photographs: the 800px `.webp` as 1x and the `_zoom.webp` (the
 * lightbox file) as 2x for high-DPI screens; `src` stays the `.png`, which SafeImage retries if the chosen
 * srcSet candidate fails. Shopify CDN images keep their width-descriptor srcSet. Anything else gets no srcSet.
 */
export function galleryImageSources(
  src: string,
  sizes: string,
  shopifyWidths?: readonly number[]
): { srcSet?: string; sizes?: string } {
  const zoom = zoomVariantUrl(src);
  const webp = webpVariantUrl(src);
  if (zoom && webp && !/[\s,]/.test(src + zoom + webp)) return { srcSet: `${webp} 1x, ${zoom} 2x` };
  const shopify = buildShopifyImageSrcSet(src, shopifyWidths);
  return shopify ? { srcSet: shopify, sizes } : {};
}

/** Most the lightbox will magnify; it also never magnifies past the photograph's natural pixels. */
const MAX_ZOOM = 2.5;

/** Magnification that shows the photograph at 1:1 natural pixels (object-fit: contain), capped at MAX_ZOOM. */
function naturalZoomFor(img: HTMLImageElement): number {
  const cs = getComputedStyle(img);
  const boxW = img.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
  const boxH = img.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
  if (!img.naturalWidth || !img.naturalHeight || boxW <= 0 || boxH <= 0) return 1;
  const fit = Math.min(boxW / img.naturalWidth, boxH / img.naturalHeight);
  return Math.max(1, Math.min(MAX_ZOOM, 1 / fit));
}

function Lightbox({ images, title, start, onClose }: { images: string[]; title: string; start: number; onClose: () => void }) {
  const [index, setIndex] = useState(start);
  const [zoomed, setZoomed] = useState(false);
  const [origin, setOrigin] = useState('50% 50%');
  const [zoomFailed, setZoomFailed] = useState<Record<number, boolean>>({});
  const [maxZoom, setMaxZoom] = useState(1);
  const closeRef = useRef<HTMLButtonElement>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);

  const [displayFailed, setDisplayFailed] = useState<Record<number, boolean>>({});
  const display = displayFailed[index] ? PRODUCT_IMAGE_PLACEHOLDER : images[index]!;
  const zoomSrc = zoomFailed[index] ? null : zoomVariantUrl(display);
  const canZoom = maxZoom > 1.05;

  const measure = useCallback(() => {
    if (imgRef.current) setMaxZoom(naturalZoomFor(imgRef.current));
  }, []);

  useEffect(() => {
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [measure]);

  const go = useCallback(
    (delta: number) => {
      setZoomed(false);
      setMaxZoom(1);
      setIndex((i) => (i + delta + images.length) % images.length);
    },
    [images.length]
  );

  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    closeRef.current?.focus();
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      if (e.key === 'ArrowRight') go(1);
      if (e.key === 'ArrowLeft') go(-1);
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = prev;
      document.removeEventListener('keydown', onKey);
      opener?.focus();
    };
  }, [go, onClose]);

  const pointAt = (e: React.MouseEvent<HTMLElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    setOrigin(`${((e.clientX - r.left) / r.width) * 100}% ${((e.clientY - r.top) / r.height) * 100}%`);
  };

  return (
    <div className="pdp-lightbox" role="dialog" aria-modal="true" aria-label={`${title} photographs`}>
      <div className="pdp-lightbox__bar">
        <span className="pdp-lightbox__count">
          {index + 1} / {images.length}
        </span>
        <button type="button" ref={closeRef} className="mrs-icon-btn pdp-lightbox__close" onClick={onClose} aria-label="Close">
          <CloseIcon size={22} />
        </button>
      </div>
      <div
        className={`pdp-lightbox__stage ${zoomed ? 'is-zoomed' : ''} ${canZoom ? '' : 'no-zoom'}`}
        onClick={(e) => {
          if (!canZoom) return;
          pointAt(e);
          setZoomed((z) => !z);
        }}
        onMouseMove={(e) => zoomed && pointAt(e)}
      >
        <img
          key={zoomSrc || display}
          ref={imgRef}
          src={zoomSrc || display}
          alt={`${title} — view ${index + 1}`}
          className="pdp-lightbox__img"
          data-zoom-variant={zoomSrc ? '' : undefined}
          style={{ transformOrigin: origin, transform: zoomed ? `scale(${maxZoom})` : undefined }}
          onLoad={measure}
          onError={() => {
            // No zoom file for this photograph: fall back to the display image (still capped at its natural size).
            if (zoomSrc) setZoomFailed((f) => ({ ...f, [index]: true }));
            else if (!displayFailed[index]) setDisplayFailed((f) => ({ ...f, [index]: true }));
          }}
        />
      </div>
      <p className="pdp-lightbox__hint">
        {!canZoom ? ' ' : zoomed ? 'Click to zoom out' : 'Click the photograph to zoom'}
      </p>
      {images.length > 1 && (
        <>
          <button type="button" className="pdp-lightbox__nav pdp-lightbox__nav--prev" onClick={() => go(-1)} aria-label="Previous photograph">
            <ChevronLeftIcon size={28} />
          </button>
          <button type="button" className="pdp-lightbox__nav pdp-lightbox__nav--next" onClick={() => go(1)} aria-label="Next photograph">
            <ChevronRightIcon size={28} />
          </button>
        </>
      )}
    </div>
  );
}
