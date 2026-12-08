export interface Rect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface MediaDimensions {
  width?: number | null;
  height?: number | null;
}

export function renderedImageRect(box: Rect, naturalWidth: number, naturalHeight: number, objectFit = 'contain'): Rect {
  if (box.width <= 0 || box.height <= 0 || naturalWidth <= 0 || naturalHeight <= 0) return box;
  if (objectFit === 'cover' || objectFit === 'fill') return box;
  const scale = objectFit === 'none'
    ? 1
    : objectFit === 'scale-down'
      ? Math.min(1, box.width / naturalWidth, box.height / naturalHeight)
      : Math.min(box.width / naturalWidth, box.height / naturalHeight);
  const width = Math.min(box.width, naturalWidth * scale);
  const height = Math.min(box.height, naturalHeight * scale);
  return {
    left: box.left + (box.width - width) / 2,
    top: box.top + (box.height - height) / 2,
    width,
    height,
  };
}

export function stageImageRect(
  stageBox: Rect,
  intrinsic: MediaDimensions | undefined,
  fallbackWidth: number,
  fallbackHeight: number,
): Rect | null {
  if (stageBox.width < 4 || stageBox.height < 4) return null;
  const hasIntrinsic = !!intrinsic?.width && intrinsic.width > 0 && !!intrinsic.height && intrinsic.height > 0;
  const naturalWidth = hasIntrinsic ? intrinsic.width! : fallbackWidth;
  const naturalHeight = hasIntrinsic ? intrinsic.height! : fallbackHeight;
  const rect = renderedImageRect(stageBox, naturalWidth, naturalHeight, 'contain');
  return rect.width >= 4 && rect.height >= 4 ? rect : null;
}

export function intersectRect(a: Rect, b: Rect): Rect | null {
  const left = Math.max(a.left, b.left);
  const top = Math.max(a.top, b.top);
  const right = Math.min(a.left + a.width, b.left + b.width);
  const bottom = Math.min(a.top + a.height, b.top + b.height);
  if (right <= left || bottom <= top) return null;
  return { left, top, width: right - left, height: bottom - top };
}

export function visibleCoverage(rect: Rect, bounds: Rect): number {
  const area = rect.width * rect.height;
  if (area <= 0) return 0;
  const overlap = intersectRect(rect, bounds);
  if (!overlap) return 0;
  return (overlap.width * overlap.height) / area;
}

export function flightKeyframes(from: Rect, to: Rect, fromRadius: string, toRadius: string) {
  const dx = from.left + from.width / 2 - (to.left + to.width / 2);
  const dy = from.top + from.height / 2 - (to.top + to.height / 2);
  const sx = from.width / Math.max(to.width, 1);
  const sy = from.height / Math.max(to.height, 1);
  return [
    { transform: `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})`, borderRadius: fromRadius },
    { transform: 'translate(0px, 0px) scale(1, 1)', borderRadius: toRadius },
  ];
}

function scaledRadius(radius: string, scale: number) {
  const match = /^(\d+(?:\.\d+)?)px$/.exec(radius.trim());
  if (!match || scale <= 0.01) return radius;
  return `${Number(match[1]) / scale}px`;
}

export function coverFlightKeyframes(
  thumb: Rect,
  stage: Rect,
  thumbRadius: string,
  stageRadius: string,
  direction: 'open' | 'close',
) {
  const s = Math.max(thumb.width / Math.max(stage.width, 1), thumb.height / Math.max(stage.height, 1));
  const dx = thumb.left + thumb.width / 2 - (stage.left + stage.width / 2);
  const dy = thumb.top + thumb.height / 2 - (stage.top + stage.height / 2);
  const cropX = Math.max(0, (stage.width - thumb.width / Math.max(s, 0.001)) / 2);
  const cropY = Math.max(0, (stage.height - thumb.height / Math.max(s, 0.001)) / 2);
  const atThumb = {
    transform: `translate(${dx}px, ${dy}px) scale(${s}, ${s})`,
    clipPath: `inset(${cropY}px ${cropX}px round ${scaledRadius(thumbRadius, s)})`,
  };
  const atStage = {
    transform: 'translate(0px, 0px) scale(1, 1)',
    clipPath: `inset(0px 0px round ${stageRadius})`,
  };
  return direction === 'open' ? [atThumb, atStage] : [atStage, atThumb];
}

export function flightCanvasSize(
  naturalWidth: number,
  naturalHeight: number,
  from: Rect,
  to: Rect,
  devicePixelRatio = 1,
): { width: number; height: number } {
  const dpr = Math.min(Math.max(devicePixelRatio || 1, 1), 2);
  const maxEdge = Math.max(from.width, from.height, to.width, to.height) * dpr;
  const sourceEdge = Math.max(naturalWidth, naturalHeight, 1);
  const scale = Math.min(1, maxEdge / sourceEdge);
  return {
    width: Math.max(1, Math.round(naturalWidth * scale)),
    height: Math.max(1, Math.round(naturalHeight * scale)),
  };
}
