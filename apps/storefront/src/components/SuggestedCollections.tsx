'use client';

import React, { useMemo } from 'react';
import Link from 'next/link';
import { useStorefront } from './StorefrontShell';

/**
 * "Nothing matched" suggestions: the categories that currently have pieces, largest first, with real counts.
 * Shared by the search page and the collection page empty state so neither is a dead end.
 */
export function SuggestedCollections({ limit = 5 }: { limit?: number }) {
  const { products } = useStorefront();
  const suggested = useMemo(() => {
    const counts = new Map<string, number>();
    for (const p of products) counts.set(p.category, (counts.get(p.category) || 0) + 1);
    return Array.from(counts.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, limit)
      .map(([name, count]) => ({ name, count, handle: name.toLowerCase().replace(/\s+/g, '-') }));
  }, [products, limit]);

  if (suggested.length === 0) return null;
  return (
    <div className="mrs-suggested" aria-label="Suggested collections">
      {suggested.map((cat) => (
        <Link key={cat.handle} href={`/collections/${cat.handle}`} className="mrs-chip">
          {cat.name} ({cat.count})
        </Link>
      ))}
    </div>
  );
}
