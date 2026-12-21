import type { Metadata } from 'next';
import { buildPageMetadata } from '../../lib/page-metadata';

export const metadata: Metadata = {
  ...buildPageMetadata({
    title: 'Shopping Cart',
    description: 'Review the lab-grown diamond jewellery in your Mangal Royal Studio cart.',
    path: '/cart',
  }),
  robots: { index: false, follow: true },
};

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
