'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import type { JewelleryProductSpec } from '@mrs/shared';
import { useStorefront } from '../../../components/StorefrontShell';
import { ProductCard, ProductCardSkeleton } from '../../../components/ProductCard';
import { SuggestedCollections } from '../../../components/SuggestedCollections';
import { CloseIcon, MinusIcon, PlusIcon } from '../../../components/chrome/icons';
import { CHECKOUT_ENABLED } from '../../../lib/commerce-mode';
import { DIAMOND_SHAPE_LABELS } from '../../../lib/diamond-shapes';
import { collectionMetaTitle } from '../../../lib/collection-titles';
import { getAvailableDiamondShapes, getVerifiedPurities } from '../../../lib/storefront-helpers';
import { categoryHandleOf, NAV_CATEGORIES, visibleCategories } from '../../../lib/catalogue-nav';
import {
  baseCollection,
  COLLECTION_PAGE_SIZE,
  effectiveCategories,
  filterCollection,
  isCategoryHandle,
  parseCategoryParam,
  type CollectionSort,
} from '../../../lib/collection-filter';

const SORT_OPTIONS: { value: CollectionSort; label: string }[] = [
  { value: 'featured', label: 'Featured' },
  { value: 'title-asc', label: 'Name: A–Z' },
  // Price sorting only exists when prices are live (never in Catalogue & Studio Enquiry mode).
  ...(CHECKOUT_ENABLED
    ? ([
        { value: 'price-asc', label: 'Price: Low to High' },
        { value: 'price-desc', label: 'Price: High to Low' },
      ] as { value: CollectionSort; label: string }[])
    : []),
];

/* ------------------------------------------------------------------ Bottom sheet (mobile) */

