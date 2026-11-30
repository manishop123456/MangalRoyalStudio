'use client';

// Client component on purpose: a server not-found boundary is serialised (with its text) into the RSC payload
// of every page in this segment, so crawlers reading raw HTML of a real product would see "Creation Not Found".
// As a client component only a module reference is embedded; the text renders only on an actual 404.
import Link from 'next/link';

/** Shown (with HTTP 404) when a product is hidden (DRAFT/ARCHIVED) or does not exist. */
export default function CreationNotFound() {
  return (
    <div className="mrs-section-pad" style={{ textAlign: 'center', padding: '72px 20px' }}>
      <h1 className="mrs-section-heading-serif" style={{ marginBottom: '12px' }}>
        Creation Not Found
      </h1>
      <p style={{ color: '#6B5B5B', marginBottom: '24px' }}>
        We could not locate this jewellery piece. It may no longer be available.
      </p>
      <Link
        href="/collections/all"
        style={{
          display: 'inline-block',
          padding: '12px 28px',
          background: 'var(--mrs-burgundy)',
          color: '#FFFFFF',
          fontSize: '12px',
          letterSpacing: '1.2px',
          textTransform: 'uppercase',
        }}
      >
        Browse All Jewellery
      </Link>
    </div>
  );
}
