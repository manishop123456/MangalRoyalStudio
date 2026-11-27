import type { Metadata } from 'next';
import { POLICIES_MAP, POLICY_ALIASES } from '../../../lib/policies-data';
import { buildPageMetadata } from '../../../lib/page-metadata';

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params;
  const raw = decodeURIComponent(slug || '').toLowerCase();
  const policy = POLICIES_MAP[POLICY_ALIASES[raw] || raw];
  if (!policy) {
    return { title: { absolute: 'Mangal Royal Studio' } };
  }
  return buildPageMetadata({
    title: policy.title,
    description: `${policy.title} for Mangal Royal Studio (Mangal Royal Jewels Pvt. Ltd.). ${policy.subtitle}.`,
    path: `/pages/${policy.slug}`,
    type: 'article',
  });
}

export default function PolicyLayout({ children }: { children: React.ReactNode }) {
  return children;
}
