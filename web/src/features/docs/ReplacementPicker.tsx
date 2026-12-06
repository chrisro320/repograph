import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight, Search } from 'lucide-react';
import type { DocDetail, DocSummary } from '@contract';
import { Dialog } from '../../design/ui';
import { MaturityBadge } from '../../shared/DocumentRows';
import { findShelfDocs } from './groups';

export function ReplacementPicker({ doc, docs, close, select }: { doc: DocDetail; docs: DocSummary[]; close: () => void; select: (path: string | null) => void }) {
  const [text, setText] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const currentDocs = useMemo(() => docs.filter(item => item.path !== doc.path && !item.replaced_by && !item.pending_replaced_by), [docs, doc.path]);
  const results = useMemo(() => findShelfDocs(currentDocs, text.trim()), [currentDocs, text]);
  useEffect(() => { input.current?.focus(); }, []);
  return <Dialog title="改以這份為準" open onClose={close}>
    <p className="doc-picker-caption">選擇取代「{doc.title}」的文件。原本的內容會保留。</p>
    <label className="doc-picker-search"><Search size={17} aria-hidden="true" /><input ref={input} type="search" aria-label="搜尋新版文件" placeholder="輸入文件名稱或檔名" value={text} onChange={event => setText(event.target.value)} /></label>
    <ul className="doc-picker-list">{results.map(item => <li key={item.path}><button type="button" className="select-row" disabled={item.path === doc.replaced_by?.path} onClick={() => select(item.path)}>
      <span><strong>{item.title}</strong><small>{item.path}</small></span><MaturityBadge value={item.maturity} /><ArrowRight size={15} aria-hidden="true" />
    </button></li>)}{!results.length && <li className="doc-picker-caption">沒有符合的文件。</li>}</ul>
    {doc.replaced_by && <button className="button quiet" type="button" onClick={() => select(null)}>取消取代關係</button>}
  </Dialog>;
}
