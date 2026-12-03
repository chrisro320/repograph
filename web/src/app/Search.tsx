import { useEffect, useRef, useState } from 'react';
import { ArrowRight, FileImage, FileText, FolderTree, Search as SearchIcon } from 'lucide-react';
import { useRead } from '../api/hooks';
import { href } from '../routes';
import { Dialog, Loading } from '../design/ui';
import { Failure } from '../shared/ui';

export function Search({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [text, setText] = useState('');
  const [query, setQuery] = useState('');
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { if (open) input.current?.focus(); }, [open]);
  useEffect(() => {
    const id = setTimeout(() => setQuery(text.trim()), 180);
    return () => clearTimeout(id);
  }, [text]);
  const enabled = !!(open && query);
  const docResult = useRead('docs', enabled ? [] : null);
  // Quick results skip process files and third-party code; the gallery link below searches everything.
  const assetResult = useRead('assets', enabled ? [{ q: query, include_noise: false, limit: 8 }] : null);
  const needle = query.toLocaleLowerCase();
  const docs = docResult.resource.state === 'ready' ? docResult.resource.data.docs.filter(doc =>
    `${doc.title} ${doc.path}`.toLocaleLowerCase().includes(needle)).slice(0, 6) : [];
  const assets = assetResult.resource.state === 'ready' ? assetResult.resource.data.items : [];
  const typed = text.trim();
  const looksLikePath = typed.includes('/') || /\.[^.\s]+$/.test(typed);
  const loading = docResult.resource.state === 'loading' || assetResult.resource.state === 'loading';
  const noMatches = docResult.resource.state === 'ready' && assetResult.resource.state === 'ready' && !docs.length && !assets.length;
  return <Dialog title="搜尋專案" open={open} onClose={onClose}>
    <div className="search-input"><SearchIcon size={19} aria-hidden="true" />
      <input ref={input} type="search" aria-label="搜尋文件、資產或輸入完整路徑" placeholder="文件、資產或完整路徑" value={text} onChange={e => setText(e.target.value)} />
    </div>
    <div className="search-results">
      {!typed ? <p className="muted">依文件標題、資產名稱搜尋，或輸入倉庫內的完整相對路徑。</p> :
        typed !== query || loading ? <Loading>搜尋中…</Loading> : <>
          {docResult.resource.state === 'error' && <Failure error={docResult.resource.error} retry={docResult.retry} />}
          {assetResult.resource.state === 'error' && <Failure error={assetResult.resource.error} retry={assetResult.retry} />}
          {noMatches && <p className="muted">沒有相符的文件或資產。</p>}
          {docs.map(doc => <a className="search-result" key={doc.path} onClick={onClose} href={href('docs', { path: doc.path })}>
            <FileText size={17} aria-hidden="true" /><span>{doc.title}<code>{doc.path}</code></span><ArrowRight size={15} aria-hidden="true" />
          </a>)}
          {assets.map(asset => <a className="search-result" key={asset.path} onClick={onClose} href={href('assets', { path: asset.path })}>
            <FileImage size={17} aria-hidden="true" /><span>{asset.name}<code>{asset.path}</code></span><ArrowRight size={15} aria-hidden="true" />
          </a>)}
          {assets.length > 0 && <a className="search-result" onClick={onClose} href={href('assets', { q: query })}>
            <FileImage size={17} aria-hidden="true" /><span>在資產畫廊查看全部結果<code>含過程檔與第三方</code></span><ArrowRight size={15} aria-hidden="true" />
          </a>}
        </>}
      {typed && (looksLikePath || noMatches) && <a className="search-result" href={href('tree', { path: typed.replace(/^\.\//, '').replace(/\/$/, '') })} onClick={onClose}>
        <FolderTree size={18} aria-hidden="true" /><span>前往完整路徑<code>{typed}</code></span><ArrowRight size={16} aria-hidden="true" />
      </a>}
    </div>
  </Dialog>;
}
