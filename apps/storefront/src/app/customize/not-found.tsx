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
          background: '#7D132A',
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
