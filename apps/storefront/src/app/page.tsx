import { HomeClient } from '../components/home/HomeClient';
import { fetchPublicCatalogue } from '../lib/page-metadata';
import { countByCategory } from '../lib/catalogue-nav';

// Rendered per request (with the catalogue fetch cached for 60s) so the first HTML always carries the real
// bestsellers and category list instead of a build-time snapshot.
export const dynamic = 'force-dynamic';

export default async function HomePage() {
  const catalogue = await fetchPublicCatalogue();
  const initialBestsellers = (catalogue || []).filter((p) => p.isFeaturedBestseller).slice(0, 4);
  const initialCategoryCounts = catalogue ? Object.fromEntries(countByCategory(catalogue)) : null;
  return <HomeClient initialBestsellers={initialBestsellers} initialCategoryCounts={initialCategoryCounts} />;
}
