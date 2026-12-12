import { t } from '../../i18n';
import { useId, useRef } from 'react';
import type { ReactNode, RefObject } from 'react';
import { ScrollRail } from '../../design/ScrollRail';

export function GalleryScroller({ scroller, children }: { scroller: RefObject<HTMLDivElement | null>; children: ReactNode }) {
  const id = useId();
  const content = useRef<HTMLDivElement>(null);
  return <div className="gallery-scroll-frame">
    <div id={id} className="gallery-scroller" ref={scroller} tabIndex={0} aria-label={t.assets.wall.assetGrid} data-pointer-scroll="">
      <div className="gallery-scroll-content" ref={content}>{children}</div>
    </div>
    <ScrollRail className="gallery-scrollbar" scroller={scroller} content={content} controls={id} label={t.assets.wall.assetGridScrollbar} />
  </div>;
}
