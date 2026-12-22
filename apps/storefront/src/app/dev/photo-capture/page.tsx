/** Dev page for PhotoCapture component — demonstrates all modes and fallbacks. */
import React, { useState } from 'react';
import Link from 'next/link';
import { PhotoCapture, PhotoCaptureMode } from '@/components/photo-capture/PhotoCapture';

export default function PhotoCaptureDemo() {
  const params = new URLSearchParams(window.location.search);
  const mode = params.get('mode') as PhotoCaptureMode | undefined || 'selfie';
  const [consent, setConsent] = useState(false);

  return (
    <section className="mrs-section pdp-section" aria-labelledby="demo-title">
      <h2 id="demo-title" className="mrs-h2 mrs-center">
        PhotoCapture — Demo
      </h2>
      <p className="mrs-eyebrow mrs-center">Select a mode and capture a photo</p>

      <div className="mrs-grid mrs-grid--four mrs-center">
        {['selfie', 'hand', 'ear', 'neck', 'outfit', 'jewellery'].map((m) => (
          <Link
            key={m}
            href={`/?mode=${m}`}
            className="mrs-btn mrs-btn--outline mrs-btn--small mrs-mb-4"
          >
            {m}
          </Link>
        ))}
      </div>

      <p className="mrs-text mrs-center">
        {consent ? 'Consent given' : 'Consent required'}
      </p>

      {consent && (
        <PhotoCapture
          mode={mode}
          onCapture={(file, meta) => console.log('Captured:', file.name, 'size:', meta.width, 'x', meta.height, 'source:', meta.source)}
          onCancel={() => console.log('Cancelled')}
          requireConsent={false}
          consentText="I consent to capture and use my photos for design purposes."
        />
      )}

      <p className="mrs-text mrs-center">
        <small>
          Photos are processed client-side (resized to max 1024 px, JPEG 0.85 quality).
          No image data is sent to the server until capture is confirmed.
        </small>
      </p>
    </section>
  );
}