export interface StageSize { width: number; height: number }
export interface StageView { zoom: number; x: number; y: number }
export interface StageGeometry { pane: StageSize; base: StageSize; natural: StageSize }
export const fittedStage: StageView = { zoom: 1, x: 0, y: 0 };

export function stageZoomLimit({ pane, base, natural }: StageGeometry) {
  return Math.max(4, 8 * natural.width / base.width, pane.width / base.width, pane.height / base.height);
}

export function closeUpZoom({ pane, base, natural }: StageGeometry) {
  return Math.max(2, pane.width / base.width, pane.height / base.height, natural.width / base.width);
}

export function clampStage(view: StageView, { pane, base }: StageGeometry): StageView {
  if (view.zoom <= 1.001) return fittedStage;
  const reach = (paneLength: number, baseLength: number) => Math.max(0, .5 - paneLength / (2 * baseLength * view.zoom));
  const x = reach(pane.width, base.width), y = reach(pane.height, base.height);
  return { zoom: view.zoom, x: Math.min(x, Math.max(-x, view.x)), y: Math.min(y, Math.max(-y, view.y)) };
}

export function zoomStage(view: StageView, geometry: StageGeometry, zoom: number, offsetX = 0, offsetY = 0): StageView {
  const next = Math.min(stageZoomLimit(geometry), Math.max(1, zoom));
  const { base } = geometry;
  return clampStage({
    zoom: next,
    x: view.x + offsetX / base.width * (1 / view.zoom - 1 / next),
    y: view.y + offsetY / base.height * (1 / view.zoom - 1 / next),
  }, geometry);
}

export function panStage(view: StageView, geometry: StageGeometry, dx: number, dy: number): StageView {
  const { base } = geometry;
  return clampStage({ zoom: view.zoom, x: view.x - dx / (base.width * view.zoom), y: view.y - dy / (base.height * view.zoom) }, geometry);
}
