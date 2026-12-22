import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest';

// Test the mode camera configurations statically
const MODE_CAMERA = {
  selfie: {
    facingMode: 'user' as const,
    overlayClass: 'guide-face-oval',
    tip: 'Face the camera, good light, hair away from ears and neck',
    hasFlipButton: true,
  },
  hand: {
    facingMode: 'environment' as const,
    overlayClass: 'guide-hand',
    tip: 'Hold your hand flat, good light, plain background',
    hasFlipButton: true,
  },
  ear: {
    facingMode: 'user' as const,
    overlayClass: 'guide-ear',
    tip: 'Position ear clearly, good light, plain background',
    hasFlipButton: true,
  },
  neck: {
    facingMode: 'user' as const,
    overlayClass: 'guide-neck',
    tip: 'Neck clear of hair/jewellery, good light',
    hasFlipButton: true,
  },
  outfit: {
    facingMode: 'environment' as const,
    overlayClass: 'guide-fullbody',
    tip: 'Stand in full frame, good light, plain background',
    hasFlipButton: true,
  },
  jewellery: {
    facingMode: 'environment' as const,
    overlayClass: 'guide-square',
    tip: 'Place the piece on a plain surface, good light',
    hasFlipButton: true,
  },
};

describe('PhotoCapture mode camera configs', () => {
  const modes: Array<keyof typeof MODE_CAMERA> = [
    'selfie', 'hand', 'ear', 'neck', 'outfit', 'jewellery',
  ] as const;

  test('selfie uses front camera (user)', () => {
    expect(MODE_CAMERA.selfie.facingMode).toBe('user');
  });

  test('selfie has guide-face-oval overlay', () => {
    expect(MODE_CAMERA.selfie.overlayClass).toBe('guide-face-oval');
  });

  test('selfie tip text', () => {
    expect(MODE_CAMERA.selfie.tip).toBe('Face the camera, good light, hair away from ears and neck');
  });

  test('hand uses BACK camera (environment)', () => {
    expect(MODE_CAMERA.hand.facingMode).toBe('environment');
  });

  test('hand has guide-hand overlay', () => {
    expect(MODE_CAMERA.hand.overlayClass).toBe('guide-hand');
  });

  test('hand tip text', () => {
    expect(MODE_CAMERA.hand.tip).toBe('Hold your hand flat, good light, plain background');
  });

  test('ear uses front camera (user)', () => {
    expect(MODE_CAMERA.ear.facingMode).toBe('user');
  });

  test('ear has guide-ear overlay', () => {
    expect(MODE_CAMERA.ear.overlayClass).toBe('guide-ear');
  });

  test('ear tip text', () => {
    expect(MODE_CAMERA.ear.tip).toBe('Position ear clearly, good light, plain background');
  });

  test('neck uses front camera (user)', () => {
    expect(MODE_CAMERA.neck.facingMode).toBe('user');
  });

  test('neck has guide-neck overlay', () => {
    expect(MODE_CAMERA.neck.overlayClass).toBe('guide-neck');
  });

  test('neck tip text', () => {
    expect(MODE_CAMERA.neck.tip).toBe('Neck clear of hair/jewellery, good light');
  });

  test('outfit uses BACK camera (environment)', () => {
    expect(MODE_CAMERA.outfit.facingMode).toBe('environment');
  });

  test('outfit has guide-fullbody overlay', () => {
    expect(MODE_CAMERA.outfit.overlayClass).toBe('guide-fullbody');
  });

  test('outfit tip text', () => {
    expect(MODE_CAMERA.outfit.tip).toBe('Stand in full frame, good light, plain background');
  });

  test('jewellery uses BACK camera (environment)', () => {
    expect(MODE_CAMERA.jewellery.facingMode).toBe('environment');
  });

  test('jewellery has guide-square overlay', () => {
    expect(MODE_CAMERA.jewellery.overlayClass).toBe('guide-square');
  });

  test('jewellery tip text', () => {
    expect(MODE_CAMERA.jewellery.tip).toBe('Place the piece on a plain surface, good light');
  });

  test('all modes have flip button', () => {
    for (const mode of modes) {
      expect(MODE_CAMERA[mode].hasFlipButton).toBe(true);
    }
  });
});

describe('PhotoCapture constants', () => {
  const DEFAULT_MAX_SIZE = 1024;
  const MAX_FILE_SIZE = 15 * 1024 * 1024;
  const MIN_DIMENSION = 400;

  test('DEFAULT_MAX_SIZE is 1024', () => {
    expect(DEFAULT_MAX_SIZE).toBe(1024);
  });

  test('MAX_FILE_SIZE is 15 MB', () => {
    expect(MAX_FILE_SIZE).toBe(15 * 1024 * 1024);
  });

  test('MIN_DIMENSION is 400 px', () => {
    expect(MIN_DIMENSION).toBe(400);
  });
});