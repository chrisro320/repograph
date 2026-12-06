import { useId, useRef, useState } from 'react';
import { errorMessage, useRead } from '../../api/hooks';
import { Button, Dialog, Empty, Loading } from '../../design/ui';
import { number } from '../../shared/format';
import { Failure } from '../../shared/ui';

export function AddToSet({ count, writable, onClose, onAdd }: {
  count: number; writable: boolean; onClose: () => void; onAdd: (id: string) => Promise<void>;
}) {
  const group = useId();
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  const busy = useRef(false);
  const q = search.trim().toLocaleLowerCase();
  const { resource, retry } = useRead('sets', [{}]);
  const items = resource.state === 'ready' ? (q ? resource.data.items.filter(set => set.title.toLocaleLowerCase().includes(q)) : resource.data.items) : null;
  const target = items?.find(set => set.id === selected);
  const close = () => { if (!busy.current) onClose(); };

  async function add() {
    if (!target || !count || !writable || busy.current) return;
    busy.current = true;
    setWorking(true);
    setError('');
    try { await onAdd(target.id); }
    catch (reason) { setError(errorMessage(reason)); }
    finally { busy.current = false; setWorking(false); }
  }

  return <Dialog title="加入素材組…" open onClose={close}>
    <form className="set-picker" onSubmit={event => { event.preventDefault(); void add(); }}>
      <p>選擇要接收 {number.format(count)} 件素材的組。原始檔案不會搬動。</p>
      <label className="gallery-field">搜尋組名<input type="search" placeholder="輸入組名" value={search} disabled={working}
        onChange={event => { setSearch(event.target.value); setSelected(null); setError(''); }} /></label>
      {resource.state === 'error' ? <Failure error={resource.error} retry={retry} /> : !items ? <Loading>搜尋素材組…</Loading> : !items.length
        ? <Empty title={q ? '找不到符合的素材組' : '目前沒有素材組'}>{q ? '試試其他組名。' : '可先在畫廊使用「組成一組」。'}</Empty>
        : <fieldset className="set-picker-options" disabled={working}><legend className="visually-hidden">目標素材組</legend>
          {items.map(set => <label key={set.id}>
            <input type="radio" name={group} value={set.id} checked={selected === set.id} onChange={() => { setSelected(set.id); setError(''); }} />
            <span>{set.title}<small>{number.format(set.size)} 件{set.state === 'proposed' ? ' · 建議成組' : ''}</small></span>
          </label>)}
        </fieldset>}
      {error && <p className="review-warning" role="alert">{error}</p>}
      <div className="plan-actions"><Button disabled={working} onClick={close}>取消</Button>
        <Button type="submit" className="primary" disabled={!writable || working || !target || !count}>
          {working ? '加入中…' : target ? `加入「${target.title}」` : '加入素材組'}</Button></div>
    </form>
  </Dialog>;
}
