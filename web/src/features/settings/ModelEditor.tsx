import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, Check, GripVertical, KeyRound, PlugZap, Undo2, X } from 'lucide-react';
import type { JudgeModel, JudgeToolConfig } from '@contract';
import { judgeTools, RequestError } from '../../api';
import { errorMessage } from '../../api/hooks';
import { Button, Tag } from '../../design/ui';
import type { ManageNotice } from '../../shared/manageNotice';
import { PointerDragOverlay, pointerDropLabel, usePointerDrag, usePointerDrop } from '../../shared/pointerDrag';
import { shortcutLabel } from '../../shared/shortcuts';
import { sectionLevel, useCommandSection } from '../../shared/commandRegistry';
import { UndoBar } from '../../shared/UndoBar';
import { useReflow } from '../../shared/listMotion';
import { ModelPicker, Price } from './ModelPicker';
import { changeOrder, moveModel, readUndo, rememberUndo, sameOrder } from './order';

type Action = 'save' | 'undo' | 'test';
type WriteNotice = ManageNotice & { conflict?: boolean };
type Connection = { text: string; error?: boolean };
export function ModelEditor({ tool, models, initial, readOnly, canTest, catalogReady, catalogNote, reload, retryCatalog }: {
  tool: string; models: JudgeModel[]; initial: JudgeToolConfig; readOnly: boolean; canTest: boolean;
  catalogReady: boolean; catalogNote: string; reload: () => void; retryCatalog?: () => void;
}) {
  const [saved, setSaved] = useState(initial), [draft, setDraft] = useState(initial.model_order);
  const [previous, setPrevious] = useState(() => readUndo(tool, initial.model_order)), [busy, setBusy] = useState<Action | null>(null);
  const [notice, setNotice] = useState<WriteNotice | null>(null), [connection, setConnection] = useState<Connection | null>(null);
  const lastRead = useRef(initial);
  const working = useRef(false);
  const list = useRef<HTMLOListElement>(null);
  useReflow(list, ':scope > li');
  const { drag, start, ghost } = usePointerDrag<{ id: string; row: HTMLLIElement }>();
  const refocus = useRef<HTMLLIElement | null>(null);
  const help = useId(), modelMap = useMemo(() => new Map(models.map(m => [m.id, m])), [models]);
  const dirty = !sameOrder(saved.model_order, draft), locked = readOnly || !!busy;
  const sortable = !locked && draft.length > 1;
  const dragFrom = drag ? draft.indexOf(drag.payload.id) : -1;
  const primary = modelMap.get(saved.model_order[0]);
  useEffect(() => {
    if (lastRead.current === initial) return;
    lastRead.current = initial;
    if (sameOrder(saved.model_order, initial.model_order) && saved.key_status === initial.key_status) return;
    setSaved(initial); setDraft(initial.model_order);
    setPrevious(readUndo(tool, initial.model_order)); setNotice(null); setConnection(null);
  }, [initial, saved, tool]);
  function edit(fn: (order: string[]) => string[]) {
    if (locked) return;
    setDraft(fn); setNotice(null);
  }
  async function act(action: Action) {
    if (working.current || (action !== 'test' && readOnly) || (action === 'test' && (dirty || !canTest))) return;
    if (action === 'undo' && (!previous || dirty) || action === 'save' && !dirty) return;
    working.current = true; setBusy(action);
    if (action === 'test') setConnection(null); else setNotice(null);
    try {
      if (action === 'test') {
        await judgeTools.test(tool); setConnection({ text: '連線成功，模型能判讀測試圖。' });
      } else {
        const result = await judgeTools.save(tool, changeOrder(saved, action === 'undo' ? previous! : draft));
        const undo = action === 'save' ? saved.model_order : null;
        rememberUndo(tool, undo, result.model_order); setPrevious(undo); setSaved(result); setDraft(result.model_order); setConnection(null);
        setNotice({ message: action === 'save' ? '已儲存。下次判讀會使用新順序。' : '已復原原本的模型順序。', undoable: action === 'save' });
        reload();
      }
    } catch (error) {
      const conflict = error instanceof RequestError && error.code === 'conflict';
      const text = conflict ? '模型順序已在別處變更。重新讀取後再調整。' : errorMessage(error);
      if (action === 'test') setConnection({ text, error: true });
      else setNotice({ message: text, undoable: false, tone: 'error', conflict });
    } finally { working.current = false; setBusy(null); }
  }
  useLayoutEffect(() => { refocus.current?.focus({ preventScroll: true }); refocus.current = null; }, [draft]);
  function moveRow(row: HTMLLIElement | null, model: string, to: number) {
    refocus.current = row;
    edit(order => moveModel(order, model, to));
  }
  usePointerDrop(list, key => {
    if (sortable && drag) moveRow(drag.payload.row, drag.payload.id, draft.indexOf(key));
  });
  const canUndo = !!previous && !dirty && !readOnly;
  useCommandSection(sortable && !readOnly ? { title: '判讀順序', shortcuts: [{ keys: ['↑', '↓'], label: '把聚焦的模型往上或往下移' }] } : null, sectionLevel.page);
  return <div className="settings-workbench">
    <section className="settings-card" aria-label="判讀順序">
      <header className="settings-card-head"><div><h2>判讀順序</h2><p>每次先用第一個模型；判讀不成功才會依序嘗試備用模型。</p></div>
        {!readOnly && <ModelPicker models={models} order={draft} disabled={locked || !catalogReady} onAdd={id => edit(order => order.includes(id) ? order : [...order, id])} />}
      </header>
      <ol ref={list} className="settings-order" aria-label="主要與備援模型" data-pointer-zone>{draft.map((id, i) => {
        const m = modelMap.get(id), label = m?.label ?? id, rank = i === 0 ? '優先使用' : `備用 ${i}`;
        const source = dragFrom === i, destination = sortable && dragFrom !== -1 && !source;
        const modelName = <span className="settings-model-name">
          <span className="settings-model-title"><b>{label}</b>{m && <Price model={m} />}</span>{m && <small>{m.api}</small>}
          {i > 0 && m?.is_free === false && <small className="settings-billing">如果用到這個模型，供應商會計費</small>}
        </span>;
        return <li key={id} className="select-row" data-flip={id} data-pointer-source={sortable || undefined} data-row-selected={i === 0 || undefined}
          data-pointer-drop={destination ? id : undefined} data-dragging={source || undefined}
          tabIndex={sortable ? 0 : -1} aria-label={`${rank}：${label}`} aria-describedby={sortable ? help : undefined}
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
          {!readOnly && <div className="settings-row-actions">
            <Button className="quiet settings-row-action" disabled={!sortable || i === 0}
              title="往上移" aria-label={`向上移動 ${label}`} onClick={event => moveRow(event.currentTarget.closest('li'), id, i - 1)}>
              <ArrowUp size={16} aria-hidden="true" />
            </Button>
            <Button className="quiet settings-row-action" disabled={!sortable || i === draft.length - 1}
              title="往下移" aria-label={`向下移動 ${label}`} onClick={event => moveRow(event.currentTarget.closest('li'), id, i + 1)}>
              <ArrowDown size={16} aria-hidden="true" />
            </Button>
            <Button className="quiet settings-row-action" disabled={locked || draft.length === 1}
              aria-label={`移除 ${label}`} title={draft.length === 1 ? '需保留一個模型' : `移除 ${label}`}
              onClick={e => {
                const row = e.currentTarget.closest('li');
                const neighbor = row?.nextElementSibling ?? row?.previousElementSibling;
                if (neighbor instanceof HTMLElement) neighbor.focus({ preventScroll: true });
                edit(order => order.length > 1 ? order.filter(key => key !== id) : order);
              }}><X size={16} aria-hidden="true" /></Button>
          </div>}
          {destination && <span className="settings-drop-slot" data-side={dragFrom > i ? 'before' : 'after'} data-pointer-feedback aria-hidden="true">
            <span className="settings-drop-rank">{pointerDropLabel({ action: 'position', target: i + 1 })}</span>
          </span>}
        </li>;
      })}</ol>
      {!readOnly && <p className="settings-help" id={help}>可拖曳、點箭頭，或用 Tab 選到一列後按 ↑／↓。</p>}
      {catalogNote && <div className="settings-catalog-note" role="status"><span>{catalogNote}</span>
        {retryCatalog && <Button onClick={retryCatalog}>重讀模型清單</Button>}</div>}
      {!readOnly && <footer className="settings-save"><span role={notice?.tone === 'error' ? 'alert' : 'status'} className={notice?.tone === 'error' ? 'accent-ink' : 'muted'}>
        {notice?.tone === 'error' ? notice.message : dirty ? '尚未儲存 · 不影響現在的判讀' : '下次判讀會使用這份順序'}
      </span><div>{notice?.conflict ? <Button onClick={reload}>重新讀取順序</Button> :
        <Button className="quiet" aria-disabled={!canUndo || !!busy}
          onClick={() => void act('undo')} title={`復原上次儲存（${shortcutLabel('Z')}）`}><Undo2 size={16} aria-hidden="true" />復原</Button>}
        <Button className="primary settings-save-button" aria-disabled={locked || !dirty}
          onClick={() => void act('save')}>{busy === 'save' ? '正在儲存…' : '儲存順序'}</Button>
      </div></footer>}
    </section>
    <aside className="settings-guide">
      <section className="settings-connection" aria-label="測試模型連線">
        <header><span className="settings-connection-icon"><KeyRound size={20} aria-hidden="true" /></span><h2>模型連線</h2></header>
        <div className="settings-key"><b>目前使用：{primary?.label ?? '第一個模型'}</b>
          <Tag className={saved.key_status === 'configured' ? 'tag-good' : 'tag-warm'}>
            {saved.key_status === 'configured' ? '已設定連線金鑰' : '缺少連線金鑰'}</Tag>
        </div>
        <p>{saved.key_status === 'missing' ? '請先在電腦上的判讀工具設定連線金鑰。' : '金鑰留在這台電腦，不會顯示在這裡。'}</p>
        {canTest && <>
          <p className="settings-test-details">測試只會傳送一張內建測試圖，不會傳送專案素材。{primary?.is_free === false && '此模型的測試可能產生費用。'}</p>
          <Button disabled={!!busy || dirty} onClick={() => void act('test')}><PlugZap size={16} aria-hidden="true" />{busy === 'test' ? '正在測試…' : '測試目前模型'}</Button>
          <p role={connection?.error ? 'alert' : 'status'} className={`settings-test-message${connection?.error ? ' accent-ink' : connection ? ' settings-test-ok' : ''}`}>
            {connection && !connection.error && <Check size={16} aria-hidden="true" />}
            {dirty ? '先儲存新順序，才能測試變更後的模型。' : connection?.text}
          </p>
        </>}
      </section>
    </aside>
    <PointerDragOverlay drag={drag} ghost={ghost} />
    <UndoBar notice={notice?.tone === 'error' ? null : notice} canUndo={canUndo} canJudge={false} undoing={!!busy}
      onUndo={() => void act('undo')} onDismiss={() => setNotice(null)} />
  </div>;
}
