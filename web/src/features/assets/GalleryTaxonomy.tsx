import { useEffect, useState } from 'react';
import type { CSSProperties } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import type { Taxonomy } from '@contract';
import { CategoryCounts, TreePicker } from '../../shared/TreePicker';
import { categoryRows, SUGGESTED, UNCATEGORIZED } from '../../shared/taxonomy';
import type { CategoryIndex } from '../../shared/taxonomy';
import { number } from '../../shared/format';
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
  suggestion: string | undefined;
}

export function GalleryCategoryPicker({ taxonomy, value, suggestion, params }: Omit<Props, 'categories'>) {
  const bySuggestion = !!suggestion || value === SUGGESTED;
  const counts = taxonomy.counts.assets;
  return <div className="gallery-category-picker"><TreePicker label={bySuggestion ? '建議類別' : '資產類別'} nodes={taxonomy.assets} maxLeaf={taxonomy.max_leaf}
    value={suggestion ?? value} filter={bySuggestion ? { bySuggestion, suggested: counts.suggested } : counts}
    onChange={id => { window.location.hash = bySuggestion && id && id !== SUGGESTED ? suggestionUrl(params, id) : categoryUrl(params, id); }} /></div>;
}

export function GalleryCategoryRail({ taxonomy, categories, params, value, suggestion }: Props) {
  const [expanded, setExpanded] = useState(savedExpansion);
  useEffect(() => {
    const path = categories.get(suggestion ?? value ?? '');
    if (path) setExpanded(previous => new Set([...previous, ...path.map(crumb => crumb.id)]));
  }, [value, suggestion, categories]);
  useEffect(() => { try { sessionStorage.setItem(expansionKey, JSON.stringify([...expanded])); } catch { /* optional preference */ } }, [expanded]);
  const counts = taxonomy.counts.assets;
  const rows = categoryRows(taxonomy.assets, '', expanded);
  const option = (id: string | null, label: string, count: number) => <a className="category-rail-choice"
    href={categoryUrl(params, id)} aria-current={!suggestion && value === id ? 'true' : undefined}>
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
      <a href={categoryUrl(params, !suggestion && value === row.id ? null : row.id)} aria-current={!suggestion && value === row.id ? 'true' : undefined}
        title={row.node?.note || undefined}><span>{row.label}</span><CategoryCounts node={row.node} maxLeaf={taxonomy.max_leaf} showSuggested={false} /></a>
      {!!row.node?.suggested && <a className="category-rail-suggestion" href={suggestionUrl(params, row.id)} aria-current={suggestion === row.id ? 'page' : undefined}
        aria-label={`${row.label}：${number.format(row.node.suggested)} 筆待確認建議`}>+{number.format(row.node.suggested)} 建議</a>}
    </div>)}
    {!rows.length && <p className="category-rail-empty">此專案尚未設定類別。</p>}
    <div className="category-rail-footer">
      {option(UNCATEGORIZED, '未分類', counts.none)}{option(SUGGESTED, '待確認建議', counts.suggested)}
    </div>
  </nav>;
}

export function categoryUrl(params: URLSearchParams, category: string | null) {
  return galleryUrl(params, { category: category === SUGGESTED ? null : category, suggested: category === SUGGESTED ? '1' : null, suggestion: null });
}

export function suggestionUrl(params: URLSearchParams, id: string) {
  return galleryUrl(params, { suggestion: id, category: null, suggested: null });
}

export function CategoryBreadcrumb({ value, suggestion, categories, params }: Omit<Props, 'taxonomy'>) {
  const scope = suggestion ?? value;
  const path = scope ? categories.get(scope) ?? [{ id: scope, label: scope === UNCATEGORIZED
    ? suggestion ? '未提出類別變更' : '未分類' : scope === SUGGESTED ? '待確認建議' : scope }] : [];
  const crumbs = suggestion ? [{ id: SUGGESTED, label: '待確認建議' }, ...path] : path;
  return <nav className="category-breadcrumb" aria-label="目前資產類別"><ol>
    <li><a href={categoryUrl(params, null)} aria-current={crumbs.length ? undefined : 'page'}>全部</a></li>
    {crumbs.map((crumb, i) => <li key={crumb.id}><ChevronRight size={13} aria-hidden="true" />
      <a aria-current={i === crumbs.length - 1 ? 'page' : undefined}
        href={suggestion && crumb.id !== SUGGESTED ? suggestionUrl(params, crumb.id) : categoryUrl(params, crumb.id)}>{crumb.label}</a></li>)}
  </ol></nav>;
}
