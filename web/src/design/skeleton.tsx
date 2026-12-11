import type { CSSProperties } from 'react';
import { t } from '../i18n';

export type SkeletonVariant = 'cards' | 'rows' | 'tree' | 'article' | 'detail' | 'panel' | 'media' | 'inline' | 'tile' | 'gallery';

const rowWidths = [
  ['58%', '36%'],
  ['72%', '44%'],
  ['48%', '32%'],
  ['66%', '40%'],
  ['54%', '30%'],
  ['62%', '38%'],
] as const;

const treePattern = [
  [0, '56%'],
  [1, '64%'],
  [1, '48%'],
  [2, '58%'],
  [1, '52%'],
  [0, '60%'],
  [1, '44%'],
] as const;

const articleLines = [
  ['96%', '92%', '88%', '64%'],
  ['94%', '90%', '76%'],
  ['92%', '86%', '94%', '52%'],
] as const;

const inlineWidths = ['76%', '58%', '68%', '46%', '62%'] as const;

function Bar({ className = '', width }: { className?: string; width?: string }) {
  return <span className={`skeleton-block ${className}`} style={width ? { inlineSize: width } : undefined} aria-hidden="true" />;
}

export function Skeleton({ variant = 'rows', label = t.common.loading, count, thumb = false, sidebar = true, className = '' }: {
  variant?: SkeletonVariant;
  label?: string;
  count?: number;
  thumb?: boolean;
  sidebar?: boolean;
  className?: string;
}) {
  if (variant === 'gallery') {
    const total = count ?? 8;
    return <div className={`skeleton skeleton-gallery ${className}`} data-no-sidebar={!sidebar || undefined} role="status">
      <span className="visually-hidden">{label}</span>
      {sidebar && <div className="skeleton-gallery-side" aria-hidden="true">
        <Bar className="skeleton-line-sm" width="46%" />
        {Array.from({ length: 8 }, (_, i) => {
          const [depth, width] = treePattern[i % treePattern.length];
          return <div key={i} className="skeleton-tree-row" style={{ '--depth': depth } as CSSProperties}>
            <Bar className="skeleton-tree-dot" />
            <Bar className="skeleton-line" width={width} />
          </div>;
        })}
      </div>}
      <div className="skeleton-gallery-main" aria-hidden="true">
        <div className="skeleton-gallery-bar">
          <Bar className="skeleton-gallery-pill" width="128px" />
          <Bar className="skeleton-gallery-pill" width="96px" />
          <Bar className="skeleton-gallery-pill" width="84px" />
        </div>
        <div className="skeleton skeleton-cards">
          {Array.from({ length: total }, (_, i) => <div key={i} className="skeleton-card">
            <Bar className="skeleton-card-media" />
            <Bar className="skeleton-line" width={rowWidths[i % rowWidths.length][0]} />
            <Bar className="skeleton-line-sm" width={rowWidths[i % rowWidths.length][1]} />
          </div>)}
        </div>
      </div>
    </div>;
  }
  if (variant === 'tile') {
    return <div className={`skeleton skeleton-tile ${className}`} role="status">
      <span className="visually-hidden">{label}</span>
      <Bar className="skeleton-tile-media" />
      <div className="skeleton-tile-caption" aria-hidden="true"><Bar className="skeleton-line" width="68%" /></div>
    </div>;
  }
  if (variant === 'media') {
    return <div className={`skeleton skeleton-media ${className}`} role="status">
      <span className="visually-hidden">{label}</span>
      <Bar className="skeleton-media-box" />
    </div>;
  }
  if (variant === 'cards') {
    const total = count ?? 6;
    return <div className={`skeleton skeleton-cards ${className}`} role="status">
      <span className="visually-hidden">{label}</span>
      {Array.from({ length: total }, (_, i) => <div key={i} className="skeleton-card" aria-hidden="true">
        <Bar className="skeleton-card-media" />
        <Bar className="skeleton-line" width={rowWidths[i % rowWidths.length][0]} />
        <Bar className="skeleton-line-sm" width={rowWidths[i % rowWidths.length][1]} />
      </div>)}
    </div>;
  }
  if (variant === 'tree') {
    const total = count ?? 7;
    return <div className={`skeleton skeleton-tree ${className}`} role="status">
      <span className="visually-hidden">{label}</span>
      {Array.from({ length: total }, (_, i) => {
        const [depth, width] = treePattern[i % treePattern.length];
        return <div key={i} className="skeleton-tree-row" style={{ '--depth': depth } as CSSProperties} aria-hidden="true">
          <Bar className="skeleton-tree-dot" />
          <Bar className="skeleton-line" width={width} />
        </div>;
      })}
    </div>;
  }
  if (variant === 'article') {
    return <div className={`skeleton skeleton-article ${className}`} role="status">
      <span className="visually-hidden">{label}</span>
      <div className="skeleton-article-head" aria-hidden="true">
        <Bar className="skeleton-line-lg" width="54%" />
        <Bar className="skeleton-line-sm" width="32%" />
      </div>
      {articleLines.map((paragraph, p) => <div key={p} className="skeleton-paragraph" aria-hidden="true">
        {paragraph.map((width, l) => <Bar key={l} className="skeleton-line" width={width} />)}
      </div>)}
    </div>;
  }
  if (variant === 'detail') {
    return <div className={`skeleton skeleton-detail ${className}`} role="status">
      <span className="visually-hidden">{label}</span>
      <Bar className="skeleton-detail-media" />
      <div className="skeleton-row-lines" aria-hidden="true">
        <Bar className="skeleton-line-lg" width="64%" />
        <Bar className="skeleton-line-sm" width="42%" />
      </div>
      <div className="skeleton-detail-actions" aria-hidden="true">
        <Bar className="skeleton-detail-button" />
        <Bar className="skeleton-detail-button" />
      </div>
      <div className="skeleton-paragraph" aria-hidden="true">
        <Bar className="skeleton-line" width="82%" />
        <Bar className="skeleton-line" width="66%" />
        <Bar className="skeleton-line" width="54%" />
      </div>
    </div>;
  }
  if (variant === 'panel') {
    return <div className={`skeleton skeleton-panel ${className}`} role="status">
      <span className="visually-hidden">{label}</span>
      <Bar className="skeleton-panel-hero" />
      <div className="skeleton-panel-grid" aria-hidden="true">
        <div className="skeleton-card"><Bar className="skeleton-line-lg" width="48%" /><Bar className="skeleton-line" width="84%" /><Bar className="skeleton-line" width="66%" /></div>
        <div className="skeleton-card"><Bar className="skeleton-line-lg" width="44%" /><Bar className="skeleton-line" width="78%" /><Bar className="skeleton-line" width="58%" /></div>
      </div>
    </div>;
  }
  if (variant === 'inline') {
    const total = count ?? 5;
    return <div className={`skeleton skeleton-inline ${className}`} role="status">
      <span className="visually-hidden">{label}</span>
      {Array.from({ length: total }, (_, i) => <Bar key={i} className="skeleton-line" width={inlineWidths[i % inlineWidths.length]} />)}
    </div>;
  }
  const total = count ?? 5;
  return <div className={`skeleton skeleton-rows ${className}`} role="status">
    <span className="visually-hidden">{label}</span>
    {Array.from({ length: total }, (_, i) => {
      const [primary, secondary] = rowWidths[i % rowWidths.length];
      return <div key={i} className="skeleton-row" data-thumb={thumb || undefined} aria-hidden="true">
        {thumb && <Bar className="skeleton-thumb" />}
        <div className="skeleton-row-lines">
          <Bar className="skeleton-line" width={primary} />
          <Bar className="skeleton-line-sm" width={secondary} />
        </div>
      </div>;
    })}
  </div>;
}
