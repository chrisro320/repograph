import { useState } from 'react';

export const densityLabels = [['small', '小'], ['medium', '中'], ['large', '大']] as const;
export type Density = typeof densityLabels[number][0];
export type Arrangement = 'grid' | 'masonry';
const minWidths = { small: 168, medium: 240, large: 338 };
export const galleryGap = 14;
export const captionHeight = 40;

export function columnCount(width: number, density: Density) {
  return Math.max(1, Math.floor((width + galleryGap) / (minWidths[density] + galleryGap)));
}

export function plateHeight(width: number, aspect: number, arrange: Arrangement, item?: { width: number | null; height: number | null }) {
  return arrange === 'masonry' && item?.width && item.height
    ? Math.round((width - 2) * item.height / item.width) + captionHeight + 2
    : Math.max(captionHeight + 40, Math.round(width / aspect));
}

export function useGalleryLayout() {
  const [density, changeDensity] = useState<Density>(() => densityLabels.find(([v]) => v === localStorage.getItem('repograph.gallery.density'))?.[0] ?? 'medium');
  const [arrange, changeArrange] = useState<Arrangement>(() => localStorage.getItem('repograph.gallery.arrange') === 'masonry' ? 'masonry' : 'grid');
  return { density, arrange,
    setDensity(value: Density) { changeDensity(value); localStorage.setItem('repograph.gallery.density', value); },
    setArrange(value: Arrangement) { changeArrange(value); localStorage.setItem('repograph.gallery.arrange', value); },
  };
}
