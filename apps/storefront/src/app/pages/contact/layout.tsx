import type { Metadata } from 'next';
import { buildPageMetadata } from '../../../lib/page-metadata';

export const metadata: Metadata = buildPageMetadata({
  title: 'Contact Us & Book a Studio Viewing',
  description:
    'Visit or contact Mangal Royal Studio, Vile Parle East, Mumbai. Book a private viewing, enquire about a piece, or call 98678 98400.',
  path: '/pages/contact',
});

export default function ContactLayout({ children }: { children: React.ReactNode }) {
  return children;
}
