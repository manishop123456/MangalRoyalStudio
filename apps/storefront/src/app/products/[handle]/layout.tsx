import type { Metadata } from 'next';
import {
  buildPageMetadata,
  lookupPublicProduct,
  normaliseHandleParam,
} from '../../../lib/page-metadata';
import { pieceHasDiamonds, productFallbackDescription } from '../../../lib/product-assurance';

export async function generateMetadata({ params }: { params: Promise<{ handle: string }> }): Promise<Metadata> {
  const { handle } = await params;
  const lookup = await lookupPublicProduct(normaliseHandleParam(handle));
  if (lookup.state === 'not_found') {
    return {
      title: { absolute: 'Creation Not Found | Mangal Royal Studio' },
      openGraph: { title: 'Creation Not Found | Mangal Royal Studio' },
      robots: { index: false, follow: true },
    };
  }
  if (lookup.state === 'error') {
    // API temporarily unavailable: keep the site defaults rather than claiming the piece does not exist.
    return {};
  }
  const product = lookup.product;
  return buildPageMetadata({
    title: product.title,
    description:
      product.description ||
      productFallbackDescription(product.title, pieceHasDiamonds(product), product.metalPurity),
    path: `/products/${product.handle}`,
    imagePath: product.imageUrl || undefined,
    imageAlt: product.title,
  });
}

// The HTTP 404 for hidden/unknown products is raised in page.tsx (not here), so the sibling not-found.tsx
// ("Creation Not Found") is rendered instead of the site-wide 404 page.
export default function ProductLayout({ children }: { children: React.ReactNode }) {
  return children;
}
