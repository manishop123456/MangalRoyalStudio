import type { Metadata } from 'next';
import { buildPageMetadata } from '../../../lib/page-metadata';

export const metadata: Metadata = {
  ...buildPageMetadata({
    title: 'Complete Your Profile',
    description: 'Finish setting up your Mangal Royal Studio account.',
    path: '/account/complete-profile',
  }),
  robots: { index: false, follow: true },
};

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
