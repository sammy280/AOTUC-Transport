import type { CSSProperties } from 'react';

export interface BadgePhotoFraming {
  zoom: number;
  offsetX: number;
  offsetY: number;
  updatedAt?: string | null;
  updatedByUserId?: string | null;
}

export const DEFAULT_BADGE_PHOTO_FRAMING: BadgePhotoFraming = {
  zoom: 1.0,
  offsetX: 0.5,
  offsetY: 0.5,
};

export const BADGE_PHOTO_ZOOM_MIN = 1.0;
export const BADGE_PHOTO_ZOOM_MAX = 4.0;

export function normalizeBadgePhotoFraming(raw?: Partial<BadgePhotoFraming> | null): BadgePhotoFraming {
  if (!raw) return { ...DEFAULT_BADGE_PHOTO_FRAMING };
  const clamp = (val: unknown, min: number, max: number, fallback: number): number => {
    const n = Number(val);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, Number(n.toFixed(4))));
  };

  return {
    zoom: clamp(raw.zoom, BADGE_PHOTO_ZOOM_MIN, BADGE_PHOTO_ZOOM_MAX, DEFAULT_BADGE_PHOTO_FRAMING.zoom),
    offsetX: clamp(raw.offsetX, 0, 1, DEFAULT_BADGE_PHOTO_FRAMING.offsetX),
    offsetY: clamp(raw.offsetY, 0, 1, DEFAULT_BADGE_PHOTO_FRAMING.offsetY),
    updatedAt: raw.updatedAt ?? null,
    updatedByUserId: raw.updatedByUserId ?? null,
  };
}

/**
 * Computes exact CSS positioning inside a square 1:1 overflow:hidden box,
 * matching backend PdfBadgeService computeSquareCoverPlacement equation.
 */
export function computeCssSquarePortraitStyle({
  naturalWidth,
  naturalHeight,
  framing,
}: {
  naturalWidth: number;
  naturalHeight: number;
  framing?: Partial<BadgePhotoFraming> | null;
}): CSSProperties {
  const { zoom, offsetX, offsetY } = normalizeBadgePhotoFraming(framing);
  if (!naturalWidth || !naturalHeight || naturalWidth <= 0 || naturalHeight <= 0) {
    return {
      width: '100%',
      height: '100%',
      objectFit: 'cover',
      objectPosition: `${Math.round(offsetX * 100)}% ${Math.round(offsetY * 100)}%`,
      display: 'block',
    };
  }

  const ratio = naturalWidth / naturalHeight;
  const imgWidthPct = ratio >= 1 ? 100 * zoom * ratio : 100 * zoom;
  const imgHeightPct = ratio >= 1 ? 100 * zoom : (100 * zoom) / ratio;
  const overflowXPct = Math.max(0, imgWidthPct - 100);
  const overflowYPct = Math.max(0, imgHeightPct - 100);

  return {
    position: 'absolute',
    left: `${(-offsetX * overflowXPct).toFixed(4)}%`,
    top: `${(-offsetY * overflowYPct).toFixed(4)}%`,
    width: `${imgWidthPct.toFixed(4)}%`,
    height: `${imgHeightPct.toFixed(4)}%`,
    maxWidth: 'none',
    maxHeight: 'none',
    display: 'block',
  };
}
