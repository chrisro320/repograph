import { useEffect, useRef, useState } from 'react';
import type { SuggestionAcceptResult } from '@contract';
import { api } from '../../api';
import type { AssetQuery, AssetSuggestionPreview } from '../../api';
import { errorMessage, useRead } from '../../api/hooks';
import { Button, Dialog, Loading } from '../../design/ui';
import { number } from '../../shared/format';
import { categoryPath, UNCATEGORIZED } from '../../shared/taxonomy';
import type { CategoryIndex } from '../../shared/taxonomy';
import type { OrphanClass } from './galleryQuery';
import { matchesGroup, onlyPlans } from './gallerySelection';
import type { OrphanGroups } from './gallerySelection';

const skipped = { no_suggestion: '已無待確認建議', unknown_category: '建議類別不在目前的類別樹', not_found: '找不到檔案' };

export function GallerySuggestions({ query, groups, orphan, categories, revision, writable }: {
  query: AssetQuery; groups: OrphanGroups; orphan: OrphanClass | null; categories: CategoryIndex; revision: string | null; writable: boolean;
}) {
  const { resource } = useRead('assets', onlyPlans(query) ? null : [{ ...query, suggested: true, limit: 1 }]);
  const reported = resource.state === 'ready' ? resource.data.total : 0;
  const [orphanCount, setOrphanCount] = useState<number | null>(null);
  const [orphanError, setOrphanError] = useState('');
  const [dialog, setDialog] = useState(false);
  const [writing, setWriting] = useState(false);
  const [preview, setPreview] = useState<AssetSuggestionPreview | null>(null);
  const [error, setError] = useState('');
  const [receipt, setReceipt] = useState<SuggestionAcceptResult | null>(null);
  const load = useRef<AbortController | null>(null);

  useEffect(() => {
    if (!orphan || !groups || !reported || revision === null) return;
    const control = new AbortController();
    api.collectAssetSuggestions(query, control.signal).then(result => {
      setOrphanError('');
      setOrphanCount(result.items.filter(item => matchesGroup(item.path, orphan, groups)).length);
    }).catch(reason => { if (!control.signal.aborted) setOrphanError(errorMessage(reason)); });
    return () => control.abort();
  }, [orphan, groups, query, revision, reported]);
  useEffect(() => () => load.current?.abort(), []);

  async function open() {
    load.current?.abort();
    const control = new AbortController();
    load.current = control;
    setDialog(true);
    setPreview(null);
    setReceipt(null);
    setError('');
    try {
      const result = await api.collectAssetSuggestions(query, control.signal);
      setPreview(orphan ? { ...result, items: result.items.filter(item => matchesGroup(item.path, orphan, groups)) } : result);
    } catch (reason) { if (!control.signal.aborted) setError(errorMessage(reason)); }
  }

  async function accept() {
    if (!writable || !preview?.items.length || writing) return;
    setWriting(true);
    try {
      const { item } = await api.acceptSuggestions(preview.items.map(entry => entry.path), preview.revision);
      setReceipt(item);
      setDialog(false);
    } catch (reason) { setError(errorMessage(reason)); }
    finally { setWriting(false); }
  }

  const counts = new Map<string | null, number>();
  if (preview) for (const { suggestion } of preview.items) {
    const category = suggestion?.category ?? null;
    counts.set(category, (counts.get(category) ?? 0) + 1);
  }
  const count = orphan ? reported && (orphanCount ?? 0) : reported;
  const formattedCount = number.format(count);
  const scope = query.suggestion === UNCATEGORIZED ? '未提出類別變更' : query.suggestion ? categoryPath(categories, query.suggestion) : null;
  const scopeDescription = scope ? `「${scope}」${query.suggestion === UNCATEGORIZED ? '批次中的' : '底下'}` : '目前篩選範圍的';
  const action = count > 0 && <Button className="primary"
    onClick={() => void open()} disabled={!writable} title={!writable ? '型錄無法寫入。' : undefined}>
    整批接受 {formattedCount} 件</Button>;
  return <>
    <header className="gallery-suggestion-heading">
      <div><h2>待確認建議{scope && ` · ${scope}`}</h2>
        <p aria-live="polite">{resource.state === 'error' || orphanError ? '無法讀取件數'
          : resource.state === 'loading' || (orphan && reported > 0 && orphanCount === null) ? '正在核對件數…' : `${formattedCount} 件`}</p></div>
      {action}
    </header>
    {orphanError && reported > 0 && <span className="gallery-suggested-message" role="alert">無法核對待確認建議：{orphanError}</span>}
    {receipt && <div className="gallery-suggested-message" role="status">已接受 {number.format(receipt.accepted.length)} 件，跳過 {number.format(receipt.skipped.length)} 件。
      {!!receipt.skipped.length && <details><summary>查看跳過原因</summary><ul>{receipt.skipped.map(item =>
        <li key={item.path}><code>{item.path}</code> · {skipped[item.reason]}</li>)}</ul></details>}</div>}
    {dialog && <Dialog title={`接受建議 · ${scope ?? '目前的建議佇列'}`} open onClose={() => {
      if (!writing) { load.current?.abort(); setDialog(false); }
    }}>
      <div className="gallery-suggestion-dialog">
        {error ? <p role="alert">{error}</p> : preview ? <>
          <p>將接受{scopeDescription} {number.format(preview.items.length)} 件建議（含尚未載入畫面的項目）。</p>
          {counts.size > 0 ? <ul>{[...counts].map(([category, n]) => <li key={category ?? ''}>
            <span>{category ? categoryPath(categories, category) : '未提出類別變更'}</span><strong>{number.format(n)} 件</strong>
          </li>)}</ul> : <p>目前沒有待確認的建議。</p>}
        </> : <Loading>核對所有符合篩選的建議…</Loading>}
        <div className="plan-actions"><Button disabled={writing} onClick={() => { load.current?.abort(); setDialog(false); }}>取消</Button>
          {error ? <Button onClick={() => void open()}>重新核對</Button>
            : <Button className="primary gallery-suggestion-confirm" disabled={!writable || !preview?.items.length || writing} onClick={() => void accept()}>
              {writing ? '寫入中…' : preview ? `接受這 ${number.format(preview.items.length)} 件` : '接受建議'}</Button>}</div>
      </div>
    </Dialog>}
  </>;
}
