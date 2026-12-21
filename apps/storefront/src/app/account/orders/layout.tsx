import type { Metadata } from 'next';
import { buildPageMetadata } from '../../../lib/page-metadata';

export const metadata: Metadata = {
  ...buildPageMetadata({
    title: 'My Orders',
    description: 'Track and manage your Mangal Royal Studio orders.',
    path: '/account/orders',
  }),
  robots: { index: false, follow: true },
};

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
