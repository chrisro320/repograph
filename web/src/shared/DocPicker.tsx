import { t } from '../i18n';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { ArrowRight, Search } from 'lucide-react';
import type { DocSummary } from '@contract';
import { Dialog } from '../design/ui';
import { MaturityBadge } from './DocumentRows';
import { findShelfDocs } from './docSearch';
import './docPicker.css';

export function DocPicker({ title, caption, searchLabel, docs, disabled, close, select, footer }: {
  title: string; caption: string; searchLabel: string; docs: DocSummary[]; disabled?: (doc: DocSummary) => boolean;
  close: () => void; select: (path: string) => void; footer?: ReactNode;
}) {
  const [text, setText] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const results = useMemo(() => findShelfDocs(docs, text.trim()), [docs, text]);
  useEffect(() => { input.current?.focus(); }, []);
  return <Dialog title={title} open onClose={close}>
    <p className="doc-picker-caption">{caption}</p>
    <label className="doc-picker-search"><Search size={16} aria-hidden="true" /><input ref={input} type="search" aria-label={searchLabel} placeholder={t.shared.docPicker.documentSearchPlaceholder} value={text} onChange={event => setText(event.target.value)} /></label>
    <ul className="doc-picker-list">{results.map(item => <li key={item.path}><button type="button" className="select-row" disabled={disabled?.(item)} onClick={() => select(item.path)}>
      <span><strong>{item.title}</strong><small>{item.path}</small></span><MaturityBadge value={item.maturity} /><ArrowRight size={16} aria-hidden="true" />
    </button></li>)}{!results.length && <li className="doc-picker-caption">{t.shared.docPicker.noMatchingDocuments}</li>}</ul>
    {footer}
  </Dialog>;
}
