import { notFound } from 'next/navigation';
import { lookupPublicProduct, normaliseHandleParam } from '../../../lib/page-metadata';
import CustomizeClient from './CustomizeClient';

/**
 * Server entry for /customize/[productId]. Hidden (DRAFT/ARCHIVED) or unknown products get a real HTTP 404 and
 * the sibling not-found.tsx ("Creation Not Found"). notFound() is thrown from the page, not the layout, so this
 * segment's own not-found boundary is used instead of the site-wide 404.
 */
export default async function CustomizePage({ params }: { params: Promise<{ productId: string }> }) {
  const { productId } = await params;
  const lookup = await lookupPublicProduct(normaliseHandleParam(productId));
  if (lookup.state === 'not_found') notFound();
  return <CustomizeClient />;
}
