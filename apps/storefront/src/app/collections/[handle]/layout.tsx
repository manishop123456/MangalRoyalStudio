import type { Metadata } from 'next';
import { CATEGORY_TILE_SKU_BY_HANDLE } from '../../../lib/storefront-data';
import { collectionMetaTitle } from '../../../lib/collection-titles';
import { buildPageMetadata, fetchPublicProduct } from '../../../lib/page-metadata';

export async function generateMetadata({ params }: { params: Promise<{ handle: string }> }): Promise<Metadata> {
  const { handle: rawHandle } = await params;
  const handle = decodeURIComponent(rawHandle || 'all').toLowerCase();
  const name = collectionMetaTitle(handle);
  const tileSku = CATEGORY_TILE_SKU_BY_HANDLE[handle];
  const tileProduct = tileSku ? await fetchPublicProduct(tileSku) : null;
  return buildPageMetadata({
    title: name,
    description: `${name} — IGI, SGL & IDT certified lab-grown diamond jewellery crafted in BIS-hallmarked gold by Mangal Royal Studio, Mumbai.`,
    path: `/collections/${handle}`,
    imagePath: tileProduct?.imageUrl || undefined,
    imageAlt: name,
  });
}

export default function CollectionLayout({ children }: { children: React.ReactNode }) {
  return children;
}
