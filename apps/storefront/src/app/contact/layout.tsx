import type { Metadata } from 'next';
import { metadata as canonicalMetadata } from '../pages/contact/layout';

// Alias route: same title/description, canonical points at /pages/contact.
export const metadata: Metadata = canonicalMetadata;

export default function AliasLayout({ children }: { children: React.ReactNode }) {
  return children;
}
