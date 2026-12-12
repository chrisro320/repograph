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
