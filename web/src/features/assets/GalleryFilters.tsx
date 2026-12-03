import { useEffect, useRef, useState } from 'react';
import { Search } from 'lucide-react';
import { deferFilterEdit, navigateFilters } from './galleryRoutes';

export function FilterSelect({ name, label, all, value, choices }: { name: string; label: string; all: string; value: string; choices: Record<string, string> }) {
  return <label className="gallery-field">{label}<select aria-label={label} value={value} onChange={e => navigateFilters(name === 'ref' ? { ref: e.target.value, orphan: null } : { [name]: e.target.value })}>
    <option value="">{all}</option>{value && !Object.hasOwn(choices, value) && <option value={value}>{value.split(',').map(v => choices[v] ?? v).join('、')}</option>}
    {Object.entries(choices).map(([key, text]) => <option value={key} key={key}>{text}</option>)}
  </select></label>;
}

export function FilterText({ initial }: { initial: string }) {
  const [value, setValue] = useState(initial);
  const cancel = useRef<(() => void) | null>(null);
  const composing = useRef(false);
  const snapshot = window.location.hash;
  useEffect(() => {
    setValue(initial);
    return () => { cancel.current?.(); };
  }, [initial, snapshot]);
  const commit = (text: string, immediate = false) => {
    cancel.current?.();
    const apply = () => navigateFilters({ q: text.trim() }, true, snapshot);
    if (immediate) apply();
    else cancel.current = deferFilterEdit(snapshot, () => window.location.hash, window, apply);
  };
  return <label className="gallery-search"><Search size={16} aria-hidden="true" />
    <input type="search" aria-label="搜尋資產關鍵字" placeholder="搜尋資產" value={value} onChange={event => {
        const text = event.target.value;
        setValue(text);
        if (!composing.current) commit(text);
      }} onCompositionStart={() => { composing.current = true; cancel.current?.(); }} onCompositionEnd={event => { composing.current = false; commit(event.currentTarget.value); }}
      onKeyDown={event => { if (event.key === 'Enter' && !composing.current) commit(value, true); }} />
  </label>;
}
