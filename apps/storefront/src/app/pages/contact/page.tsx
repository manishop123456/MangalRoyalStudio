import ContactClient from './ContactClient';

/** Server entry: passes ?sku= to the form so "Piece of interest" is prefilled without a client-only bailout. */
export default async function ContactPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const sp = await searchParams;
  const sku = typeof sp.sku === 'string' ? sp.sku.trim().slice(0, 64) : '';
  return <ContactClient skuParam={sku} />;
}
