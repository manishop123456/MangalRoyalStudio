import type { Metadata } from 'next';
import { buildPageMetadata } from '../../lib/page-metadata';

export const metadata: Metadata = {
  ...buildPageMetadata({
    title: 'My Account',
    description: 'Manage your Mangal Royal Studio account, orders and saved designs.',
    path: '/account',
  }),
  robots: { index: false, follow: true },
};

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
