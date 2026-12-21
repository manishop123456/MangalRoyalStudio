import type { Metadata } from 'next';
import { metadata as canonicalMetadata } from '../pages/about-us/layout';

// Alias route: same title/description, canonical is /about-us.
export const metadata: Metadata = canonicalMetadata;

export default function AliasLayout({ children }: { children: React.ReactNode }) {
  return children;
}
