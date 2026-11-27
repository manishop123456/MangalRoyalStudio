import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { lookupPublicProduct, normaliseHandleParam } from '../../../lib/page-metadata';

export const metadata: Metadata = {
  title: { absolute: 'Bespoke Customizer | Mangal Royal Studio' },
  robots: { index: false, follow: true },
};

/** Same rule as /products/[handle]: hidden or unknown products return a real HTTP 404. */
export default async function CustomizeLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ productId: string }>;
}) {
  const { productId } = await params;
  const lookup = await lookupPublicProduct(normaliseHandleParam(productId));
  if (lookup.state === 'not_found') notFound();
  return children;
}
