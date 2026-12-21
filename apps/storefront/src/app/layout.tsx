import type { Metadata } from 'next';
import localFont from 'next/font/local';
import './tokens.css';
import './globals.css';
import '../styles/chrome.css';
import '../styles/card.css';
import '../styles/home.css';
import '../styles/collection.css';
import '../styles/pdp.css';
import '../styles/stylist.css';
import { StorefrontShell } from '../components/StorefrontShell';
import { getSiteUrl } from '../lib/site-url';
import { absoluteUrl, DEFAULT_OG_IMAGE_PATH } from '../lib/page-metadata';

// Web fonts are self-hosted from src/fonts (latin subset WOFF2 from Google Fonts, all SIL Open Font Licence),
// served with font-display: swap and metric-matched fallbacks. Vendoring them means a build never depends on
// fonts.googleapis.com being reachable. Begum / Gotham / Battlemade lead the stacks in tokens.css; these are the
// web fallbacks that render for visitors who do not have those families installed.
const dmSans = localFont({
  src: '../fonts/dm-sans-latin.woff2',
  weight: '400 700',
  display: 'swap',
  variable: '--font-dm-sans',
});
const cormorant = localFont({
  src: '../fonts/cormorant-garamond-latin.woff2',
  weight: '400 600',
  display: 'swap',
  variable: '--font-cormorant',
  adjustFontFallback: 'Times New Roman',
});
const inter = localFont({
  src: '../fonts/inter-latin.woff2',
  weight: '400 600',
  display: 'swap',
  variable: '--font-inter',
  preload: false,
});
const greatVibes = localFont({
  src: '../fonts/great-vibes-latin.woff2',
  weight: '400',
  display: 'swap',
  variable: '--font-great-vibes',
  preload: false,
});

// Runs before first paint: hides the announcement bar if it was dismissed this session, so it never
// renders and then disappears (which would shift the whole page).
const ANNOUNCEMENT_PREPAINT = `try{if(sessionStorage.getItem('mrs-announce-dismissed')==='1')document.documentElement.setAttribute('data-announce-dismissed','')}catch(e){}`;

export const metadata: Metadata = {
  metadataBase: new URL(getSiteUrl()),
  title: {
    default: 'Mangal Royal Studio — IGI, SGL & IDT Certified Lab-Grown Diamond Fine Jewellery',
    template: '%s | Mangal Royal Studio',
  },
  description:
    'A unit of Mangal Royal Jewels Pvt Ltd (Since 1975). Explore IGI, SGL & IDT certified lab-grown diamond solitaire rings, earrings, necklaces, bracelets, bangles & pendants in BIS-hallmarked gold.',
  alternates: {
    canonical: '/',
  },
  icons: {
    icon: [
      { url: '/favicon.ico', sizes: 'any' },
      { url: '/favicon-16x16.png', sizes: '16x16', type: 'image/png' },
      { url: '/favicon-32x32.png', sizes: '32x32', type: 'image/png' },
    ],
    apple: [{ url: '/apple-touch-icon.png', sizes: '180x180', type: 'image/png' }],
  },
  openGraph: {
    type: 'website',
    url: getSiteUrl(),
    siteName: 'Mangal Royal Studio',
    title: 'Mangal Royal Studio — IGI, SGL & IDT Certified Lab-Grown Diamond Fine Jewellery',
    description:
      'A unit of Mangal Royal Jewels Pvt Ltd (Since 1975). IGI, SGL & IDT certified lab-grown diamond fine jewellery in BIS-hallmarked gold.',
    // A real catalogue photograph (not stock imagery) so shared links show a preview.
    images: [{ url: absoluteUrl(DEFAULT_OG_IMAGE_PATH), alt: 'Mangal Royal Studio lab-grown diamond ring' }],
  },
  twitter: {
    card: 'summary_large_image',
    title: 'Mangal Royal Studio — IGI, SGL & IDT Certified Lab-Grown Diamond Fine Jewellery',
    description:
      'A unit of Mangal Royal Jewels Pvt Ltd (Since 1975). IGI, SGL & IDT certified lab-grown diamond fine jewellery in BIS-hallmarked gold.',
    images: [absoluteUrl(DEFAULT_OG_IMAGE_PATH)],
  },
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html
      lang="en"
      className={`${dmSans.variable} ${cormorant.variable} ${inter.variable} ${greatVibes.variable}`}
      suppressHydrationWarning
    >
      <head>
        <script dangerouslySetInnerHTML={{ __html: ANNOUNCEMENT_PREPAINT }} />
      </head>
      <body>
        <StorefrontShell>{children}</StorefrontShell>
      </body>
    </html>
  );
}

