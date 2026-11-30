import { Suspense } from 'react';
import CollectionClient from './CollectionClient';
import { fetchPublicCatalogue } from '../../../lib/page-metadata';
import { COLLECTION_PAGE_SIZE, filterCollection, parseCategoryParam } from '../../../lib/collection-filter';

/**
 * Server entry for /collections/[handle]. The first page of the collection (24 pieces, default order) is
 * rendered into the HTML so crawlers and first paint see real products; the client then takes over filtering,
 * sorting and pagination against the full catalogue. Shape-filtered URLs start from the client.
 */
export default async function CollectionPage({
  params,
  searchParams,
}: {
  params: Promise<{ handle: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { handle: rawHandle } = await params;
  const sp = await searchParams;
  let handle = 'all';
  try {
    handle = decodeURIComponent(rawHandle || 'all').toLowerCase();
  } catch {
    handle = (rawHandle || 'all').toLowerCase();
  }
  const shape = typeof sp.shape === 'string' ? sp.shape.toUpperCase() : 'ALL';
  const category = typeof sp.category === 'string' ? sp.category : undefined;

  let initialProducts: Awaited<ReturnType<typeof filterCollection>> = [];
  let initialTotal: number | null = null;
  if (shape === 'ALL') {
    const catalogue = await fetchPublicCatalogue();
    if (catalogue) {
      const list = filterCollection(catalogue, {
        handle,
        categories: parseCategoryParam(category),
        shape: 'ALL',
        purity: 'ALL',
        sort: 'featured',
      });
      initialTotal = list.length;
      initialProducts = list.slice(0, COLLECTION_PAGE_SIZE);
    }
  }

  return (
    <Suspense fallback={null}>
      <CollectionClient handle={handle} initialProducts={initialProducts} initialTotal={initialTotal} />
    </Suspense>
  );
}
