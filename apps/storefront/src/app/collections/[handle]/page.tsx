'use client';

import React, { Suspense, useEffect, useMemo, useState } from 'react';
import { usePathname, useParams, useRouter, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { useStorefront } from '../../../components/StorefrontShell';
import { ProductCard } from '../../../components/ProductCard';
import { CHECKOUT_ENABLED, COLLECTION_BANNER_COPY } from '../../../lib/commerce-mode';
import { DIAMOND_SHAPE_LABELS } from '../../../lib/diamond-shapes';
import { getAvailableDiamondShapes, getVerifiedPurities } from '../../../lib/storefront-helpers';

function CollectionDetailContent() {
  const params = useParams<{ handle: string }>();
  const searchParams = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const handle = String(params?.handle || 'all').toLowerCase();
  const { products, productsLoading } = useStorefront();

  const urlShape = searchParams?.get('shape')?.toUpperCase() || 'ALL';
  const [selectedPurity, setSelectedPurity] = useState<string>('ALL');
  const [selectedShape, setSelectedShape] = useState<string>(urlShape);
  const [sortBy, setSortBy] = useState<string>('featured');
  const [page, setPage] = useState<number>(1);
  const pageSize = 24;

  // ?shape=ROUND pre-selects the Diamond Shape filter, including on client-side navigation between shapes.
  useEffect(() => {
    setSelectedShape(urlShape);
  }, [urlShape]);

  const changeShape = (shape: string) => {
    setSelectedShape(shape);
    const next = new URLSearchParams(searchParams?.toString() || '');
    if (shape === 'ALL') next.delete('shape');
    else next.set('shape', shape);
    const qs = next.toString();
    router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
  };

  // Filter options come from the data: only shapes ACTIVE pieces contain, only purities from real specs.
  const availableShapes = useMemo(() => Array.from(getAvailableDiamondShapes(products)), [products]);
  const verifiedPurities = useMemo(() => getVerifiedPurities(products), [products]);
  const shapeOptions = useMemo(() => {
    const opts = new Set(availableShapes);
    if (selectedShape !== 'ALL') opts.add(selectedShape);
    return Array.from(opts);
  }, [availableShapes, selectedShape]);

  const collectionTitle = useMemo(() => {
    if (handle === 'all') return 'All Fine Jewellery';
    if (handle === 'best-sellers') return 'Our Bestsellers';
    if (handle === 'under-15k') return 'Luxury Under ₹15,000';
    if (handle === '15k-to-25k') return 'Jewellery ₹15,000 – ₹25,000';
    if (handle === '25k-to-50k') return 'Jewellery ₹25,000 – ₹50,000';
    if (handle === '50k-and-above') return 'Signature Creations ₹50,000 & Above';
    return handle.replace(/-/g, ' ').toUpperCase();
  }, [handle]);

  useEffect(() => {
    setPage(1);
  }, [handle, selectedPurity, selectedShape, sortBy]);

  const filteredProducts = useMemo(() => {
    const list = products.filter((p) => {
      if (handle === 'best-sellers' && !p.isFeaturedBestseller) return false;
      const isPor = Boolean(p.priceOnRequest ?? p.priceBreakup?.priceOnRequest);
      if (isPor && ['under-15k', '15k-to-25k', '25k-to-50k', '50k-and-above'].includes(handle)) return false;
      if (handle === 'under-15k' && Number(p.currentShopifyPriceInr) >= 15000) return false;
      if (handle === '15k-to-25k') {
        const pr = Number(p.currentShopifyPriceInr);
        if (pr < 15000 || pr > 25000) return false;
      }
      if (handle === '25k-to-50k') {
        const pr = Number(p.currentShopifyPriceInr);
        if (pr < 25000 || pr > 50000) return false;
      }
      if (handle === '50k-and-above' && Number(p.currentShopifyPriceInr) < 50000) return false;
      if (
        !['all', 'best-sellers', 'under-15k', '15k-to-25k', '25k-to-50k', '50k-and-above'].includes(
          handle
        )
      ) {
        if (p.category.toLowerCase().replace(/\s+/g, '-') !== handle) return false;
      }

      if (selectedPurity !== 'ALL' && !(p.specificationVerified === true && p.metalPurity === selectedPurity)) {
        return false;
      }
      if (
        selectedShape !== 'ALL' &&
        !p.diamondComponents.some((d) => d.shape.toUpperCase() === selectedShape)
      ) {
        return false;
      }
      return true;
    });

    const por = (p: (typeof list)[number]) => Boolean(p.priceOnRequest ?? p.priceBreakup?.priceOnRequest);
    if (sortBy === 'price-asc') {
      // "Price on request" items have no numeric price: always list them after priced pieces.
      list.sort(
        (a, b) =>
          Number(por(a)) - Number(por(b)) || Number(a.currentShopifyPriceInr) - Number(b.currentShopifyPriceInr)
      );
    } else if (sortBy === 'price-desc') {
      list.sort(
        (a, b) =>
          Number(por(a)) - Number(por(b)) || Number(b.currentShopifyPriceInr) - Number(a.currentShopifyPriceInr)
      );
    } else if (sortBy === 'title-asc') {
      list.sort((a, b) => a.title.localeCompare(b.title));
    }
    return list;
  }, [products, handle, selectedPurity, selectedShape, sortBy]);

  return (
    <div className="mrs-collection-page">
      <div style={{ marginBottom: '12px', fontSize: '12px', color: '#6B5B5B' }}>
        <Link href="/">Home</Link> / <Link href="/collections">Collections</Link> /{' '}
        <span style={{ color: '#190303' }}>{collectionTitle}</span>
      </div>

      <div
        style={{
          background: '#F8E1CF',
          padding: '40px 32px',
          marginBottom: '36px',
          textAlign: 'center',
        }}
      >
        <p className="mrs-section-eyebrow-script" style={{ fontSize: '46px' }}>
          Mangal Royal Studio
        </p>
        <h1 className="mrs-section-heading-serif">{collectionTitle}</h1>
        <p style={{ fontSize: '14px', color: '#3E3E3E', maxWidth: '640px', margin: '10px auto 0' }}>
          {COLLECTION_BANNER_COPY}
        </p>
      </div>

      {/* FILTER & SORT TOOLBAR */}
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: '16px',
          paddingBottom: '20px',
          marginBottom: '32px',
          borderBottom: '1px solid #E6E0DE',
        }}
      >
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '12px', alignItems: 'center' }}>
          {verifiedPurities.length > 0 && (
            <label style={{ fontSize: '12px', textTransform: 'uppercase', letterSpacing: '1px' }}>
              Purity:{' '}
              <select
                value={selectedPurity}
                onChange={(e) => setSelectedPurity(e.target.value)}
                style={{ padding: '8px 12px', border: '1px solid #D5CBC8', marginLeft: '6px' }}
              >
                <option value="ALL">All Purities</option>
                {verifiedPurities.map((purity) => (
                  <option key={purity} value={purity}>
                    {purity === '950_PLATINUM' ? 'Pt 950' : `${purity} Gold`}
                  </option>
                ))}
              </select>
            </label>
          )}

          {shapeOptions.length > 0 && (
            <label style={{ fontSize: '12px', textTransform: 'uppercase', letterSpacing: '1px' }}>
              Diamond Shape:{' '}
              <select
                value={selectedShape}
                onChange={(e) => changeShape(e.target.value)}
                style={{ padding: '8px 12px', border: '1px solid #D5CBC8', marginLeft: '6px' }}
              >
                <option value="ALL">All Shapes</option>
                {shapeOptions.map((shape) => (
                  <option key={shape} value={shape}>
                    {DIAMOND_SHAPE_LABELS[shape] || shape.charAt(0) + shape.slice(1).toLowerCase()}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '16px' }}>
          <span style={{ fontSize: '13px', color: '#6B5B5B' }}>
            {filteredProducts.length} {filteredProducts.length === 1 ? 'creation' : 'creations'}
          </span>
          <label style={{ fontSize: '12px', textTransform: 'uppercase', letterSpacing: '1px' }}>
            Sort By:{' '}
            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value)}
              style={{ padding: '8px 12px', border: '1px solid #D5CBC8', marginLeft: '6px' }}
            >
              <option value="featured">Featured</option>
              {CHECKOUT_ENABLED && <option value="price-asc">Price: Low to High</option>}
              {CHECKOUT_ENABLED && <option value="price-desc">Price: High to Low</option>}
              <option value="title-asc">Alphabetically: A–Z</option>
            </select>
          </label>
        </div>
      </div>

      {productsLoading && filteredProducts.length === 0 ? (
        <div className="mrs-product-grid" aria-busy="true" aria-label="Loading collection">
          {Array.from({ length: 8 }).map((_, idx) => (
            <div key={idx} className="pc-skeleton">
              <div className="pc-skeleton__media mrs-skeleton-box" />
              <div className="pc-skeleton__line mrs-skeleton-box" />
              <div className="pc-skeleton__line pc-skeleton__line--short mrs-skeleton-box" />
            </div>
          ))}
        </div>
      ) : filteredProducts.length === 0 ? (
        <div style={{ textAlign: 'center', padding: '64px 20px' }}>
          <p style={{ fontSize: '16px', color: '#6B5B5B', marginBottom: '20px' }}>
            No jewellery pieces matched your selected filters.
          </p>
          <button
            type="button"
            onClick={() => {
              setSelectedPurity('ALL');
              changeShape('ALL');
            }}
            className="mrs-btn-primary"
          >
            Reset Filters
          </button>
        </div>
      ) : (
        <>
          <div className="mrs-product-grid">
            {filteredProducts
              .slice((page - 1) * pageSize, page * pageSize)
              .map((product) => (
                <ProductCard key={product.sku} product={product} />
              ))}
          </div>

          {filteredProducts.length > pageSize && (
            <div
              style={{
                display: 'flex',
                justifyContent: 'center',
                alignItems: 'center',
                gap: '14px',
                marginTop: '40px',
              }}
            >
              <button
                type="button"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                style={{
                  padding: '8px 16px',
                  border: '1px solid #D5CBC8',
                  background: '#FFFFFF',
                  cursor: page <= 1 ? 'not-allowed' : 'pointer',
                  opacity: page <= 1 ? 0.5 : 1,
                }}
              >
                ← Previous
              </button>
              <span style={{ fontSize: '13px', color: '#6B5B5B' }}>
                Page {page} of {Math.ceil(filteredProducts.length / pageSize)}
              </span>
              <button
                type="button"
                disabled={page >= Math.ceil(filteredProducts.length / pageSize)}
                onClick={() =>
                  setPage((p) => Math.min(Math.ceil(filteredProducts.length / pageSize), p + 1))
                }
                style={{
                  padding: '8px 16px',
                  border: '1px solid #D5CBC8',
                  background: '#FFFFFF',
                  cursor:
                    page >= Math.ceil(filteredProducts.length / pageSize)
                      ? 'not-allowed'
                      : 'pointer',
                  opacity: page >= Math.ceil(filteredProducts.length / pageSize) ? 0.5 : 1,
                }}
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

export default function CollectionDetailPage() {
  return (
    <Suspense fallback={<div style={{ padding: '60px', textAlign: 'center' }}>Loading collection...</div>}>
      <CollectionDetailContent />
    </Suspense>
  );
}
