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
 * If a srcSet candidate fails, it first retries plain `src` and shows the placeholder only if that fails too.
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
  const [srcSetFailed, setSrcSetFailed] = useState(false);
  const ref = useRef<HTMLImageElement>(null);

  useEffect(() => {
    setErrored(false);
    setSrcSetFailed(false);
    const img = ref.current;
    const ok = Boolean(img && img.complete && img.naturalWidth > 0);
    setLoaded(ok);
    // A srcSet candidate that failed before hydration (its error event never reached React): drop the srcSet
    // so the browser retries plain src.
    if (img && img.complete && !ok && srcSet) setSrcSetFailed(true);
  }, [src, srcSet]);

  const useSrcSet = Boolean(src) && !errored && !srcSetFailed;
  const effectiveSrc = !src || errored ? fallbackSrc : src;
  const effectiveSrcSet = useSrcSet ? srcSet : undefined;
  const effectiveSizes = useSrcSet ? sizes : undefined;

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
        if (effectiveSrcSet) {
          // The candidate the browser chose (e.g. a missing high-DPI file) failed: retry with plain src first.
          setSrcSetFailed(true);
          return;
        }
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
