import SearchClient from './SearchClient';

/** Server entry: passes ?q= to the client search so the first HTML is the real page (no fallback swap). */
export default async function SearchPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const sp = await searchParams;
  const q = typeof sp.q === 'string' ? sp.q.slice(0, 200) : '';
  return <SearchClient urlQ={q} />;
}
