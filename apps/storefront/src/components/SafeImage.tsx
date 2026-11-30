'use client';

import React, { useEffect, useRef, useState } from 'react';
import { PRODUCT_IMAGE_PLACEHOLDER } from '../lib/storefront-data';

export interface SafeImageProps extends React.ImgHTMLAttributes<HTMLImageElement> {
  fallbackSrc?: string;
  hideOnError?: boolean;
}

/**
 * <img> that swaps to a neutral placeholder when the photograph fails, and sets data-loaded once it has
 * rendered (so a parent can stop its shimmer placeholder). Images that finished loading before hydration —
 * common with server-rendered HTML — are detected on mount, since their load event has already fired.
 */
export function SafeImage({
  src,
  srcSet,
  sizes,
  fallbackSrc = PRODUCT_IMAGE_PLACEHOLDER,
  hideOnError = false,
  onError,
  onLoad,
  alt,
  ...rest
}: SafeImageProps) {
  const [errored, setErrored] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const ref = useRef<HTMLImageElement>(null);

  useEffect(() => {
    setErrored(false);
    const img = ref.current;
    setLoaded(Boolean(img && img.complete && img.naturalWidth > 0));
  }, [src]);

  const effectiveSrc = !src || errored ? fallbackSrc : src;
  const effectiveSrcSet = !src || errored ? undefined : srcSet;
  const effectiveSizes = !src || errored ? undefined : sizes;

  if (hideOnError && errored) {
    return null;
  }

  return (
    <img
      {...rest}
      ref={ref}
      src={effectiveSrc}
      srcSet={effectiveSrcSet}
      sizes={effectiveSizes}
      alt={alt ?? ''}
      data-loaded={loaded ? '' : undefined}
      onError={(e) => {
        if (!errored) {
          setErrored(true);
        }
        onError?.(e);
      }}
      onLoad={(e) => {
        const img = e.currentTarget;
        if (!errored && (img.naturalWidth === 0 || img.naturalHeight === 0)) {
          setErrored(true);
        } else {
          setLoaded(true);
        }
        onLoad?.(e);
      }}
    />
  );
}
