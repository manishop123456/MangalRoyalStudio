import { productLineByHandle } from './catalogue-nav';

/** Display name for a collection handle. Used by the collection page heading and its <title>. */
export function collectionTitleForHandle(rawHandle: string): string {
  const handle = (rawHandle || 'all').toLowerCase();
  if (handle === 'all') return 'All Fine Jewellery';
  const line = productLineByHandle(handle);
  if (line) return line.label;
  if (handle === 'best-sellers') return 'Our Bestsellers';
  if (handle === 'under-15k') return 'Luxury Under ₹15,000';
  if (handle === '15k-to-25k') return 'Jewellery ₹15,000 – ₹25,000';
  if (handle === '25k-to-50k') return 'Jewellery ₹25,000 – ₹50,000';
  if (handle === '50k-and-above') return 'Signature Creations ₹50,000 & Above';
  return handle.replace(/-/g, ' ').toUpperCase();
}

/** Title-case version for <title> tags ("RINGS" -> "Rings"). */
export function collectionMetaTitle(rawHandle: string): string {
  const title = collectionTitleForHandle(rawHandle);
  return title === title.toUpperCase()
    ? title.toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase())
    : title;
}
