import { t } from '../../i18n';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Search } from 'lucide-react';
import type { Taxonomy } from '@contract';
import { deferFilterEdit, galleryUrl, navigateFilters } from './galleryRoutes';

export function FilterSelect({ name, label, all, value, choices }: { name: string; label: string; all: string; value: string; choices: Record<string, string> }) {
  return <label className="gallery-field">{label}<select aria-label={label} value={value} onChange={e => {
    const next = e.target.value;
    navigateFilters({ [name]: next, ...(name === 'ref' && { orphan: null }), ...(name === 'kind' && next === 'psd' && { sets: 'files' }) });
  }}>
    <option value="">{all}</option>{value && !Object.hasOwn(choices, value) && <option value={value}>{value.split(',').map(v => choices[v] ?? v).join('、')}</option>}
    {Object.entries(choices).map(([key, text]) => <option value={key} key={key}>{text}</option>)}
  </select></label>;
}

export function FilterText({ initial, hash, snapshot }: { initial: string; hash: string; snapshot: string }) {
  const [value, setValue] = useState(initial);
  const cancel = useRef<(() => void) | null>(null);
  const composing = useRef(false);
  useLayoutEffect(() => { setValue(initial); }, [initial, hash]);
  useEffect(() => () => cancel.current?.(), [snapshot]);
  const commit = (text: string, immediate = false) => {
    cancel.current?.();
    const apply = () => navigateFilters({ q: text.trim() }, true, snapshot);
    if (immediate) apply();
    else cancel.current = deferFilterEdit(snapshot, () => window.location.hash, window, apply);
  };
  return <label className="gallery-search"><Search size={16} aria-hidden="true" />
    <input type="search" aria-label={t.assets.filters.searchAssetKeywords} placeholder={t.assets.filters.searchFileNamesOrKeywords} value={value} onChange={event => {
        const text = event.target.value;
        setValue(text);
        if (!composing.current) commit(text);
      }} onCompositionStart={() => { composing.current = true; cancel.current?.(); }} onCompositionEnd={event => { composing.current = false; commit(event.currentTarget.value); }}
      onKeyDown={event => { if (event.key === 'Enter' && !composing.current) commit(value, true); }} />
  </label>;
}

export function GalleryTags({ tags, selected = [], params }: { tags: Taxonomy['tags']; selected?: string[]; params: URLSearchParams }) {
  const available = tags.filter(tag => tag.count > 0);
  if (!available.length) return null;
  return <nav className="gallery-tag-shortcuts" aria-label={t.assets.filters.filterTagsMatchAllSelected}>
    <span>{t.assets.shared.tags}</span>{available.map(tag => {
      const active = selected.includes(tag.id);
      const next = active ? selected.filter(id => id !== tag.id) : [...selected, tag.id];
      return <a className="select-row" key={tag.id} href={galleryUrl(params, { tag: next.join(',') })} aria-current={active ? 'true' : undefined}
        title={t.assets.filters.tagAction(active, tag.label)}>{tag.label} <small>{t.assets.filters.repositoryCount(tag.count)}</small></a>;
    })}
  </nav>;
}
