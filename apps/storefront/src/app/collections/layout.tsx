import type { Metadata } from 'next';
import { buildPageMetadata } from '../../lib/page-metadata';

export const metadata: Metadata = buildPageMetadata({
  title: 'Jewellery Collections',
  description:
    'Browse Mangal Royal Studio collections: rings, earrings, bracelets, necklaces and pendants in IGI, SGL & IDT certified lab-grown diamonds and BIS-hallmarked gold.',
  path: '/collections',
});

export default function CollectionsLayout({ children }: { children: React.ReactNode }) {
  return children;
}
