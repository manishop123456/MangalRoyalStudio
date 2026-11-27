import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import {
  buildPageMetadata,
  fetchPublicProduct,
  lookupPublicProduct,
  normaliseHandleParam,
} from '../../../lib/page-metadata';

export async function generateMetadata({ params }: { params: Promise<{ handle: string }> }): Promise<Metadata> {
  const { handle } = await params;
  const product = await fetchPublicProduct(normaliseHandleParam(handle));
  if (!product) {
    return {
      title: { absolute: 'Creation Not Found | Mangal Royal Studio' },
      robots: { index: false, follow: true },
    };
  }
  return buildPageMetadata({
    title: product.title,
    description:
      product.description ||
      `${product.title} — IGI-certified lab-grown diamond jewellery in BIS-hallmarked gold by Mangal Royal Studio.`,
    path: `/products/${product.handle}`,
    imagePath: product.imageUrl || undefined,
    imageAlt: product.title,
  });
}

/**
 * DRAFT / ARCHIVED / unknown products are not served by the public API (it answers 404), so the route returns a
 * real HTTP 404 via notFound(). This runs in the layout body (not generateMetadata, which Next 15.5 may stream
 * after the status is sent). An API outage ('error') still renders the page normally rather than a false 404.
 */
export default async function ProductLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ handle: string }>;
}) {
  const { handle } = await params;
  const lookup = await lookupPublicProduct(normaliseHandleParam(handle));
  if (lookup.state === 'not_found') notFound();
  return children;
}
