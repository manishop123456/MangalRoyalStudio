import { THEME_IMAGES } from './storefront-data';

export interface DiamondShapeTile {
  name: string;
  code: string;
  image?: string;
  svgPath?: string;
}

/** Every shape the homepage can show a tile for. Tiles are only rendered for shapes ACTIVE products contain. */
export const DIAMOND_SHAPES: DiamondShapeTile[] = [
  { name: 'Round', code: 'ROUND', image: THEME_IMAGES.shapeRound },
  { name: 'Heart', code: 'HEART', svgPath: 'M12 21s-7-4.8-9.2-9A5.4 5.4 0 0 1 12 6.2 5.4 5.4 0 0 1 21.2 12C19 16.2 12 21 12 21Z' },
  { name: 'Radiant', code: 'RADIANT', svgPath: 'M7 3h10l4 4v10l-4 4H7l-4-4V7l4-4Z' },
  { name: 'Princess', code: 'PRINCESS', svgPath: 'M4 4h16v16H4V4Zm3 3v10h10V7H7Z' },
  { name: 'Pear', code: 'PEAR', svgPath: 'M12 3c3.5 5 6.5 8.5 6.5 12.2a6.5 6.5 0 1 1-13 0C5.5 11.5 8.5 8 12 3Z' },
  { name: 'Oval', code: 'OVAL', svgPath: 'M12 3c4.2 0 7.5 4 7.5 9s-3.3 9-7.5 9-7.5-4-7.5-9 3.3-9 7.5-9Z' },
  { name: 'Marquise', code: 'MARQUISE', svgPath: 'M12 2c4.5 4.2 7 7.5 7 10s-2.5 5.8-7 10c-4.5-4.2-7-7.5-7-10s2.5-5.8 7-10Z' },
  { name: 'Emerald', code: 'EMERALD', svgPath: 'M7 2h10l3 3v14l-3 3H7l-3-3V5l3-3Zm1.5 3.5v13h7v-13h-7Z' },
  { name: 'Cushion', code: 'CUSHION', svgPath: 'M8 3h8a5 5 0 0 1 5 5v8a5 5 0 0 1-5 5H8a5 5 0 0 1-5-5V8a5 5 0 0 1 5-5Z' },
];

export const DIAMOND_SHAPE_LABELS: Record<string, string> = Object.fromEntries(
  DIAMOND_SHAPES.map((s) => [s.code, s.name])
);

export function shapeCollectionHref(code: string): string {
  return `/collections/all?shape=${encodeURIComponent(code)}`;
}
