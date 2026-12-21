import type { Metadata } from 'next';
import { buildPageMetadata } from '../../../lib/page-metadata';

export const metadata: Metadata = buildPageMetadata({
  title: 'About Us',
  description:
    'Mangal Royal Studio is a unit of Mangal Royal Jewels Pvt. Ltd. (since 1975): IGI, SGL & IDT certified lab-grown diamond jewellery in BIS-hallmarked gold.',
  path: '/about-us',
});

export default function AboutLayout({ children }: { children: React.ReactNode }) {
  return children;
}
