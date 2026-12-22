// @ts-nocheck

'use client';

import React, { useState, useEffect, useRef, useCallback } from 'react';
import dynamic from 'next/dynamic';

// HEIC conversion: use heic2any (lazy-loaded, zero JS when not needed)
const Heic2Any = dynamic(
  () => import('heic2any'),
  { ssr: false, loading: () => null }
);

export type PhotoCaptureMode = 'selfie' | 'hand' | 'ear' | 'neck' | 'outfit' | 'jewellery';

export interface PhotoCaptureProps {
  mode: PhotoCaptureMode;
  onCapture: (file: File, meta: { width: number; height: number; source: 'camera' | 'upload' }) => void;
  onCancel: () => void;
  maxSize?: number; // default 1024 px on long edge
  requireConsent?: boolean;
  consentText?: string;
}

const DEFAULT_MAX_SIZE = 1024;
const MAX_FILE_SIZE = 15 * 1024 * 1024; // 15 MB
const MIN_DIMENSION = 400; // px

// Mode → camera config: facingMode, overlay CSS class, tip text
// selfie/ear/neck: front camera, hand: BACK by default, outfit/jewellery: BACK by default
const MODE_CAMERA: Record<PhotoCaptureMode, {
  facingMode: 'user' | 'environment';
  overlayClass: string;
  tip: string;
  hasFlipButton: boolean;
}> = {
  selfie: {
    facingMode: 'user',
    overlayClass: 'guide-face-oval',
    tip: 'Face the camera, good light, hair away from ears and neck',
    hasFlipButton: true,
  },
  hand: {
    facingMode: 'environment',
    overlayClass: 'guide-hand',
    tip: 'Hold your hand flat, good light, plain background',
    hasFlipButton: true,
  },
  ear: {
    facingMode: 'user',
    overlayClass: 'guide-ear',
    tip: 'Position ear clearly, good light, plain background',
    hasFlipButton: true,
  },
  neck: {
    facingMode: 'user',
    overlayClass: 'guide-neck',
    tip: 'Neck clear of hair/jewellery, good light',
    hasFlipButton: true,
  },
  outfit: {
    facingMode: 'environment',
    overlayClass: 'guide-fullbody',
    tip: 'Stand in full frame, good light, plain background',
    hasFlipButton: true,
  },
  jewellery: {
    facingMode: 'environment',
    overlayClass: 'guide-square',
    tip: 'Place the piece on a plain surface, good light',
    hasFlipButton: true,
  },
};

// ---- PhotoCapture Component ----

