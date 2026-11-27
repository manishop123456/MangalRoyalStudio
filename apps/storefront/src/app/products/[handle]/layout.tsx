import type { Metadata } from 'next';
import { buildPageMetadata, fetchPublicProduct } from '../../../lib/page-metadata';

export async function generateMetadata({ params }: { params: Promise<{ handle: string }> }): Promise<Metadata> {
  const { handle } = await params;
  const product = await fetchPublicProduct(handle);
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

export default function ProductLayout({ children }: { children: React.ReactNode }) {
  return children;
}
