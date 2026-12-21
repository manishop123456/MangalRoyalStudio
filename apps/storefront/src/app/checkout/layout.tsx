import type { Metadata } from 'next';
import { buildPageMetadata } from '../../lib/page-metadata';

export const metadata: Metadata = {
  ...buildPageMetadata({
    title: 'Checkout',
    description: 'Secure checkout for your Mangal Royal Studio order.',
    path: '/checkout',
  }),
  robots: { index: false, follow: true },
};

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
