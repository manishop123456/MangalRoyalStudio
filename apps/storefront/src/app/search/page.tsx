'use client';

import React, { Suspense, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useStorefront } from '../../components/StorefrontShell';
import { ProductCard, ProductCardSkeleton } from '../../components/ProductCard';
import { SuggestedCollections } from '../../components/SuggestedCollections';
import { searchProducts } from '../../lib/storefront-helpers';

const PAGE_SIZE = 24;

function SearchContent() {
  const searchParams = useSearchParams();
  const urlQ = searchParams?.get('q') || '';
  const [query, setQuery] = useState(urlQ);
  const [page, setPage] = useState(1);
  const { products, productsLoading } = useStorefront();
  // Until the catalogue arrives, reserve the grid (no "nothing matched" message, no footer jump).
  const loading = productsLoading && products.length === 0;

  // Follow ?q= when a new search is submitted from the header while already on /search.
  useEffect(() => {
    setQuery(urlQ);
    setPage(1);
  }, [urlQ]);

  const results = useMemo(() => searchProducts(products, query), [products, query]);

  const totalPages = Math.ceil(results.length / PAGE_SIZE);

  return (
    <div style={{ maxWidth: '1440px', margin: '0 auto', padding: '48px 40px 80px' }}>
      <div style={{ textAlign: 'center', marginBottom: '36px' }}>
        <p className="mrs-section-eyebrow-script" style={{ fontSize: '46px' }}>
          Discover brilliance
        </p>
        <h1 className="mrs-section-heading-serif">SEARCH OUR CATALOGUE</h1>
        <div style={{ maxWidth: '560px', margin: '20px auto 0', display: 'flex', gap: '10px' }}>
          <input
            type="search"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setPage(1);
            }}
            placeholder="Search by ring, earring, bracelet, pendant, or SKU..."
            aria-label="Search the catalogue"
            style={{ flex: 1, padding: '12px 16px', border: '1px solid #D5CBC8', fontSize: '14px' }}
          />
        </div>
      </div>

      <div style={{ marginBottom: '20px', fontSize: '13px', color: '#6B5B5B' }}>
        {loading ? 'Searching the catalogue…' : `Showing ${results.length} matching ${results.length === 1 ? 'creation' : 'creations'}`}
      </div>

      {loading ? (
        <div className="mrs-grid" aria-busy="true">
          {Array.from({ length: 8 }).map((_, i) => (
            <ProductCardSkeleton key={i} />
          ))}
        </div>
      ) : results.length === 0 ? (
        <div style={{ textAlign: 'center', padding: '56px 20px', background: '#FAF6F2', border: '1px solid #E6E0DE' }}>
          <p style={{ fontSize: '16px', color: '#6B5B5B', marginBottom: '8px' }}>
            No jewellery pieces matched &ldquo;{query}&rdquo;.
          </p>
          <p style={{ fontSize: '14px', color: '#6B5B5B', marginBottom: '20px' }}>
            Try one of our collections, or ask the studio — many designs are made to order.
          </p>
          <SuggestedCollections />
          <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'center', gap: '10px' }}>
            <Link
              href="/collections/all"
              style={{
                padding: '10px 24px',
                background: 'var(--mrs-burgundy)',
                color: '#FFFFFF',
                fontSize: '12px',
                letterSpacing: '1.2px',
                textTransform: 'uppercase',
              }}
            >
              View All Jewellery
            </Link>
            <Link
              href="/pages/contact#appointment"
              style={{
                padding: '10px 24px',
                border: '1px solid var(--mrs-burgundy)',
                color: 'var(--mrs-burgundy)',
                fontSize: '12px',
                letterSpacing: '1.2px',
                textTransform: 'uppercase',
              }}
            >
              Ask the Studio
            </Link>
          </div>
        </div>
      ) : (
        <>
          <div className="mrs-grid">
            {results.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE).map((product) => (
              <ProductCard key={product.sku} product={product} />
            ))}
          </div>

          {results.length > PAGE_SIZE && (
            <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', gap: '14px', marginTop: '36px' }}>
              <button
                type="button"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                style={{ padding: '8px 16px', border: '1px solid #D5CBC8', background: '#FFFFFF', cursor: page <= 1 ? 'not-allowed' : 'pointer', opacity: page <= 1 ? 0.5 : 1 }}
              >
                ← Previous
              </button>
              <span style={{ fontSize: '13px', color: '#6B5B5B' }}>
                Page {page} of {totalPages}
              </span>
              <button
                type="button"
                disabled={page >= totalPages}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                style={{ padding: '8px 16px', border: '1px solid #D5CBC8', background: '#FFFFFF', cursor: page >= totalPages ? 'not-allowed' : 'pointer', opacity: page >= totalPages ? 0.5 : 1 }}
              >
                Next →
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}

export default function SearchPage() {
  return (
    <Suspense fallback={<div style={{ padding: '60px', textAlign: 'center' }}>Loading search...</div>}>
      <SearchContent />
    </Suspense>
  );
}