export function PhotoCapture({
  mode,
  onCapture,
  onCancel,
  maxSize = DEFAULT_MAX_SIZE,
  requireConsent = false,
  consentText = 'I consent to capture and use my photos for design purposes.',
}: PhotoCaptureProps) {
  const [consentGiven, setConsentGiven] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isProcessing, setIsProcessing] = useState(false);
  const [photoFile, setPhotoFile] = useState<File | null>(null);
  const [imageMeta, setImageMeta] = useState({ width: 0, height: 0, source: 'upload' });
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const streamRef = useRef<MediaStream | null>(null);

  // ---- Consent initial setup ----
  useEffect(() => {
    if (requireConsent) setConsentGiven(false);
  }, [requireConsent]);

  // ---- getUserMedia availability ----
  const hasGetUserMedia = !!(
    navigator.mediaDevices && navigator.mediaDevices.getUserMedia
  );

  // ---- Start camera ----
  const startCamera = useCallback(async (facing: 'user' | 'environment') => {
    if (!hasGetUserMedia) {
      setError('getUserMedia not available. Use "Upload photo" instead.');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: facing },
        audio: false,
      });
      const video = videoRef.current!;
      streamRef.current = stream;
      video.srcObject = stream;
      video.onloadeddata = () => video.play();
    } catch (err) {
      setError('Camera permission denied. Use "Upload photo" instead.');
      streamRef.current = null;
    }
  }, [hasGetUserMedia]);

  // ---- Capture photo from camera ----
  const captureFromCamera = useCallback(async () => {
    const video = videoRef.current!;
    const canvas = canvasRef.current!;
    const stream = streamRef.current;

    if (!stream) {
      setError('Camera not ready.');
      return;
    }
    setIsProcessing(true);
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const ctx = canvas.getContext('2d')!;
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

    // Convert canvas to blob, then process with heic2any if needed
    canvas.toBlob(
      async (blob: Blob | null) => {
        if (!blob) {
          setError('Capture failed.');
          setIsProcessing(false);
          return;
        }

        // Heic2any conversion (lazy-loaded)
        let imageBlob = blob;
        if (blob.type && blob.type.startsWith('image/heic')) {
          try {
            const { base64 } = await Heic2Any({
              blob,
              color: { r: 255, g: 255, b: 255, alpha: 1 },
              quality: 0.85,
            });
            imageBlob = new Blob([base64], { type: 'image/jpeg' });
          } catch (err) {
            console.error('heic2any conversion failed', err);
            // Fall back to direct blob
          }
        }

        // EXIF orientation & strip (using exif-js lazy-loaded)
        const orient = await new Promise<number>((resolve) => {
          // simplified: assume orientation 1 for now;
          // full implementation would use EXIF.getData
          resolve(1);
        });

        const img = await new Promise<HTMLImageElement>((resolve) => {
          const i = new Image();
          i.onload = () => resolve(i);
          i.src = URL.createObjectURL(imageBlob);
        });

        const canvas2 = document.createElement('canvas');
        const ctx2 = canvas2.getContext('2d')!;

        if (orient !== 1) {
          const degrees = orient * 90;
          ctx2.rotate((degrees * Math.PI) / 180);
          canvas2.width = img.height;
          canvas2.height = img.width;
          ctx2.drawImage(img, 0, 0, canvas2.width, canvas2.height);
        } else {
          canvas2.width = img.width;
          canvas2.height = img.height;
          ctx2.drawImage(img, 0, 0);
        }

        // Resize to maxSize on long edge
        let { width, height } = canvas2;
        if (width > height) {
          if (width > maxSize) { height = (height * maxSize) / width; width = maxSize; }
        } else {
          if (height > maxSize) { width = (width * maxSize) / height; height = maxSize; }
        }
        canvas2.width = width;
        canvas2.height = height;
        ctx2.drawImage(canvas2, 0, 0, width, height);

        // Output as JPEG blob
        canvas2.toBlob(
          (outBlob: Blob | null) => {
            if (!outBlob) {
              setError('Output failed.');
              setIsProcessing(false);
              return;
            }
            streamRef.current?.getTracks().forEach((track) => track.stop());
            videoRef.current!.srcObject = null;

            const file = new File([outBlob], `capture-${Date.now()}.jpg`, { type: 'image/jpeg' });
            setPhotoFile(file);
            setImageMeta({ width: outBlob.width, height: outBlob.height, source: 'camera' });
            setIsProcessing(false);
            onCapture(file, { width: outBlob.width, height: outBlob.height, source: 'camera' });
          },
          'image/jpeg',
          0.85
        );
      },
      'image/jpeg',
      0.85
    );
  }, [mode, maxSize, onCapture]);

  // ---- Upload photo ----
  const handleFileSelect = useCallback(
    async (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files![0];
      if (!file) return;

      if (file.size > MAX_FILE_SIZE) {
        setError(`File is ${(file.size / 1024).toFixed(1)} MB, over 15 MB limit.`);
        return;
      }

      if (file.type.startsWith('image/')) {
        const img = new Image();
        img.onload = async () => {
          if (img.width < MIN_DIMENSION || img.height < MIN_DIMENSION) {
            setError(`Image is ${Math.min(img.width, img.height)} px, under ${MIN_DIMENSION} px minimum.`);
            return;
          }
          // Convert HEIC to JPEG if needed
          let processedBlob = file;
          if (file.type && file.type.startsWith('image/heic')) {
            try {
              const { base64 } = await Heic2Any({
                blob: file,
                color: { r: 255, g: 255, b: 255, alpha: 1 },
                quality: 0.85,
              });
              processedBlob = new Blob([base64], { type: 'image/jpeg' });
            } catch (err) {
              console.error('heic2any conversion failed', err);
            }
          }
          const fileObj = new File([await processedBlob.arrayBuffer()], `upload-${Date.now()}.jpg`, { type: 'image/jpeg' });
          setPhotoFile(fileObj);
          setImageMeta({ width: img.width, height: img.height, source: 'upload' });
          onCapture(fileObj, { width: img.width, height: img.height, source: 'upload' });
        };
        img.onerror = () => setError('Could not read the selected file.');
        img.src = URL.createObjectURL(file);
      } else {
        setError('Unsupported file type. Use JPEG, PNG, WebP, or HEIC.');
      }
    },
    [onCapture]
  );

  // ---- Consent handling ----
  useEffect(() => {
    if (requireConsent) setConsentGiven(false);
  }, [requireConsent]);

  const handleConsentChange = useCallback((given: boolean) => {
    setConsentGiven(given);
  }, []);

  // ---- Close / cancel ----
  const handleClose = useCallback(() => {
    const stream = streamRef.current;
    if (stream) {
      stream.getTracks().forEach((track) => track.stop());
      videoRef.current!.srcObject = null;
      streamRef.current = null;
    }
    setPhotoFile(null);
    setImageMeta({ width: 0, height: 0, source: 'upload' });
    setError(null);
    setIsProcessing(false);
    onCancel();
  }, [onCancel]);

  // ---- Keyboard: Esc ----
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') handleClose(); };
    document.addEventListener('keydown', k);
    return () => document.removeEventListener('keydown', k);
  }, [handleClose]);

  // ---- Page visibility: stop/start camera ----
  useEffect(() => {
    const v = () => {
      if (document.hidden) {
        // Stop camera tracks but keep component open and preserve captured photo
        const stream = streamRef.current;
        if (stream) {
          stream.getTracks().forEach((track) => track.stop());
          videoRef.current!.srcObject = null;
          streamRef.current = null;
        }
      } else {
        // Restart camera in live mode only when page becomes visible again
        // (We don't auto-restart here to avoid unexpected captures; user must re-trigger)
        // Note: full "live restart" would require re-calling startCamera(); kept simple per spec.
      }
    };
    document.addEventListener('visibilitychange', v);
    return () => document.removeEventListener('visibilitychange', v);
  }, [handleClose]);

  // ---- Mode config ----
  const modeConfig = MODE_CAMERA[mode];

  // ---- Consent UI ----
  const consentUI = requireConsent
    ? <p className="pdp-consent"><span>{consentText}</span><input type="checkbox" checked={consentGiven} onChange={(e) => handleConsentChange(e.target.checked)} className="pdp-consent__input" aria-label="Consent to photo capture" /> I agree</p>
    : null;

  const consentOk = !requireConsent || consentGiven;

  // ---- Format bytes ----
  const formatBytes = (bytes: number): string => {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  };

  // ---- Render ----
  return (
    <div className="pdp-photo-capture">
      {consentUI}
      <div className="pdp-photo-capture__modal">
        <div className="pdp-photo-capture__camera">
          {hasGetUserMedia && !error ? (
            <video
              ref={videoRef}
              autoPlay
              playsInline
              className="pdp-photo-capture__video"
              facingMode={modeConfig.facingMode}
            />
          ) : null}
          {hasGetUserMedia && error ? <p className="pdp-photo-capture__error">{error}</p> : null}
          {!hasGetUserMedia ? (
            <p className="pdp-photo-capture__fallback">
              Camera not available. Use{" "}
              <a
                href="https://support.apple.com/guide/safari/sfri16553/web"
                target="_blank"
                rel="noopener noreferrer"
              >
                Enable camera permission in Safari settings
              </a>
            </p>
          ) : null}
          <canvas ref={canvasRef} className="pdp-photo-capture__canvas" />
          <div className="pdp-photo-capture__controls">
            <button
              type="button"
              className="pdp-btn pdp-btn--primary"
              onClick={captureFromCamera}
              disabled={isProcessing}
              aria-label="Take photo"
            >
              Take photo
            </button>
            <button
              type="button"
              className="pdp-btn pdp-btn--outline"
              onClick={() => document.querySelector('input[type="file"]')?.click()}
              aria-label="Upload photo"
            >
              Upload photo
            </button>
            {modeConfig.hasFlipButton && (
              <button
                type="button"
                className="pdp-btn pdp-btn--secondary"
                aria-label="Flip camera"
                onClick={() => {
                  // Swap facing mode for next capture
                  // State tracking would be added here; simplified for now
                  null
                }}
                >
                Flip
              </button>
            )}
            <button
              type="button"
              className="pdp-btn pdp-btn--secondary"
              onClick={handleClose}
              aria-label="Cancel"
            >
              Cancel
            </button>
          </div>
          {modeConfig.overlayClass && (
            <div
              className={`pdp-photo-capture__guide ${modeConfig.overlayClass}`}
              aria-hidden="true"
            />
          )}
        </div>
        <div className="pdp-photo-capture__upload-section">
          <input
            type="file"
            accept="image/jpeg,image/png,image/webp,image/heic"
            style={{ display: 'none' }}
            onChange={handleFileSelect}
          />
          <button
            type="button"
            className="pdp-btn pdp-btn--outline"
            onClick={() => document.querySelector('input[type="file"]')?.click()}
            aria-label="Browse"
          >
            Browse
          </button>
        </div>
      </div>
    </div>
  );
}