import { t } from '../i18n';
import { useId, useRef, useState } from 'react';
import { errorMessage, useRead } from '../api/hooks';
import { Button, Dialog, Empty, Skeleton } from '../design/ui';
import { Failure } from './ui';
import './addToSet.css';

export function AddToSet({ count, blocked, pending, moving, exclude, initialName, operationError, onClose, onAdd, onCreate }: {
  count: number; blocked?: string; pending: boolean; moving: boolean; exclude?: string; initialName: string; operationError: string;
  onClose: () => void; onAdd: (id: string) => Promise<void>; onCreate: (title: string) => Promise<void>;
}) {
  const titleHint = useId();
  const titleInput = useRef<HTMLInputElement>(null);
  const [search, setSearch] = useState('');
  const [title, setTitle] = useState(initialName);
  const [nameError, setNameError] = useState(false);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  const busy = useRef(false);
  const q = search.trim().toLocaleLowerCase();
  const { resource, retry } = useRead('sets', [{}]);
  const sets = resource.state === 'ready' ? resource.data.items.filter(set => set.id !== exclude) : null;
  const items = q ? sets?.filter(set => set.title.toLocaleLowerCase().includes(q)) : sets;
  const locked = working || pending;
  const close = () => { if (!busy.current && !pending) onClose(); };

  async function perform(operation: () => Promise<void>) {
    if (busy.current || pending) return;
    if (blocked || !count) {
      setError(blocked || t.shared.general.selectAssetsFirst);
      return;
    }
    busy.current = true;
    setWorking(true);
    setError('');
    try { await operation(); }
    catch (reason) { setError(errorMessage(reason)); }
    finally { busy.current = false; setWorking(false); }
  }

  return <Dialog title={moving ? t.shared.general.moveToAnotherSet : t.shared.general.addToSetEllipsis} open onClose={close}>
    <div className="set-picker">
      <p>{t.shared.addToSet.setTransferPrompt(count, moving)}</p>
      <label className="gallery-field">{t.shared.addToSet.searchSetName}<input type="search" placeholder={t.shared.addToSet.enterSetName} value={search} disabled={locked}
        onChange={event => { setSearch(event.target.value); setError(''); }} /></label>
      {resource.state === 'error' ? <Failure error={resource.error} retry={retry} /> : !items ? <Skeleton variant="rows" count={4} label={t.shared.addToSet.searchingSets} /> : !items.length
        ? <Empty title={q ? t.shared.addToSet.noMatchingSets : t.shared.addToSet.noSets} />
        : <fieldset className="set-picker-options" disabled={locked}><legend className="visually-hidden">{t.shared.addToSet.targetSet}</legend>
          {items.map(set => <button type="button" key={set.id} onClick={() => void perform(() => onAdd(set.id))}>
            <span>{set.title}<small>{t.shared.general.itemCount(set.size)}{set.state === 'proposed' ? t.shared.addToSet.suggestedGrouping : ''}</small></span>
          </button>)}
        </fieldset>}
      <form className="set-picker-create" onSubmit={event => {
        event.preventDefault();
        if (locked || busy.current) return;
        if (!title.trim()) {
          setNameError(true);
          titleInput.current?.focus();
          return;
        }
        void perform(() => onCreate(title.trim()));
      }}>
        <label className="gallery-field">{t.shared.general.setName}<input ref={titleInput} value={title} disabled={locked}
          aria-describedby={nameError ? titleHint : undefined} aria-invalid={nameError || undefined}
          onChange={event => { setTitle(event.target.value); setNameError(false); }} /></label>
        {nameError && <p id={titleHint} className="review-warning" role="alert">{t.shared.general.enterName}</p>}
        {(error || operationError) && <p className="review-warning" role="alert">{error || operationError}</p>}
        <div className="plan-actions"><Button disabled={locked} onClick={close}>{t.common.cancel}</Button>
          <Button type="submit" className="primary" disabled={locked}>{t.shared.general.createSet}</Button></div>
      </form>
    </div>
  </Dialog>;
}
