import type { Metadata } from 'next';

export const metadata: Metadata = {
  title: { absolute: 'Bespoke Customizer | Mangal Royal Studio' },
  robots: { index: false, follow: true },
};

// The 404 for hidden/unknown products is raised in page.tsx so the sibling not-found.tsx is used.
export default function CustomizeLayout({ children }: { children: React.ReactNode }) {
  return children;
}
