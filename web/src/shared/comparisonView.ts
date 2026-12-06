export interface ImageSize { width: number; height: number }
export interface ComparisonView { zoom: number | null; x: number; y: number }
export const fittedView: ComparisonView = { zoom: null, x: 0, y: 0 };

export function fitComparison(pane: ImageSize, sizes: readonly ImageSize[]) {
  return sizes.reduce((fit, size) => Math.min(fit, pane.width / size.width, pane.height / size.height), 1);
}

export function positionComparison(view: ComparisonView, pane: ImageSize, sizes: readonly ImageSize[], zoom: number,
  dx = 0, dy = 0): ComparisonView {
  const x = Math.max(0, ...sizes.map(size => (size.width - pane.width / zoom) / 2));
  const y = Math.max(0, ...sizes.map(size => (size.height - pane.height / zoom) / 2));
  return { zoom: view.zoom, x: Math.min(x, Math.max(-x, view.x + dx / zoom)), y: Math.min(y, Math.max(-y, view.y + dy / zoom)) };
}

export function zoomComparison(view: ComparisonView, pane: ImageSize, sizes: readonly ImageSize[], factor: number, x = 0, y = 0) {
  const fit = fitComparison(pane, sizes);
  const old = view.zoom ?? fit;
  const zoom = Math.min(8, Math.max(Math.min(fit, 0.125), old * factor));
  return positionComparison({ zoom, x: view.x + x / zoom - x / old, y: view.y + y / zoom - y / old }, pane, sizes, zoom);
}

export function sameImageSize(a?: ImageSize, b?: ImageSize) {
  return !!a && !!b && a.width === b.width && a.height === b.height;
}
