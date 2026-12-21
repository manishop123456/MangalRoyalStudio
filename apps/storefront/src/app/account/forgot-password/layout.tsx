import type { Metadata } from 'next';
import { buildPageMetadata } from '../../../lib/page-metadata';

export const metadata: Metadata = {
  ...buildPageMetadata({
    title: 'Forgot Password',
    description: 'Reset your Mangal Royal Studio account password.',
    path: '/account/forgot-password',
  }),
  robots: { index: false, follow: true },
};

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
