import type { Metadata } from 'next';
import { buildPageMetadata } from '../../lib/page-metadata';

export const metadata: Metadata = {
  ...buildPageMetadata({
    title: 'Search',
    description: 'Search the Mangal Royal Studio catalogue of lab-grown diamond jewellery by name, category or SKU.',
    path: '/search',
  }),
  robots: { index: false, follow: true },
};

export default function SearchLayout({ children }: { children: React.ReactNode }) {
  return children;
}
