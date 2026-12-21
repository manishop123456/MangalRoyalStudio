import type { Metadata } from 'next';
import { buildPageMetadata } from '../../lib/page-metadata';

export const metadata: Metadata = {
  ...buildPageMetadata({
    title: 'Track Your Order',
    description: 'Track your Mangal Royal Studio order with your order number.',
    path: '/order-tracking',
  }),
  robots: { index: false, follow: true },
};

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
