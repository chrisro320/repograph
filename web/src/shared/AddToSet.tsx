import { useId, useRef, useState } from 'react';
import { errorMessage, useRead } from '../api/hooks';
import { Button, Dialog, Empty, Skeleton } from '../design/ui';
import { number } from './format';
import { Failure } from './ui';

export function AddToSet({ count, blocked, pending, moving, exclude, initialName, operationError, onClose, onAdd, onCreate }: {
  count: number; blocked?: string; pending: boolean; moving: boolean; exclude?: string; initialName: string; operationError: string;
  onClose: () => void; onAdd: (id: string) => Promise<void>; onCreate: (title: string) => Promise<void>;
}) {
  const group = useId();
  const titleHint = useId();
  const titleInput = useRef<HTMLInputElement>(null);
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [title, setTitle] = useState(initialName);
  const [nameError, setNameError] = useState(false);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  const busy = useRef(false);
  const q = search.trim().toLocaleLowerCase();
  const { resource, retry } = useRead('sets', [{}]);
  const sets = resource.state === 'ready' ? resource.data.items.filter(set => set.id !== exclude) : null;
  const items = q ? sets?.filter(set => set.title.toLocaleLowerCase().includes(q)) : sets;
  const target = !creating && items?.find(set => set.id === (selected ?? (sets?.length === 1 ? sets[0].id : null)));
  const locked = working || pending;
  const close = () => { if (!busy.current && !pending) onClose(); };

  async function add() {
    if (busy.current || pending) return;
    if (creating && !title.trim()) {
      setNameError(true);
      titleInput.current?.focus();
      return;
    }
    if (blocked || !count || (!creating && !target)) {
      setError(blocked || (!count ? '請先選取素材。' : '請選取或建立素材組'));
      return;
    }
    busy.current = true;
    setWorking(true);
    setError('');
    try {
      if (creating) await onCreate(title.trim());
      else if (target) await onAdd(target.id);
    }
    catch (reason) { setError(errorMessage(reason)); }
    finally { busy.current = false; setWorking(false); }
  }

  return <Dialog title={moving ? '移至另一組' : '加入素材組…'} open onClose={close}>
    <form className="set-picker" onSubmit={event => { event.preventDefault(); void add(); }}>
      <p>將 {number.format(count)} 件素材{moving ? '移至' : '加入'}：</p>
      <label className="gallery-field">搜尋組名<input type="search" placeholder="輸入組名" value={search} disabled={locked}
        onChange={event => { setSearch(event.target.value); setSelected(null); setError(''); }} /></label>
      {resource.state === 'error' ? <Failure error={resource.error} retry={retry} /> : !items ? <Skeleton variant="rows" count={4} label="搜尋素材組…" /> : !items.length
        ? <Empty title={q ? '找不到符合的素材組' : '目前沒有素材組'} />
        : <fieldset className="set-picker-options" disabled={locked}><legend className="visually-hidden">目標素材組</legend>
          {items.map(set => <label key={set.id}>
            <input type="radio" name={group} value={set.id} checked={target ? target.id === set.id : false}
              onChange={() => { setCreating(false); setSelected(set.id); setNameError(false); setError(''); }} />
            <span>{set.title}<small>{number.format(set.size)} 件{set.state === 'proposed' ? ' · 建議成組' : ''}</small></span>
          </label>)}
        </fieldset>}
      <div className="set-picker-options"><label>
        <input type="radio" name={group} checked={creating} disabled={locked}
          onChange={() => { setCreating(true); setError(''); }} /><span>建立新素材組</span>
      </label></div>
      {creating && <label className="gallery-field">組名<input ref={titleInput} value={title} disabled={locked}
        aria-describedby={nameError ? titleHint : undefined} aria-invalid={nameError || undefined}
        onChange={event => { setTitle(event.target.value); setNameError(false); }} /></label>}
      {creating && nameError && <p id={titleHint} className="review-warning" role="alert">請輸入名稱</p>}
      {(error || operationError) && <p className="review-warning" role="alert">{error || operationError}</p>}
      <div className="plan-actions"><Button disabled={locked} onClick={close}>取消</Button>
        <Button type="submit" className="primary" disabled={locked}>
          {locked ? (creating ? '建立中…' : moving ? '移動中…' : '加入中…') : creating ? '建立素材組'
            : target ? `${moving ? '移至' : '加入'}「${target.title}」` : moving ? '移至另一組' : '加入素材組'}</Button></div>
    </form>
  </Dialog>;
}
