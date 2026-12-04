import { useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import { Sparkles } from 'lucide-react';
import type { TaxNode } from '@contract';
import { Button, Dialog } from '../../design/ui';
import { number } from '../../shared/format';
import type { CategoryIndex } from '../../shared/taxonomy';
import { defaultRehomeSources, rehomeSourceOptions } from './taxonomyManage';

export function RehomePopover({
  target,
  nodes,
  categories,
  uncategorizedCount,
  movedFrom,
  busy,
  error,
  onClose,
  onStart,
}: {
  target: TaxNode;
  nodes: readonly TaxNode[];
  categories: CategoryIndex;
  uncategorizedCount: number;
  movedFrom?: readonly string[];
  busy: boolean;
  error: string;
  onClose: () => void;
  onStart: (sources: string[], note: string, noteChanged: boolean) => Promise<void>;
}) {
  const options = useMemo(
    () => rehomeSourceOptions(nodes, categories, target.id, uncategorizedCount),
    [nodes, categories, target.id, uncategorizedCount],
  );
  const [selected, setSelected] = useState<Set<string>>(
    () => new Set(defaultRehomeSources(options, target.id, movedFrom, uncategorizedCount)),
  );
  const [note, setNote] = useState(target.note);

  function toggleSource(id: string) {
    setSelected(previous => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (busy || !selected.size) return;
    const trimmed = note.trim();
    void onStart([...selected], trimmed, trimmed !== target.note.trim());
  }

  return (
    <Dialog open title={`請模型重新歸位至「${target.label}」`} onClose={() => { if (!busy) onClose(); }}>
      <form className="rehome-form" onSubmit={handleSubmit} data-rehome-dialog="true">
        <fieldset className="rehome-sources" disabled={busy}>
          <legend>從哪些類別尋找候選散圖？</legend>
          <div className="rehome-source-list">
            {options.map(option => (
              <label key={option.id} className="rehome-source-row">
                <input
                  type="checkbox"
                  checked={selected.has(option.id)}
                  onChange={() => toggleSource(option.id)}
                />
                <span className="rehome-source-label">
                  {option.label}
                  {option.hint && <small>{option.hint}</small>}
                </span>
                <span className="rehome-source-count">
                  {number.format(option.count)}
                  {option.suggested > 0 && <em className="rehome-source-suggested">+{number.format(option.suggested)}</em>}
                </span>
              </label>
            ))}
          </div>
        </fieldset>

        <label className="rehome-note-field">
          <span>給模型的界線說明（選填，修改會同步更新類別說明）</span>
          <input
            type="text"
            value={note}
            disabled={busy}
            placeholder="例如：介於建築與小道具之間的獨立物件，如木樁、馬車"
            onChange={event => setNote(event.target.value)}
          />
        </label>

        <p className="rehome-hint">結果只會寫入待確認建議，不會直接改動現有分類。</p>
        {error && <p className="rehome-error" role="alert">{error}</p>}

        <div className="rehome-actions">
          <Button className="quiet" disabled={busy} onClick={onClose}>取消</Button>
          <Button type="submit" className="primary" disabled={busy || !selected.size} data-rehome-start="true">
            <Sparkles size={15} aria-hidden="true" />
            {busy ? '啟動中…' : '開始'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
