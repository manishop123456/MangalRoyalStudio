import type { DetailedHTMLProps, HTMLAttributes } from 'react';

/** JSX typing for the <model-viewer> custom element (@google/model-viewer), only the attributes we use. */
type ModelViewerAttributes = DetailedHTMLProps<HTMLAttributes<HTMLElement>, HTMLElement> & {
  src?: string;
  poster?: string;
  alt?: string;
  loading?: 'auto' | 'lazy' | 'eager';
  reveal?: 'auto' | 'manual';
  'camera-controls'?: boolean | '';
  'auto-rotate'?: boolean | '';
  'auto-rotate-delay'?: string | number;
  'rotation-per-second'?: string;
  'touch-action'?: string;
  'interaction-prompt'?: string;
  'shadow-intensity'?: string | number;
  'shadow-softness'?: string | number;
  'environment-image'?: string;
  'skybox-image'?: string;
  'tone-mapping'?: 'auto' | 'aces' | 'agx' | 'commerce' | 'neutral' | 'pbr-neutral' | 'reinhard' | 'cineon' | 'linear' | 'none';
  exposure?: string | number;
  'camera-orbit'?: string;
  'min-camera-orbit'?: string;
  'max-camera-orbit'?: string;
  'field-of-view'?: string;
  'disable-zoom'?: boolean | '';
  'disable-pan'?: boolean | '';
};

declare module 'react' {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace JSX {
    interface IntrinsicElements {
      'model-viewer': ModelViewerAttributes;
    }
  }
}
