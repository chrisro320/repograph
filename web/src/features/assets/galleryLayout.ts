import { useState } from 'react';

export const densityLabels = [['small', '小'], ['medium', '中'], ['large', '大']] as const;
export type Density = typeof densityLabels[number][0];
export type Arrangement = 'grid' | 'masonry';
export const minCardWidth = { small: 168, medium: 240, large: 338 };
export const galleryGap = 14;
export const captionHeight = 40;

export function columnCount(width: number, density: Density) {
  return Math.max(1, Math.floor((width + galleryGap) / (minCardWidth[density] + galleryGap)));
}

export function plateHeight(width: number, aspect: number, arrange: Arrangement, ratio = 0) {
  return arrange === 'masonry' && ratio
    ? Math.max(1, Math.round((width - 2) * ratio / 1000)) + captionHeight + 2
    : Math.max(captionHeight + 40, Math.round(width / aspect));
}

export function galleryLayoutPreference(): { density: Density; arrange: Arrangement } {
  return {
    density: densityLabels.find(([v]) => v === localStorage.getItem('repograph.gallery.density'))?.[0] ?? 'medium',
    arrange: localStorage.getItem('repograph.gallery.arrange') === 'masonry' ? 'masonry' : 'grid',
  };
}

export function useGalleryLayout() {
  const [layout, changeLayout] = useState(galleryLayoutPreference);
  return { ...layout,
    setDensity(density: Density) { changeLayout(layout => ({ ...layout, density })); localStorage.setItem('repograph.gallery.density', density); },
    setArrange(arrange: Arrangement) { changeLayout(layout => ({ ...layout, arrange })); localStorage.setItem('repograph.gallery.arrange', arrange); },
  };
}
