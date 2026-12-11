import { t } from '../../i18n';
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, Check, GripVertical, KeyRound, PlugZap, X } from 'lucide-react';
import type { JudgeModel } from '@contract';
import { judgeTools } from '../../api';
import { errorMessage, useMeta } from '../../api/hooks';
import { Button, Tag } from '../../design/ui';
import { AccessNote } from '../../shared/AccessNote';
import { PointerDragOverlay, pointerDropLabel, usePointerDrag, usePointerDrop } from '../../shared/pointerDrag';
import { sectionLevel, useCommandSection } from '../../shared/commandRegistry';
import { UndoBar } from '../../shared/UndoBar';
import { useReflow } from '../../shared/listMotion';
import { ModelPicker } from './ModelPicker';
import { moveModel } from './order';
import type { ModelOrder } from './useModelOrder';

type Connection = { text: string; error?: boolean };
export function ModelEditor({ tool, models, orderState, readOnly, canTest, catalogReady, catalogNote, reload, retryCatalog, hasSources }: {
  tool: string; models: JudgeModel[]; orderState: ModelOrder; readOnly: boolean; canTest: boolean; hasSources: boolean;
  catalogReady: boolean; catalogNote: string; reload: () => void; retryCatalog?: () => void;
}) {
  const { saved, order: draft, edit, busy, notice, setNotice, canUndo, undo } = orderState;
  const { meta } = useMeta();
  const [testing, setTesting] = useState(false);
  const [connection, setConnection] = useState<Connection | null>(null);
  const list = useRef<HTMLOListElement>(null);
  useReflow(list, ':scope > li');
  const { drag, start, ghost } = usePointerDrag<{ id: string; row: HTMLLIElement }>();
  const refocus = useRef<HTMLLIElement | null>(null);
  const modelMap = useMemo(() => new Map(models.map(m => [m.id, m])), [models]);
  const locked = readOnly, sortable = !locked && draft.length > 1;
  const dragFrom = drag ? draft.indexOf(drag.payload.id) : -1;
  const primary = modelMap.get(saved.model_order[0]);
  useLayoutEffect(() => { refocus.current?.focus({ preventScroll: true }); refocus.current = null; }, [draft]);
  function moveRow(row: HTMLLIElement | null, model: string, to: number) {
    refocus.current = row;
    edit(order => moveModel(order, model, to));
  }
  usePointerDrop(list, key => {
    if (sortable && drag) moveRow(drag.payload.row, drag.payload.id, draft.indexOf(key));
  });
  const canTestNow = canTest && !busy && !testing && draft.length > 0;
  async function testConnection() {
    if (!canTestNow) return;
    setTesting(true); setConnection(null);
    try { await judgeTools.test(tool); setConnection({ text: t.settings.connectionSuccessful }); }
    catch (failure) { setConnection({ text: errorMessage(failure), error: true }); }
    finally { setTesting(false); }
  }
  useCommandSection(sortable && !readOnly ? { title: t.settings.classificationOrder, shortcuts: [{ keys: ['↑', '↓'], label: t.settings.moveTheFocusedModelUpOr }] } : null, sectionLevel.page);
  return <div className="settings-workbench">
    <section className="settings-card" aria-label={t.settings.classificationOrder}>
      <header className="settings-card-head"><div><h2>{t.settings.classificationOrder}</h2><p>{t.settings.tryFallbackModelsInOrderWhen}</p></div>
        {!hasSources && <ModelPicker models={models} order={draft} disabled={locked || !catalogReady} onAdd={id => edit(order => order.includes(id) ? order : [...order, id])} />}
      </header>
      <AccessNote meta={meta && readOnly && !meta.read_only ? { ...meta, read_only: true } : meta} className="settings-help" />
      <ol ref={list} className="settings-order" aria-label={t.settings.primaryAndFallbackModels} data-pointer-zone>{draft.map((id, i) => {
        const m = modelMap.get(id), label = m?.label ?? id, rank = i === 0 ? t.settings.primary : t.settings.fallbackRank(i);
        const source = dragFrom === i, destination = sortable && dragFrom !== -1 && !source;
        const modelName = <span className="settings-model-name">
          <b>{label}</b>{m && <small>{m.api}</small>}
        </span>;
        return <li key={id} className="select-row" data-flip={id} data-pointer-source={sortable || undefined} data-row-selected={i === 0 || undefined}
          data-pointer-drop={destination ? id : undefined} data-dragging={source || undefined}
          tabIndex={sortable ? 0 : -1} aria-label={t.settings.rankedModel(rank, label)}
          onKeyDown={e => {
            if (!sortable || e.target !== e.currentTarget || e.altKey || e.ctrlKey || e.metaKey || !['ArrowUp', 'ArrowDown'].includes(e.key)) return;
            e.preventDefault();
            const to = i + (e.key === 'ArrowUp' ? -1 : 1);
            if (to >= 0 && to < draft.length) moveRow(e.currentTarget, id, to);
          }} onPointerDown={sortable ? e => {
            if (e.target instanceof Element && e.target.closest('button')) return;
            const row = e.currentTarget;
            start(e, () => ({
              payload: { id, row },
              preview: <>
                <GripVertical aria-hidden="true" size={16} />
                <span className="pointer-drag-name">{label}</span><small className="pointer-drag-detail">{rank}</small>
              </>,
            }));
          } : undefined}>
          {!readOnly && <GripVertical aria-hidden="true" size={16} className="settings-grip" />}
          <span className="settings-position">{rank}</span>{modelName}
          <div className="settings-row-actions">
            <Button className="quiet settings-row-action" disabled={!sortable || i === 0}
              title={t.settings.moveUp} aria-label={t.settings.moveModelUp(label)} onClick={event => moveRow(event.currentTarget.closest('li'), id, i - 1)}>
              <ArrowUp size={16} aria-hidden="true" />
            </Button>
            <Button className="quiet settings-row-action" disabled={!sortable || i === draft.length - 1}
              title={t.settings.moveDown} aria-label={t.settings.moveModelDown(label)} onClick={event => moveRow(event.currentTarget.closest('li'), id, i + 1)}>
              <ArrowDown size={16} aria-hidden="true" />
            </Button>
            <Button className="quiet settings-row-action" disabled={locked}
              aria-label={t.settings.removeNamed(label)} title={t.settings.removeNamed(label)}
              onClick={e => {
                const row = e.currentTarget.closest('li');
                const neighbor = row?.nextElementSibling ?? row?.previousElementSibling;
                if (neighbor instanceof HTMLElement) neighbor.focus({ preventScroll: true });
                edit(order => order.filter(key => key !== id));
              }}><X size={16} aria-hidden="true" /></Button>
          </div>
          {destination && <span className="settings-drop-slot" data-side={dragFrom > i ? 'before' : 'after'} data-pointer-feedback aria-hidden="true">
            <span className="settings-drop-rank">{pointerDropLabel({ action: 'position', target: i + 1 })}</span>
          </span>}
        </li>;
      })}</ol>
      {!draft.length && <p className="settings-help">{t.settings.noModelSelectedAiClassificationIs}</p>}
      {catalogNote && <div className="settings-catalog-note" role="status"><span>{catalogNote}</span>
        {retryCatalog && <Button onClick={retryCatalog}>{t.settings.reloadModelList}</Button>}</div>}
      {!catalogReady && !catalogNote && <p className="settings-help">{t.settings.loadingModelList}</p>}
      {!readOnly && notice?.tone === 'error' && <footer className="settings-save"><span role="alert" className="pending-ink">{notice.message}</span>
        {notice.conflict && <Button onClick={reload}>{t.settings.reloadOrder}</Button>}</footer>}
    </section>
    <aside className="settings-guide">
      <section className="settings-connection" aria-label={t.settings.testModelConnection}>
        <header><span className="settings-connection-icon"><KeyRound size={20} aria-hidden="true" /></span><h2>{t.settings.modelConnection}</h2></header>
        <div className="settings-key"><b>{t.settings.currentlyUsing(saved.model_order.length ? primary?.label ?? saved.model_order[0] : t.settings.noModelSelected)}</b>
          {saved.model_order.length > 0 && <Tag className={saved.key_status === 'configured' ? 'tag-good' : 'tag-warm'}>
            {saved.key_status === 'configured' ? t.settings.connectionKeyConfigured : t.settings.connectionKeyMissing}</Tag>}
        </div>
        {saved.model_order.length > 0 && saved.key_status === 'missing' && <p>{t.settings.setAConnectionKeyInThe}</p>}
        {canTest && <>
          <Button disabled={!canTestNow} onClick={() => void testConnection()}><PlugZap size={16} aria-hidden="true" />{testing ? t.settings.testing : t.settings.testCurrentModel}</Button>
          <p role={connection?.error ? 'alert' : 'status'} className={`settings-test-message${connection?.error ? ' settings-test-error' : connection ? ' settings-test-ok' : ''}`}>
            {connection && !connection.error && <Check size={16} aria-hidden="true" />}
            {connection?.text}
          </p>
        </>}
      </section>
    </aside>
    <PointerDragOverlay drag={drag} ghost={ghost} />
    <UndoBar notice={notice?.tone === 'error' ? null : notice} canUndo={canUndo} canJudge={false} undoing={busy}
      onUndo={undo} onDismiss={() => setNotice(null)} />
  </div>;
}
