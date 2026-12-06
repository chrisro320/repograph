import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight, FileImage, FileText, FolderTree, Search as SearchIcon, Tags } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { useRead } from '../api/hooks';
import { href } from '../routes';
import { Dialog } from '../design/ui';
import { indexCategories } from '../shared/taxonomy';
import { findShelfDocs } from '../features/docs/groups';
import { maturityLabels } from '../shared/documentMaturity';
import { SlidingSelection } from '../shared/SlidingSelection';

type Hit = { name: string; detail: string; to: string };
type Group = { label: string; action: string; icon: LucideIcon; hits: Hit[] };
const noGroups: Group[] = [];
const resultsId = 'project-search-results';

export function Search({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [text, setText] = useState('');
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const [settledOnly, setSettledOnly] = useState(false);
  const [previous, setPrevious] = useState(noGroups);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const lastQuery = useRef('');
  const typed = text.trim();
  useEffect(() => { if (open) input.current?.focus({ preventScroll: true }); }, [open]);
  useEffect(() => {
    if (!open || !typed) return;
    const timer = window.setTimeout(() => setQuery(typed), 180);
    return () => window.clearTimeout(timer);
  }, [open, typed]);

  const searching = open && !!typed;
  const enabled = searching && typed === query;
  const taxonomy = useRead('taxonomy', searching && !settledOnly ? [] : null);
  const documents = useRead('docs', searching ? [] : null);
  const assets = useRead('assets', enabled && !settledOnly ? [{ q: query, include_noise: false, limit: 6 }] : null);
  const tax = taxonomy.resource.state === 'ready' ? taxonomy.resource.data : null;
  const docs = documents.resource.state === 'ready' ? documents.resource.data.docs : null;
  const images = assets.resource.state === 'ready' ? assets.resource.data.items : null;
  const sources = settledOnly ? [documents] : [taxonomy, documents, assets];
  const pending = searching && (!enabled || sources.some(read => read.resource.state === 'loading'));
  const failed = enabled ? sources.filter(read => read.resource.state === 'error') : [];
  const categories = useMemo(() => (['assets', 'docs'] as const).flatMap(scope =>
    Array.from(indexCategories(tax?.[scope] ?? []).values(), crumbs => {
      const node = crumbs[crumbs.length - 1];
      const to = scope === 'assets' ? href('assets', { category: node.id })
        : href('docs', { shelf: crumbs.map(crumb => encodeURIComponent(`category:${crumb.id}`)).join('/') });
      const trail = crumbs.map(crumb => crumb.label).join(' › ');
      return { name: node.label, detail: `${scope === 'assets' ? '素材' : '文件'} · ${trail}`, trail, to };
    })), [tax]);
  const groups = useMemo(() => {
    if (!query) return noGroups;
    const needle = query.toLocaleLowerCase();
    const matchingCategories = categories.filter(category => category.trail.toLocaleLowerCase().includes(needle)).slice(0, 5);
    const matchingDocs = docs ? findShelfDocs(docs, query, settledOnly) : [];
    const hits = matchingDocs.slice(0, 5).map(doc => ({ name: doc.title,
      detail: `${maturityLabels[doc.maturity ?? 'none']} · ${doc.replaced_by ? '已有新版 · ' : ''}${doc.path}`, to: href('docs', { path: doc.path }) }));
    if (matchingDocs.length > hits.length) hits.push({ name: `查看全部 ${matchingDocs.length} 份文件`, detail: `搜尋「${query}」`,
      to: href('docs', { q: query, maturity: settledOnly ? 'settled' : undefined }) });
    const path = query.replace(/^\.\//, '').replace(/\/$/, '');
    const directPath = path.includes('/') || /\.[^.\s]+$/.test(path);
    return [
      { label: '文件', action: '開啟', icon: FileText, hits },
      { label: '分類', action: '打開分類', icon: Tags, hits: matchingCategories },
      { label: '素材', action: '開啟審閱', icon: FileImage, hits: images?.map(asset => ({
        name: asset.name, detail: asset.path, to: href('assets', { path: asset.path, preview: 1 }),
      })) ?? [] },
      { label: '其他入口', action: '前往', icon: FolderTree, hits: [
        ...(images?.length ? [{ name: '在畫廊查看全部素材', detail: `搜尋「${query}」`, to: href('assets', { q: query }) }] : []),
        ...(directPath ? [{ name: '在專案結構中開啟檔案位置', detail: path, to: href('tree', { path }) }] : []),
      ] },
    ].filter(group => group.hits.length > 0 && (!settledOnly || group.label === '文件'));
  }, [categories, docs, images, query, settledOnly]);
  useLayoutEffect(() => {
    if (!enabled || pending) return;
    setPrevious(groups);
    if (lastQuery.current !== query) {
      if (list.current) list.current.scrollTop = 0;
      lastQuery.current = query;
    }
  }, [enabled, groups, pending, query]);

  const shown = !typed ? noGroups : pending ? previous : groups;
  const count = shown.reduce((total, group) => total + group.hits.length, 0);
  const selected = !pending && count ? Math.min(active, count - 1) : -1;
  const resultId = (index: number) => `${resultsId}-${index}`;
  function move(index: number) {
    setActive(index);
    document.getElementById(resultId(index))?.scrollIntoView({ block: 'nearest' });
  }
  function close() {
    setText(''); setQuery(''); setPrevious(noGroups); setActive(0); setSettledOnly(false); onClose();
  }
  let row = 0;
  return <Dialog title="搜尋專案" open={open} onClose={close}
    onKeyDown={event => {
      if (event.nativeEvent.isComposing) return;
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); }
      if (event.target !== input.current || selected < 0) return;
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        move((selected + (event.key === 'ArrowDown' ? 1 : count - 1)) % count);
      } else if (event.key === 'Enter') {
        event.preventDefault();
        document.getElementById(resultId(selected))?.click();
      }
    }}>
    <div className="project-search-input"><SearchIcon size={20} aria-hidden="true" />
      <input ref={input} type="search" role="combobox" autoComplete="off" aria-label="搜尋素材、文件或分類"
        aria-controls={resultsId} aria-expanded={open && count > 0 && !pending}
        aria-activedescendant={selected >= 0 ? resultId(selected) : undefined}
        placeholder="輸入素材、文件或分類的名稱" value={text}
        onChange={event => { setText(event.target.value); setActive(0); }} />
    </div>
    <div className="project-search-content">
      <div className="project-search-summary" role="status">
        {!typed ? '不用離開現在的頁面，就能找到要看的東西。'
          : pending ? '正在搜尋…'
          : count ? `找到 ${count} 個入口` : failed.length ? '暫時無法搜尋所有內容。' : settledOnly ? '找不到相符的定案文件。取消「只看定案」可查其他內容。' : `找不到「${typed}」。試試較短的名稱。`}
        <label className="search-settled"><input type="checkbox" checked={settledOnly} onChange={event => {
          setSettledOnly(event.target.checked); setActive(0); if (list.current) list.current.scrollTop = 0;
        }} />只看定案</label>
        {!!failed.length && <button type="button" className="button quiet" onClick={() => failed.forEach(read => read.retry())}>重新搜尋</button>}
      </div>
      <SlidingSelection className="project-search-results" ref={list} id={resultsId} role="listbox" aria-label="搜尋結果" inert={pending} aria-busy={pending} options=".select-row">
        {shown.map(({ label, action, icon: Icon, hits }) => <section key={label} role="group" aria-label={label}>
          <h3 aria-hidden="true">{label}</h3>
          {hits.map(hit => {
            const index = row++;
            return <a className="project-search-hit select-row" key={hit.to} id={resultId(index)} href={hit.to} role="option"
              aria-selected={selected === index} tabIndex={-1} onClick={close}>
              <Icon size={18} aria-hidden="true" /><span><strong>{hit.name}</strong><small title={hit.detail}>{hit.detail}</small></span>
              <span className="project-search-action">{action}<ArrowRight size={15} aria-hidden="true" /></span>
            </a>;
          })}
        </section>)}
      </SlidingSelection>
    </div>
    <div className="project-search-keys" aria-hidden="true"><span><kbd>↑</kbd> <kbd>↓</kbd> 選取</span><span><kbd>Enter</kbd> 開啟</span><span><kbd>Esc</kbd> 關閉</span></div>
  </Dialog>;
}
