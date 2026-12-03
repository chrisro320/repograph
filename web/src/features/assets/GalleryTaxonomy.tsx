import { useEffect, useState } from 'react';
import type { CSSProperties } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import type { Taxonomy } from '@contract';
import { CategoryCounts, TreePicker } from '../../shared/TreePicker';
import { categoryRows, SUGGESTED, UNCATEGORIZED } from '../../shared/taxonomy';
import type { CategoryIndex } from '../../shared/taxonomy';
import { galleryUrl } from './galleryRoutes';

const expansionKey = 'repograph.gallery.expanded';
function savedExpansion(): Set<string> {
  try { return new Set(JSON.parse(sessionStorage.getItem(expansionKey) ?? '[]') as string[]); }
  catch { return new Set(); }
}

interface Props {
  taxonomy: Taxonomy;
  categories: CategoryIndex;
  value: string | null;
  params: URLSearchParams;
  select: (value: string | null) => void;
}

export function GalleryCategoryPicker({ taxonomy, value, select }: Pick<Props, 'taxonomy' | 'value' | 'select'>) {
  return <div className="gallery-category-picker"><TreePicker label="資產類別" nodes={taxonomy.assets} maxLeaf={taxonomy.max_leaf}
    value={value} onChange={select} filter={taxonomy.counts.assets} /></div>;
}

export function GalleryCategoryRail({ taxonomy, categories, params, value }: Omit<Props, 'select'>) {
  const [expanded, setExpanded] = useState(savedExpansion);
  useEffect(() => {
    const path = categories.get(value ?? '');
    if (path) setExpanded(previous => new Set([...previous, ...path.map(crumb => crumb.id)]));
  }, [value, categories]);
  useEffect(() => { try { sessionStorage.setItem(expansionKey, JSON.stringify([...expanded])); } catch { /* optional preference */ } }, [expanded]);
  const counts = taxonomy.counts.assets;
  const rows = categoryRows(taxonomy.assets, '', expanded);
  const option = (id: string | null, label: string, count: number) => <a className="category-rail-choice"
    href={categoryUrl(params, value === id ? null : id)} aria-current={value === id ? 'true' : undefined}>
    <span>{label}</span><CategoryCounts count={count} maxLeaf={taxonomy.max_leaf} /></a>;
  return <nav className="category-rail" aria-label="資產類別樹">
    <p className="kicker">分類索引</p>
    {option(null, '全部', counts.total)}
    {rows.map(row => <div key={row.id} className="category-rail-row" style={{ '--category-depth': row.depth } as CSSProperties}>
      {row.expandable ? <button type="button" aria-label={`${row.expanded ? '收合' : '展開'} ${row.label}`} aria-expanded={row.expanded}
        onClick={() => setExpanded(previous => {
          const next = new Set(previous);
          if (next.has(row.id)) next.delete(row.id); else next.add(row.id);
          return next;
        })}>{row.expanded ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronRight size={14} aria-hidden="true" />}</button>
        : <span aria-hidden="true" />}
      <a href={categoryUrl(params, value === row.id ? null : row.id)} aria-current={value === row.id ? 'true' : undefined} title={row.node?.note || undefined}>
        <span>{row.label}</span><CategoryCounts node={row.node} maxLeaf={taxonomy.max_leaf} /></a>
    </div>)}
    {!rows.length && <p className="category-rail-empty">此專案尚未設定類別。</p>}
    <div className="category-rail-footer">
      {option(UNCATEGORIZED, '未分類', counts.none)}{option(SUGGESTED, '待確認建議', counts.suggested)}
    </div>
  </nav>;
}

export function categoryUrl(params: URLSearchParams, category: string | null) {
  return galleryUrl(params, { category: category === SUGGESTED ? null : category, suggested: category === SUGGESTED ? '1' : null });
}

export function CategoryBreadcrumb({ value, categories, params }: Pick<Props, 'value' | 'categories' | 'params'>) {
  const crumbs = value ? categories.get(value) ?? [{ id: value, label: value === UNCATEGORIZED ? '未分類' : value === SUGGESTED ? '待確認建議' : value }] : [];
  return <nav className="category-breadcrumb" aria-label="目前資產類別"><ol>
    <li><a href={categoryUrl(params, null)} aria-current={crumbs.length ? undefined : 'page'}>全部</a></li>
    {crumbs.map((crumb, i) => <li key={crumb.id}><ChevronRight size={13} aria-hidden="true" />
      <a aria-current={i === crumbs.length - 1 ? 'page' : undefined} href={categoryUrl(params, crumb.id)}>{crumb.label}</a></li>)}
  </ol></nav>;
}
