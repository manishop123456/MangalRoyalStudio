import { notFound } from 'next/navigation';
import { lookupPublicProduct, normaliseHandleParam } from '../../../lib/page-metadata';
import { jsonLdScriptBody, productStructuredData } from '../../../lib/product-structured-data';
import { fetchProductPageSettings } from '../../../lib/product-page-settings';
import ProductDetailClient from './ProductDetailClient';

/**
 * Server entry for /products/[handle]. The product is resolved here so the initial HTML is the real product page
 * (crawlers and link previews never see a "not found" placeholder). The lookup is the same fetch the layout and
 * generateMetadata make, so Next.js de-duplicates it within the request.
 */
export default async function ProductPage({ params }: { params: Promise<{ handle: string }> }) {
  const { handle } = await params;
  const [lookup, settings] = await Promise.all([
    lookupPublicProduct(normaliseHandleParam(handle)),
    fetchProductPageSettings(),
  ]);
  if (lookup.state === 'not_found') notFound();
  const product = lookup.state === 'found' ? lookup.product : null;
  return (
    <>
      {product ? (
        <script
          type="application/ld+json"
          // Product structured data (schema.org); price only for live-priced products.
          dangerouslySetInnerHTML={{ __html: jsonLdScriptBody(productStructuredData(product)) }}
        />
      ) : null}
      <ProductDetailClient initialProduct={product} settings={settings} />
    </>
  );
}
