import type { Metadata } from 'next';
import { buildPageMetadata } from '../../../lib/page-metadata';

export const metadata: Metadata = {
  ...buildPageMetadata({
    title: 'Verify Email',
    description: 'Confirm your email address for your Mangal Royal Studio account.',
    path: '/account/verify-email',
  }),
  robots: { index: false, follow: true },
};

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
