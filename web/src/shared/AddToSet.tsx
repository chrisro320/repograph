import { t } from '../i18n';
import { useId, useRef, useState } from 'react';
import { errorMessage, useRead } from '../api/hooks';
import { Button, Dialog, Empty, Skeleton } from '../design/ui';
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
      setError(blocked || (!count ? t.shared.general.selectAssetsFirst : t.shared.addToSet.selectOrCreateSet));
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

  return <Dialog title={moving ? t.shared.general.moveToAnotherSet : t.shared.general.addToSetEllipsis} open onClose={close}>
    <form className="set-picker" onSubmit={event => { event.preventDefault(); void add(); }}>
      <p>{t.shared.addToSet.setTransferPrompt(count, moving)}</p>
      <label className="gallery-field">{t.shared.addToSet.searchSetName}<input type="search" placeholder={t.shared.addToSet.enterSetName} value={search} disabled={locked}
        onChange={event => { setSearch(event.target.value); setSelected(null); setError(''); }} /></label>
      {resource.state === 'error' ? <Failure error={resource.error} retry={retry} /> : !items ? <Skeleton variant="rows" count={4} label={t.shared.addToSet.searchingSets} /> : !items.length
        ? <Empty title={q ? t.shared.addToSet.noMatchingSets : t.shared.addToSet.noSets} />
        : <fieldset className="set-picker-options" disabled={locked}><legend className="visually-hidden">{t.shared.addToSet.targetSet}</legend>
          {items.map(set => <label key={set.id}>
            <input type="radio" name={group} value={set.id} checked={target ? target.id === set.id : false}
              onChange={() => { setCreating(false); setSelected(set.id); setNameError(false); setError(''); }} />
            <span>{set.title}<small>{t.shared.general.itemCount(set.size)}{set.state === 'proposed' ? t.shared.addToSet.suggestedGrouping : ''}</small></span>
          </label>)}
        </fieldset>}
      <div className="set-picker-options"><label>
        <input type="radio" name={group} checked={creating} disabled={locked}
          onChange={() => { setCreating(true); setError(''); }} /><span>{t.shared.addToSet.createNewSet}</span>
      </label></div>
      {creating && <label className="gallery-field">{t.shared.general.setName}<input ref={titleInput} value={title} disabled={locked}
        aria-describedby={nameError ? titleHint : undefined} aria-invalid={nameError || undefined}
        onChange={event => { setTitle(event.target.value); setNameError(false); }} /></label>}
      {creating && nameError && <p id={titleHint} className="review-warning" role="alert">{t.shared.general.enterName}</p>}
      {(error || operationError) && <p className="review-warning" role="alert">{error || operationError}</p>}
      <div className="plan-actions"><Button disabled={locked} onClick={close}>{t.common.cancel}</Button>
        <Button type="submit" className="primary" disabled={locked}>
          {locked ? (creating ? t.shared.general.creating : moving ? t.shared.addToSet.moving : t.shared.general.adding) : creating ? t.shared.general.createSet
            : target ? t.shared.addToSet.setTransferTarget(target.title, moving) : moving ? t.shared.general.moveToAnotherSet : t.shared.addToSet.addToSet}</Button></div>
    </form>
  </Dialog>;
}
