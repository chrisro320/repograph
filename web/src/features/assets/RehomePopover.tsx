import { t, number } from '../../i18n';
import { useId, useMemo, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import type { Meta, TaxNode } from '@contract';
import { Button, Dialog } from '../../design/ui';
import { AccessNote } from '../../shared/AccessNote';
import { ClassificationIcon } from '../../shared/ClassificationIcon';
import type { CategoryIndex } from '../../shared/taxonomy';
import { defaultRehomeSources, rehomeSourceOptions } from './taxonomyManage';
import { CategoryPreviewPopover, useCategoryPreview } from '../../shared/CategoryPreviewPopover';
import { findCategoryNode, taxonomyHasVisuals } from '../../shared/categoryPreview';
import { UNCATEGORIZED } from '../../shared/taxonomy';

export function RehomePopover({
  meta,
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
  meta: Meta;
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
  const [sourceError, setSourceError] = useState(false);
  const sourceErrorId = useId();
  const listRef = useRef<HTMLDivElement>(null);
  const visuals = useMemo(() => taxonomyHasVisuals(nodes), [nodes]);
  const preview = useCategoryPreview(busy || !visuals);
  const selectableIds = useMemo(() => new Set(options.map(option => option.id)), [options]);

  function toggleSource(id: string) {
    if (!selected.has(id)) setSourceError(false);
    setSelected(previous => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    if (!selected.size) {
      setSourceError(true);
      return;
    }
    const trimmed = note.trim();
    void onStart([...selected], trimmed, trimmed !== target.note.trim());
  }

  return (
    <Dialog open title={t.assets.taxonomy.rehomeTitle(target.label)} onClose={() => { if (!busy) onClose(); }}>
      <form className="rehome-form" onSubmit={handleSubmit} data-rehome-dialog="true">
        <fieldset className="rehome-sources" disabled={busy}>
          <legend>{t.assets.taxonomy.whichCategoriesShouldBeSearchedForIndividualImageCandidates}</legend>
          <div ref={listRef} className="rehome-source-list">
            {options.map(option => {
              const optionNode = option.id === UNCATEGORIZED ? null : findCategoryNode(nodes, option.id);
              return <label
                key={option.id}
                className="rehome-source-row"
                onPointerEnter={visuals && optionNode ? event => preview.enter({ node: optionNode, anchor: event.currentTarget }, event) : undefined}
                onPointerLeave={visuals && optionNode ? event => preview.leave(event.currentTarget) : undefined}
              >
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
              </label>;
            })}
          </div>
        </fieldset>

        <label className="rehome-note-field">
          <span>{t.assets.taxonomy.boundaryInstructionsForTheModelOptionalChangesAlsoUpdateTheCategoryDescription}</span>
          <input
            type="text"
            value={note}
            disabled={busy}
            onChange={event => setNote(event.target.value)}
          />
        </label>
        <AccessNote meta={meta} className="rehome-error" />

        {error && <p className="rehome-error" role="alert">{error}</p>}

        <div className="rehome-actions">
          <Button className="quiet" disabled={busy} onClick={onClose}>{t.common.cancel}</Button>
          {sourceError && <span id={sourceErrorId} className="rehome-error" role="alert">{t.assets.taxonomy.selectAtLeastOneSource}</span>}
          <Button type="submit" className="primary" disabled={busy} aria-describedby={sourceError ? sourceErrorId : undefined} data-rehome-start="true">
            <ClassificationIcon size={16} />
            {busy ? t.assets.taxonomy.starting : t.assets.taxonomy.start}
          </Button>
        </div>
      </form>
      {visuals && <CategoryPreviewPopover
        controller={preview}
        containerRef={listRef}
        onSelect={preview.active && preview.active.node.children.some(child => selectableIds.has(child.id))
          ? entry => { if (selectableIds.has(entry.id)) toggleSource(entry.id); }
          : undefined}
      />}
    </Dialog>
  );
}
