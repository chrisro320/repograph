export type Placement = 'center' | 'above' | 'beside';
type Bounds = Pick<DOMRect, 'left' | 'top' | 'width' | 'height'>;

const margin = 12, gap = 8;
const fit = (value: number, max: number) => Math.max(margin, Math.min(value, max - margin));

export function mediaFrame(box: Bounds, vw: number, vh: number, placement: Placement, ratio: number) {
  const beside = placement === 'beside';
  const topRoom = box.top - gap - margin, bottomRoom = vh - box.top - box.height - gap - margin;
  const leftRoom = box.left - gap - margin, rightRoom = vw - box.left - box.width - gap - margin;
  const right = rightRoom >= 256 || rightRoom >= leftRoom;
  let maxW = Math.min(vw - margin * 2, beside ? 256 : 520);
  let maxH = Math.min(vh - margin * 2, beside ? 256 : Math.min(400, vh * .62));
  if (beside) maxW = Math.min(maxW, Math.max(leftRoom, rightRoom));
  const aspect = Math.max(.55, Math.min(ratio, 2.2));
  const above = topRoom >= Math.min(maxH, maxW / aspect) || topRoom >= bottomRoom;
  if (placement === 'above') maxH = Math.min(maxH, Math.max(above ? topRoom : bottomRoom, 96));
  const width = Math.max(1, Math.floor(Math.min(maxW, maxH * aspect)));
  const height = Math.max(1, Math.round(width / aspect));
  const cx = box.left + box.width / 2, cy = box.top + box.height / 2;
  let x = cx - width / 2, y = cy - height / 2;
  if (beside) x = right ? box.left + box.width + gap : box.left - gap - width;
  if (placement === 'above') y = above ? box.top - gap - height : box.top + box.height + gap;
  return { x: fit(x, vw - width), y: fit(y, vh - height), width, height };
}

export function dockFrame(box: Bounds, vw: number, vh: number) {
  const edge = 8, space = 8, preferredWidth = 320, preferredHeight = 280;
  const viewportWidth = Math.max(0, vw - edge * 2), viewportHeight = Math.max(0, vh - edge * 2);
  const left = Math.max(0, Math.min(viewportWidth, box.left - space - edge));
  const right = Math.max(0, Math.min(viewportWidth, vw - edge - box.left - box.width - space));
  const above = Math.max(0, Math.min(viewportHeight, box.top - space - edge));
  const below = Math.max(0, Math.min(viewportHeight, vh - edge - box.top - box.height - space));
  const clamp = (value: number, max: number) => Math.max(edge, Math.min(value, max));
  const side = Math.max(left, right), vertical = Math.max(above, below);
  if (viewportWidth < 96 || viewportHeight < 80) return null;
  if (side >= 160 || (vertical < 80 && side >= 96)) {
    const useRight = right >= preferredWidth || right >= left;
    const width = Math.floor(Math.min(preferredWidth, useRight ? right : left));
    const height = Math.floor(Math.min(preferredHeight, viewportHeight));
    return {
      x: clamp(useRight ? box.left + box.width + space : box.left - space - width, vw - edge - width),
      y: clamp(box.top + (box.height - height) / 2, vh - edge - height),
      width, height, side: useRight ? 'right' : 'left',
    };
  }
  if (vertical < 80) return null;
  const useAbove = above >= preferredHeight || above >= below;
  const width = Math.floor(Math.min(preferredWidth, viewportWidth));
  const height = Math.floor(Math.min(preferredHeight, useAbove ? above : below));
  return {
    x: clamp(box.left + (box.width - width) / 2, vw - edge - width),
    y: clamp(useAbove ? box.top - space - height : box.top + box.height + space, vh - edge - height),
    width, height, side: useAbove ? 'above' : 'below',
  };
}