function Sheet({ title, onClose, children, footer }: { title: string; onClose: () => void; children: React.ReactNode; footer?: React.ReactNode }) {
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    closeRef.current?.focus();
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = prev;
      document.removeEventListener('keydown', onKey);
    };
  }, [onClose]);
  return (
    <div className="mrs-sheet" onClick={onClose}>
      <div className="mrs-sheet__panel" role="dialog" aria-modal="true" aria-label={title} onClick={(e) => e.stopPropagation()}>
        <div className="mrs-sheet__head">
          <h2 className="mrs-sheet__title">{title}</h2>
          <button type="button" ref={closeRef} className="mrs-icon-btn" onClick={onClose} aria-label="Close">
            <CloseIcon size={20} />
          </button>
        </div>
        <div className="mrs-sheet__body">{children}</div>
        {footer && <div className="mrs-sheet__foot">{footer}</div>}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ Filter accordion */

function FilterSection({ title, children, defaultOpen = true }: { title: string; children: React.ReactNode; defaultOpen?: boolean }) {
  const [open, setOpen] = useState(defaultOpen);
  const id = `filter-${title.replace(/\s+/g, '-').toLowerCase()}`;
  return (
    <div className="mrs-filter">
      <button type="button" className="mrs-filter__toggle" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
        <span>{title}</span>
        {open ? <MinusIcon size={16} /> : <PlusIcon size={16} />}
      </button>
      <div id={id} className="mrs-filter__body" hidden={!open}>
        {children}
      </div>
    </div>
  );
}

function CheckOption({ label, count, checked, onChange }: { label: string; count?: number; checked: boolean; onChange: () => void }) {
  return (
    <label className="mrs-check">
      <input type="checkbox" checked={checked} onChange={onChange} />
      <span className="mrs-check__box" aria-hidden="true" />
      <span className="mrs-check__label">{label}</span>
      {count !== undefined && <span className="mrs-check__count">{count}</span>}
    </label>
  );
}

/* ------------------------------------------------------------------ Page */

export default function CollectionClient({
  handle,
  initialProducts,
  initialTotal,
}: {
  handle: string;
  initialProducts: JewelleryProductSpec[];
  initialTotal: number | null;
}) {
  const searchParams = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const { products, productsLoading } = useStorefront();
  const live = products.length > 0;

  const urlShape = searchParams?.get('shape')?.toUpperCase() || 'ALL';
  const urlCategories = useMemo(() => parseCategoryParam(searchParams?.get('category')), [searchParams]);
  const [purity, setPurity] = useState('ALL');
  const [sort, setSort] = useState<CollectionSort>('featured');
  const [page, setPage] = useState(1);
  const [sheet, setSheet] = useState<'filter' | 'sort' | null>(null);
  const gridTop = useRef<HTMLDivElement>(null);

  const query = useMemo(
    () => ({ handle, categories: urlCategories, shape: urlShape, purity, sort }),
    [handle, urlCategories, urlShape, purity, sort]
  );
  const activeCats = effectiveCategories(query);

  useEffect(() => setPage(1), [handle, urlCategories, urlShape, purity, sort]);

  // Facet options come from the data: categories with pieces, shapes ACTIVE pieces contain, verified purities.
  const base = useMemo(() => baseCollection(products, handle), [products, handle]);
  const categoryOptions = useMemo(() => {
    const counts = new Map<string, number>();
    for (const p of base) counts.set(categoryHandleOf(p), (counts.get(categoryHandleOf(p)) || 0) + 1);
    return visibleCategories(products, live)
      .map((c) => ({ ...c, count: counts.get(c.handle) || 0 }))
      .filter((c) => c.count > 0 || activeCats.includes(c.handle));
  }, [base, products, live, activeCats]);
  const shapeOptions = useMemo(() => {
    const s = getAvailableDiamondShapes(products);
    if (urlShape !== 'ALL') s.add(urlShape);
    return Array.from(s);
  }, [products, urlShape]);
  const purityOptions = useMemo(() => getVerifiedPurities(products), [products]);

  const filtered = useMemo(() => filterCollection(products, query), [products, query]);
  const total = live ? filtered.length : initialTotal;
  const pageCount = Math.max(1, Math.ceil(filtered.length / COLLECTION_PAGE_SIZE));
  const visible = live ? filtered.slice((page - 1) * COLLECTION_PAGE_SIZE, page * COLLECTION_PAGE_SIZE) : initialProducts;
  const showSkeleton = !live && visible.length === 0 && productsLoading;

  const title = collectionMetaTitle(handle);
  // Only real facet values count (an empty or unknown category route such as /collections/bangles is not a filter).
  const knownActiveCats = activeCats.filter((c) => NAV_CATEGORIES.some((n) => n.handle === c));
  const activeFilterCount = knownActiveCats.length + (urlShape !== 'ALL' ? 1 : 0) + (purity !== 'ALL' ? 1 : 0);
  const baseHandle = handle === 'best-sellers' ? 'best-sellers' : isCategoryHandle(handle) ? 'all' : handle;

  const navigate = (nextHandle: string, cats: string[], shape: string) => {
    const qs = new URLSearchParams();
    if (cats.length) qs.set('category', cats.join(','));
    if (shape !== 'ALL') qs.set('shape', shape);
    const s = qs.toString();
    const path = `/collections/${nextHandle}`;
    if (path === pathname) router.replace(s ? `${path}?${s}` : path, { scroll: false });
    else router.push(s ? `${path}?${s}` : path, { scroll: false });
  };

  const toggleCategory = (cat: string) => {
    const next = activeCats.includes(cat) ? activeCats.filter((c) => c !== cat) : [...activeCats, cat];
    if (handle === 'best-sellers') return navigate('best-sellers', next, urlShape);
    // A single category is its own collection page; several are /collections/all?category=a,b.
    if (next.length === 1) return navigate(next[0], [], urlShape);
    return navigate('all', next, urlShape);
  };
  const changeShape = (shape: string) => navigate(handle, isCategoryHandle(handle) ? [] : urlCategories, shape);
  const clearAll = () => {
    setPurity('ALL');
    navigate(baseHandle, [], 'ALL');
  };
  const goToPage = (n: number) => {
    setPage(n);
    gridTop.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  // The mobile SORT | FILTER bar is fixed to the bottom: raise the WhatsApp button above it.
  useEffect(() => {
    document.body.classList.add('has-sticky-bar--mobile');
    return () => document.body.classList.remove('has-sticky-bar--mobile');
  }, []);

  const filterPanel = (
    <>
      {categoryOptions.length > 0 && (
        <FilterSection title="Category">
          {categoryOptions.map((c) => (
            <CheckOption key={c.handle} label={c.label} count={c.count} checked={activeCats.includes(c.handle)} onChange={() => toggleCategory(c.handle)} />
          ))}
        </FilterSection>
      )}
      {shapeOptions.length > 0 && (
        <FilterSection title="Diamond shape">
          {shapeOptions.map((s) => (
            <CheckOption
              key={s}
              label={DIAMOND_SHAPE_LABELS[s] || s.charAt(0) + s.slice(1).toLowerCase()}
              checked={urlShape === s}
              onChange={() => changeShape(urlShape === s ? 'ALL' : s)}
            />
          ))}
        </FilterSection>
      )}
      {purityOptions.length > 0 && (
        <FilterSection title="Metal purity">
          {purityOptions.map((p) => (
            <CheckOption
              key={p}
              label={p === '950_PLATINUM' ? 'Pt 950' : `${p} Gold`}
              checked={purity === p}
              onChange={() => setPurity(purity === p ? 'ALL' : p)}
            />
          ))}
        </FilterSection>
      )}
    </>
  );

  const sortSelect = (
    <label className="mrs-sort">
      <span className="mrs-sort__label">Sort by</span>
      <select value={sort} onChange={(e) => setSort(e.target.value as CollectionSort)} className="mrs-sort__select">
        {SORT_OPTIONS.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  );

  return (
    <div className="mrs-collection">
      {/* Header band */}
      <div className="mrs-collection__band">
        <div className="mrs-container mrs-collection__band-inner">
          <div>
            <nav aria-label="Breadcrumb" className="mrs-breadcrumb">
              <ol>
                <li>
                  <Link href="/">Home</Link>
                </li>
                <li>
                  <Link href="/collections">Collections</Link>
                </li>
                <li aria-current="page">{title}</li>
              </ol>
            </nav>
            <h1 className="mrs-collection__title">{title}</h1>
          </div>
          {total !== null && (
            <p className="mrs-collection__count" aria-live="polite">
              {total} {total === 1 ? 'Design' : 'Designs'}
            </p>
          )}
        </div>
      </div>

      {/* Quick-filter chips */}
      <div className="mrs-container">
        <ul className="mrs-chips" aria-label="Collections">
          <li>
            <Link href="/collections/all" className={`mrs-chip ${handle === 'all' && urlCategories.length === 0 ? 'is-active' : ''}`}>
              All
            </Link>
          </li>
          <li>
            <Link href="/collections/best-sellers" className={`mrs-chip ${handle === 'best-sellers' ? 'is-active' : ''}`}>
              Bestsellers
            </Link>
          </li>
          {visibleCategories(products, live).map((c) => (
            <li key={c.handle}>
              <Link href={`/collections/${c.handle}`} className={`mrs-chip ${handle === c.handle ? 'is-active' : ''}`}>
                {c.label}
              </Link>
            </li>
          ))}
        </ul>
      </div>

      <div className="mrs-container mrs-collection__layout">
        {/* Desktop filter rail */}
        <aside className="mrs-rail" aria-label="Filters">
          <div className="mrs-rail__head">
            <p className="mrs-rail__title">Filters ({activeFilterCount})</p>
            {activeFilterCount > 0 && (
              <button type="button" className="mrs-rail__clear" onClick={clearAll}>
                Clear all
              </button>
            )}
          </div>
          {filterPanel}
        </aside>

        <div className="mrs-collection__main" ref={gridTop}>
          <h2 className="mrs-visually-hidden">Designs</h2>
          <div className="mrs-collection__toolbar">{sortSelect}</div>

          {showSkeleton ? (
            <div className="mrs-grid" aria-busy="true" aria-label="Loading designs">
              {Array.from({ length: 8 }).map((_, i) => (
                <ProductCardSkeleton key={i} />
              ))}
            </div>
          ) : visible.length === 0 ? (
            <div className="mrs-empty">
              <h2 className="mrs-empty__title">No designs match these filters</h2>
              <p className="mrs-empty__text">Try one of our collections, or ask the studio about a similar design.</p>
              <SuggestedCollections />
              <div className="mrs-empty__actions">
                {activeFilterCount > 0 && (
                  <button type="button" className="mrs-btn mrs-btn--outline" onClick={clearAll}>
                    Clear filters
                  </button>
                )}
                <Link href="/collections/all" className="mrs-btn mrs-btn--primary">
                  View all jewellery
                </Link>
              </div>
            </div>
          ) : (
            <>
              <div className="mrs-grid">
                {visible.map((p, i) => (
                  <ProductCard key={p.sku} product={p} priority={page === 1 && i < 4} />
                ))}
              </div>
              {live && filtered.length > COLLECTION_PAGE_SIZE && (
                <nav className="mrs-pager" aria-label="Pagination">
                  <button type="button" className="mrs-pager__btn" disabled={page <= 1} onClick={() => goToPage(page - 1)}>
                    Previous
                  </button>
                  <span className="mrs-pager__status">
                    Page {page} of {pageCount}
                  </span>
                  <button type="button" className="mrs-pager__btn" disabled={page >= pageCount} onClick={() => goToPage(page + 1)}>
                    Next
                  </button>
                </nav>
              )}
            </>
          )}
        </div>
      </div>

      {/* Mobile SORT | FILTER bar */}
      <div className="mrs-mobile-bar" role="region" aria-label="Sort and filter">
        <button type="button" onClick={() => setSheet('sort')}>
          Sort
        </button>
        <button type="button" onClick={() => setSheet('filter')}>
          Filter{activeFilterCount > 0 ? ` (${activeFilterCount})` : ''}
        </button>
      </div>

      {sheet === 'filter' && (
        <Sheet
          title={`Filters (${activeFilterCount})`}
          onClose={() => setSheet(null)}
          footer={
            <>
              <button type="button" className="mrs-btn mrs-btn--outline" onClick={clearAll} disabled={activeFilterCount === 0}>
                Clear all
              </button>
              <button type="button" className="mrs-btn mrs-btn--primary" onClick={() => setSheet(null)}>
                Show {filtered.length} {filtered.length === 1 ? 'design' : 'designs'}
              </button>
            </>
          }
        >
          {filterPanel}
        </Sheet>
      )}
      {sheet === 'sort' && (
        <Sheet title="Sort by" onClose={() => setSheet(null)}>
          <div role="radiogroup" aria-label="Sort by">
            {SORT_OPTIONS.map((o) => (
              <label key={o.value} className="mrs-radio">
                <input
                  type="radio"
                  name="sort"
                  value={o.value}
                  checked={sort === o.value}
                  onChange={() => {
                    setSort(o.value);
                    setSheet(null);
                  }}
                />
                <span>{o.label}</span>
              </label>
            ))}
          </div>
        </Sheet>
      )}
    </div>
  );
}
