'use client';

import React, { useEffect, useRef, useState } from 'react';
import { CloseIcon } from './chrome/icons';

/**
 * "View in 3D" dialog. @google/model-viewer (~1 MB with three.js) is imported only when this dialog opens,
 * so product pages pay nothing until the customer asks for 3D.
 *
 * Look (chosen on close-ups of 3 rings, 2026-12-22): our own soft "jewellery tent" HDR (white dome, softboxes,
 * a few dark flags so diamond facets read as crisp light/dark), ACES tone mapping, exposure 1.1. The GLBs carry
 * KHR_materials_transmission / ior 2.42 / dispersion for the stones, which model-viewer 4 renders.
 */
export const VIEWER_LOOK = {
  environmentImage: '/3d/studio-tent.hdr',
  toneMapping: 'aces' as const,
  exposure: '1.1',
  shadowIntensity: '0.6',
};

export default function ModelViewerDialog({
  glbUrl,
  posterUrl,
  title,
  onClose,
}: {
  glbUrl: string;
  posterUrl: string | null;
  title: string;
  onClose: () => void;
}) {
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);
  const viewerRef = useRef<HTMLElement | null>(null);
  const closeRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    let alive = true;
    import('@google/model-viewer')
      .then(() => alive && setReady(true))
      .catch(() => alive && setFailed(true));
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = prev;
    };
  }, [onClose]);

  useEffect(() => {
    const el = viewerRef.current;
    if (!el) return;
    const onError = () => setFailed(true);
    el.addEventListener('error', onError);
    return () => el.removeEventListener('error', onError);
  }, [ready]);

  return (
    <div className="pdp-3d" role="dialog" aria-modal="true" aria-label={`${title} in 3D`} data-testid="pdp-3d-dialog" onClick={onClose}>
      <div className="pdp-3d__panel" onClick={(e) => e.stopPropagation()}>
        <div className="pdp-3d__head">
          <span className="pdp-3d__title">{title}</span>
          <button ref={closeRef} type="button" className="pdp-3d__close" onClick={onClose} aria-label="Close 3D view">
            <CloseIcon size={20} />
          </button>
        </div>
        <div className="pdp-3d__stage">
          {failed ? (
            <div className="pdp-3d__fallback" data-testid="pdp-3d-failed">
              {posterUrl ? <img src={posterUrl} alt={title} /> : null}
              <p>3D view couldn&apos;t load on this device. The photographs show the piece exactly.</p>
            </div>
          ) : ready ? (
            <model-viewer
              ref={viewerRef as React.Ref<HTMLElement>}
              data-testid="pdp-3d-viewer"
              src={glbUrl}
              poster={posterUrl ?? undefined}
              alt={`3D model of ${title}`}
              camera-controls=""
              auto-rotate=""
              auto-rotate-delay="1500"
              rotation-per-second="18deg"
              touch-action="pan-y"
              interaction-prompt="auto"
              environment-image={VIEWER_LOOK.environmentImage}
              tone-mapping={VIEWER_LOOK.toneMapping}
              exposure={VIEWER_LOOK.exposure}
              shadow-intensity={VIEWER_LOOK.shadowIntensity}
              camera-orbit="20deg 70deg auto"
              min-camera-orbit="auto auto auto"
              className="pdp-3d__viewer"
            />
          ) : (
            <div className="pdp-3d__loading">
              {posterUrl ? <img src={posterUrl} alt="" /> : null}
              <span>Loading 3D…</span>
            </div>
          )}
        </div>
        <p className="pdp-3d__note">
          Drag to turn, pinch or scroll to zoom. 3D preview for shape and setting; colour and sparkle are best judged
          from the photographs.
        </p>
      </div>
    </div>
  );
}
