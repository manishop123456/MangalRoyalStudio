'use client';

import React from 'react';
import Link from 'next/link';
import { SafeImage } from '../../components/SafeImage';
import { useStorefront } from '../../components/StorefrontShell';
import { categoryTileImage, countByCategory, visibleCategories } from '../../lib/catalogue-nav';
import { productImageSources } from '../../lib/product-image-sources';

const TILE_SIZES = '(min-width: 1024px) 25vw, 50vw';

/** Collections index: only categories with ACTIVE pieces, with their real piece counts. */
export default function CollectionsIndexPage() {
  const { products, productsLoading } = useStorefront();
  const cats = visibleCategories(products, !productsLoading);
  const counts = countByCategory(products);
  return (
    <div className="mrs-container mrs-section">
      <p className="mrs-eyebrow mrs-center">Explore the catalogue</p>
      <h1 className="mrs-h2 mrs-section-title">Jewellery Collections</h1>
      <ul className="mrs-cat-row mrs-cat-row--index">
        <li>
          <Link href="/collections/all" className="mrs-cat-tile mrs-cat-tile--all">
            <span className="mrs-cat-tile__scrim mrs-cat-tile__scrim--solid">
              <span>
                <span className="mrs-cat-tile__name">All Jewellery</span>
                {products.length > 0 && <span className="mrs-cat-tile__count">{products.length} designs</span>}
              </span>
            </span>
          </Link>
        </li>
        {cats.map((cat) => (
          <li key={cat.handle}>
            <Link href={`/collections/${cat.handle}`} className="mrs-cat-tile">
              <span className="mrs-cat-tile__media mrs-shimmer">
                <SafeImage
                  src={categoryTileImage(cat, products)}
                  {...productImageSources(categoryTileImage(cat, products), TILE_SIZES)}
                  alt=""
                  width={400}
                  height={533}
                  decoding="async"
                  className="mrs-cat-tile__img"
                />
              </span>
              <span className="mrs-cat-tile__scrim">
                <span>
                  <span className="mrs-cat-tile__name">{cat.label}</span>
                  {counts.get(cat.handle) ? (
                    <span className="mrs-cat-tile__count">{counts.get(cat.handle)} designs</span>
                  ) : null}
                </span>
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
