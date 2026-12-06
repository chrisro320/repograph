import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { ArrowRight, FolderTree, Search } from 'lucide-react';
import type { ClassifyScope, KeyDoc, Taxonomy, ZoneSummary } from '@contract';
import { useRead } from '../../api/hooks';
import { href } from '../../routes';
import { bytes, number } from '../../shared/format';
import { indexCategories } from '../../shared/taxonomy';
import { Failure } from '../../shared/ui';
import { zoneLabel } from '../../shared/zones';
import { sectionLevel, useCommandSection } from '../../shared/commandRegistry';
import { zoneHref } from './treemap';

export function categoryHref(scope: ClassifyScope, ancestry: readonly { id: string }[]) {
  return scope === 'assets' ? href('assets', { category: ancestry[ancestry.length - 1].id })
    : href('docs', { shelf: ancestry.map(node => encodeURIComponent(`category:${node.id}`)).join('/') });
}

type Hit = { name: string; scope: string; detail: string; to: string };
export function OverviewSearch({ zones, taxonomy, keyDocs }: { zones: ZoneSummary[]; taxonomy: Taxonomy | null; keyDocs: KeyDoc[] }) {
  const [text, setText] = useState(''), [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null), input = useRef<HTMLInputElement>(null);
  const resultsId = useId();
  const typed = text.trim(), needle = typed.toLocaleLowerCase();
  const show = open && !!typed;
  useEffect(() => {
    if (!show) return;
    const timer = window.setTimeout(() => setQuery(typed), 180);
    return () => window.clearTimeout(timer);
  }, [show, typed]);
  useEffect(() => {
    if (!show) return;
    const outside = (e: PointerEvent) => { if (!root.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [show]);
  const enabled = show && query === typed;
  const docs = useRead('docs', enabled ? [] : null);
  const assets = useRead('assets', enabled ? [{ q: query, include_noise: false, limit: 5 }] : null);
  const categories = useMemo(() => (['assets', 'docs'] as const).flatMap(scope =>
    [...indexCategories(taxonomy?.[scope] ?? []).values()].map(ancestry => {
      const node = ancestry[ancestry.length - 1];
      return { name: node.label, scope: scope === 'assets' ? '素材分類' : '文件分類', detail: ancestry.map(c => c.label).join(' › '),
        to: categoryHref(scope, ancestry), id: node.id };
    })), [taxonomy]);
  const hits: Hit[] = [];
  if (show) {
    const matches = (s: string) => s.toLocaleLowerCase().includes(needle);
    for (const z of zones.filter(z => matches(`${zoneLabel(z)} ${z.id} ${z.description} ${z.paths.join(' ')}`)).slice(0, 3)) {
      hits.push({ name: zoneLabel(z), scope: '分區', detail: `${number.format(z.files)} 檔 · ${bytes(z.bytes)}`, to: zoneHref(z) });
    }
    hits.push(...categories.filter(c => matches(`${c.detail} ${c.id}`)).slice(0, 3));
    const keys = keyDocs.filter(d => d.exists && matches(`${d.title} ${d.path}`)).slice(0, 2);
    for (const d of keys) hits.push({ name: d.title, scope: '核心文件', detail: d.path, to: href('docs', { path: d.path }) });
    if (enabled && docs.resource.state === 'ready') {
      for (const d of docs.resource.data.docs.filter(d => matches(`${d.title} ${d.path}`) && !keys.some(k => k.path === d.path)).slice(0, 3)) {
        hits.push({ name: d.title, scope: '文件', detail: d.path, to: href('docs', { path: d.path }) });
      }
    }
    if (enabled && assets.resource.state === 'ready') {
      for (const a of assets.resource.data.items.slice(0, 3)) hits.push({ name: a.name, scope: '素材', detail: a.path, to: href('assets', { path: a.path, preview: 1 }) });
    }
  }
  const visibleHits = hits.slice(0, 7);
  const loading = !enabled || docs.resource.state === 'loading' || assets.resource.state === 'loading';
  useCommandSection({
    title: '總覽搜尋',
    shortcuts: [
      { keys: ['↓'], label: '從搜尋框移到結果' },
      { keys: ['Enter'], label: '開啟第一筆結果' },
      { keys: ['Esc'], label: '收起結果' },
    ],
  }, sectionLevel.page);
  return <div className="bd2-search" role="search" ref={root} onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false); }}
    onKeyDown={e => {
      if (!show || e.nativeEvent.isComposing) return;
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); input.current?.focus(); setOpen(false); }
      else if (e.key === 'ArrowDown' && e.target === input.current) { e.preventDefault(); root.current?.querySelector('a')?.focus(); }
      else if (e.key === 'Enter' && e.target === input.current) {
        e.preventDefault();
        const hit = root.current?.querySelector<HTMLAnchorElement>('a.bd2-hit');
        if (hit) hit.click();
        else if (!loading) root.current?.querySelector<HTMLAnchorElement>('a.bd2-path-jump')?.click();
      }
    }}>
    <label className="bd2-search-box"><Search size={16} aria-hidden="true" />
      <input ref={input} type="search" value={text} placeholder="搜尋分區、分類或文件" aria-label="搜尋分區、分類、文件、資產或完整路徑"
        aria-controls={show ? resultsId : undefined} autoComplete="off" onFocus={() => setOpen(true)} onClick={() => setOpen(true)}
        onChange={e => { setText(e.target.value); setOpen(true); }} />
    </label>
    {show && <div id={resultsId} className="bd2-search-results" role="region" aria-label="即時搜尋結果">
      {visibleHits.map(hit => <a className="bd2-hit" key={`${hit.scope}:${hit.name}:${hit.to}`} href={hit.to} onClick={() => setOpen(false)}>
        <span><strong>{hit.name}</strong><small>{hit.detail}</small></span><span className="bd2-hit-scope">{hit.scope}</span>
      </a>)}
      {loading && <p role="status">正在搜尋文件與資產…</p>}
      {enabled && docs.resource.state === 'error' && <Failure error={docs.resource.error} retry={docs.retry} />}
      {enabled && assets.resource.state === 'error' && <Failure error={assets.resource.error} retry={assets.retry} />}
      {!visibleHits.length && enabled && docs.resource.state === 'ready' && assets.resource.state === 'ready' && <p role="status">沒有相符的結果。</p>}
      <a className="bd2-path-jump" href={href('tree', { path: typed.replace(/^\.\//, '').replace(/\/$/, '') })} onClick={() => setOpen(false)}>
        <FolderTree size={16} aria-hidden="true" /><span>前往完整路徑<small>{typed}</small></span><ArrowRight size={16} aria-hidden="true" />
      </a>
    </div>}
  </div>;
}
