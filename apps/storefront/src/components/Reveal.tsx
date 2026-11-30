'use client';

import React, { useEffect, useRef } from 'react';

/**
 * Fades its content up 16px the first time it scrolls into view (400ms, once). Content is visible in the
 * server HTML and without JavaScript; only sections that start BELOW the viewport are ever hidden, so nothing
 * on screen flickers. Disabled entirely under prefers-reduced-motion. Uses transform/opacity only, so it never
 * causes layout shift.
 */
export function Reveal({
  as: Tag = 'section',
  className = '',
  children,
  ...rest
}: { as?: 'section' | 'div'; className?: string; children: React.ReactNode } & React.HTMLAttributes<HTMLElement>) {
  const ref = useRef<HTMLElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    if (el.getBoundingClientRect().top < window.innerHeight) return; // already on screen: leave it alone
    el.classList.add('mrs-reveal--pending');
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          el.classList.add('mrs-reveal--in');
          el.classList.remove('mrs-reveal--pending');
          io.disconnect();
        }
      },
      { rootMargin: '0px 0px -10% 0px' }
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);

  return (
    <Tag ref={ref as React.Ref<HTMLElement & HTMLDivElement>} className={className} {...rest}>
      {children}
    </Tag>
  );
}
