import { useRef, useState } from 'react';
import type { TaxNode } from '@contract';
import { errorMessage } from '../../api/hooks';
import { Button, Dialog } from '../../design/ui';
import { number } from '../../shared/format';
import { TreePicker } from '../../shared/TreePicker';

export function CreateSet({ count, nodes, maxLeaf, writable, onClose, onCreate }: {
  count: number; nodes: TaxNode[]; maxLeaf: number | null; writable: boolean;
  onClose: () => void; onCreate: (title: string, category: string | null) => Promise<void>;
}) {
  const [title, setTitle] = useState('');
  const [category, setCategory] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  const busy = useRef(false);
  const locked = !writable || working;
  const close = () => { if (!busy.current) onClose(); };
  return <Dialog title="組成一組" open onClose={close}>
    <form className="plan-form" onSubmit={event => {
      event.preventDefault();
      if (!writable || busy.current || count < 2 || !title.trim()) return;
      busy.current = true;
      setWorking(true);
      setError('');
      void onCreate(title.trim(), category).catch(reason => setError(errorMessage(reason))).finally(() => {
        busy.current = false;
        setWorking(false);
      });
    }}>
      <p>將 {number.format(count)} 件素材組在一起。已屬於其他組的素材會移入新組，不會搬動原始檔案。</p>
      <label className="gallery-field">組名<input required value={title} onChange={event => setTitle(event.target.value)} disabled={locked} /></label>
      {nodes.length > 0 && <TreePicker label="組類別（選填）" placeholder="選擇組類別（選填）" nodes={nodes} maxLeaf={maxLeaf}
        value={category} onChange={setCategory} disabled={locked} clearable={category !== null} clearLabel="不設定組類別" />}
      {error && <p className="review-warning" role="alert">{error}</p>}
      <div className="plan-actions"><Button disabled={working} onClick={close}>取消</Button>
        <Button type="submit" className="primary" disabled={locked || count < 2 || !title.trim()}>{working ? '建立中…' : '建立素材組'}</Button></div>
    </form>
  </Dialog>;
}
