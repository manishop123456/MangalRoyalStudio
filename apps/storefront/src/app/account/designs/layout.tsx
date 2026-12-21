import type { Metadata } from 'next';
import { buildPageMetadata } from '../../../lib/page-metadata';

export const metadata: Metadata = {
  ...buildPageMetadata({
    title: 'Saved Designs',
    description: 'Your saved Mangal Royal Studio jewellery designs.',
    path: '/account/designs',
  }),
  robots: { index: false, follow: true },
};

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
