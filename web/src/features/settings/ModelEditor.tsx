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
import { ModelPicker, Price } from './ModelPicker';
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
    try { await judgeTools.test(tool); setConnection({ text: '連線成功。' }); }
    catch (failure) { setConnection({ text: errorMessage(failure), error: true }); }
    finally { setTesting(false); }
  }
  useCommandSection(sortable && !readOnly ? { title: '判讀順序', shortcuts: [{ keys: ['↑', '↓'], label: '把聚焦的模型往上或往下移' }] } : null, sectionLevel.page);
  return <div className="settings-workbench">
    <section className="settings-card" aria-label="判讀順序">
      <header className="settings-card-head"><div><h2>判讀順序</h2><p>失敗時依序嘗試備用模型。</p></div>
        {!hasSources && <ModelPicker models={models} order={draft} disabled={locked || !catalogReady} onAdd={id => edit(order => order.includes(id) ? order : [...order, id])} />}
      </header>
      <AccessNote meta={meta && readOnly && !meta.read_only ? { ...meta, read_only: true } : meta} className="settings-help" />
      <ol ref={list} className="settings-order" aria-label="主要與備援模型" data-pointer-zone>{draft.map((id, i) => {
        const m = modelMap.get(id), label = m?.label ?? id, rank = i === 0 ? '優先使用' : `備用 ${i}`;
        const source = dragFrom === i, destination = sortable && dragFrom !== -1 && !source;
        const modelName = <span className="settings-model-name">
          <span className="settings-model-title"><b>{label}</b>{m && <Price model={m} />}</span>{m && <small>{m.api}</small>}
        </span>;
        return <li key={id} className="select-row" data-flip={id} data-pointer-source={sortable || undefined} data-row-selected={i === 0 || undefined}
          data-pointer-drop={destination ? id : undefined} data-dragging={source || undefined}
          tabIndex={sortable ? 0 : -1} aria-label={`${rank}：${label}`}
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
              title="往上移" aria-label={`向上移動 ${label}`} onClick={event => moveRow(event.currentTarget.closest('li'), id, i - 1)}>
              <ArrowUp size={16} aria-hidden="true" />
            </Button>
            <Button className="quiet settings-row-action" disabled={!sortable || i === draft.length - 1}
              title="往下移" aria-label={`向下移動 ${label}`} onClick={event => moveRow(event.currentTarget.closest('li'), id, i + 1)}>
              <ArrowDown size={16} aria-hidden="true" />
            </Button>
            <Button className="quiet settings-row-action" disabled={locked}
              aria-label={`移除 ${label}`} title={`移除 ${label}`}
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
      {!draft.length && <p className="settings-help">目前未指定模型，判讀將暫停</p>}
      {catalogNote && <div className="settings-catalog-note" role="status"><span>{catalogNote}</span>
        {retryCatalog && <Button onClick={retryCatalog}>重讀模型清單</Button>}</div>}
      {!catalogReady && !catalogNote && <p className="settings-help">正在讀取模型清單…</p>}
      {!readOnly && notice?.tone === 'error' && <footer className="settings-save"><span role="alert" className="accent-ink">{notice.message}</span>
        {notice.conflict && <Button onClick={reload}>重新讀取順序</Button>}</footer>}
    </section>
    <aside className="settings-guide">
      <section className="settings-connection" aria-label="測試模型連線">
        <header><span className="settings-connection-icon"><KeyRound size={20} aria-hidden="true" /></span><h2>模型連線</h2></header>
        <div className="settings-key"><b>目前使用：{saved.model_order.length ? primary?.label ?? saved.model_order[0] : '尚未選擇模型'}</b>
          {saved.model_order.length > 0 && <Tag className={saved.key_status === 'configured' ? 'tag-good' : 'tag-warm'}>
            {saved.key_status === 'configured' ? '已設定連線金鑰' : '缺少連線金鑰'}</Tag>}
        </div>
        {saved.model_order.length > 0 && saved.key_status === 'missing' && <p>請先在判讀工具設定連線金鑰。</p>}
        {canTest && <>
          <Button disabled={!canTestNow} onClick={() => void testConnection()}><PlugZap size={16} aria-hidden="true" />{testing ? '正在測試…' : '測試目前模型'}</Button>
          <p role={connection?.error ? 'alert' : 'status'} className={`settings-test-message${connection?.error ? ' accent-ink' : connection ? ' settings-test-ok' : ''}`}>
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
