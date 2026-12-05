import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { PointerEvent } from 'react';
import { Check, GripVertical, KeyRound, PlugZap, Undo2, X } from 'lucide-react';
import type { JudgeModel, JudgeToolConfig } from '@contract';
import { judgeTools, RequestError } from '../../api';
import { errorMessage } from '../../api/hooks';
import { Button, Tag } from '../../design/ui';
import { isUndoShortcut, shortcutLabel } from '../../shared/shortcuts';
import { ModelPicker, Price } from './ModelPicker';
import { changeOrder, moveModel, readUndo, rememberUndo, sameOrder } from './order';

type Action = 'save' | 'undo' | 'test';
type Notice = { text: string; error?: boolean; conflict?: boolean };
export function ModelEditor({ tool, models, initial, readOnly, canTest, catalogReady, catalogNote, reload }: {
  tool: string; models: JudgeModel[]; initial: JudgeToolConfig; readOnly: boolean; canTest: boolean;
  catalogReady: boolean; catalogNote: string; reload: () => void;
}) {
  const [saved, setSaved] = useState(initial), [draft, setDraft] = useState(initial.model_order);
  const [previous, setPrevious] = useState(() => readUndo(tool, initial.model_order)), [busy, setBusy] = useState<Action | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null), [connection, setConnection] = useState<Notice | null>(null);
  const [over, setOver] = useState(''), working = useRef(false);
  const drag = useRef<{ id: string; pointer: number; x: number; y: number } | null>(null);
  const refocus = useRef<HTMLLIElement | null>(null);
  const help = useId(), modelMap = useMemo(() => new Map(models.map(m => [m.id, m])), [models]);
  const dirty = !sameOrder(saved.model_order, draft), locked = readOnly || !!busy;
  const primary = modelMap.get(saved.model_order[0]);
  function edit(fn: (order: string[]) => string[]) {
    if (locked) return;
    setDraft(fn); setNotice(null);
  }
  async function act(action: Action) {
    if (working.current || (action !== 'test' && readOnly) || (action === 'test' && (dirty || !canTest))) return;
    if (action === 'undo' && (!previous || dirty) || action === 'save' && !dirty) return;
    working.current = true; setBusy(action);
    const report = action === 'test' ? setConnection : setNotice;
    report(null);
    try {
      if (action === 'test') {
        await judgeTools.test(tool); report({ text: '連線成功，主要模型已完成測試圖判讀。' });
      } else {
        const result = await judgeTools.save(tool, changeOrder(saved, action === 'undo' ? previous! : draft));
        const undo = action === 'save' ? saved.model_order : null;
        rememberUndo(tool, undo, result.model_order); setPrevious(undo); setSaved(result); setDraft(result.model_order); setConnection(null);
        report({ text: action === 'save' ? '已儲存，下次判讀會使用新順序。' : '已復原上次儲存。' });
      }
    } catch (e) {
      report({ text: e instanceof RequestError ? e.message : errorMessage(e), error: true, conflict: e instanceof RequestError && e.code === 'conflict' });
    } finally { working.current = false; setBusy(null); }
  }
  useEffect(() => {
    if (!previous || dirty || locked) return;
    const key = (e: KeyboardEvent) => { if (isUndoShortcut(e)) { e.preventDefault(); void act('undo'); } };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [previous, dirty, locked, saved]);
  useLayoutEffect(() => { refocus.current?.focus({ preventScroll: true }); refocus.current = null; }, [draft]);
  // This is an in-list reorder, not an OS data transfer. Pointer capture also handles a quick press/move/release in one frame.
  function targetRow(e: PointerEvent<HTMLLIElement>) {
    const from = drag.current;
    if (!from || from.pointer !== e.pointerId || Math.hypot(e.clientX - from.x, e.clientY - from.y) < 4) return '';
    const row = document.elementFromPoint(e.clientX, e.clientY)?.closest('li');
    return row?.parentElement === e.currentTarget.parentElement ? row?.dataset.modelId ?? '' : '';
  }
  function endDrag() { drag.current = null; setOver(''); }
  return <>
    <section className="settings-card" aria-label="模型順序">
      <header className="settings-card-head"><div><h2>模型順序</h2><p>先用主要模型，無法完成判讀時再依序使用備援。</p></div>
        {!readOnly && <ModelPicker models={models} order={draft} disabled={locked || !catalogReady} onAdd={id => edit(order => order.includes(id) ? order : [...order, id])} />}
      </header>
      <ol className="settings-order" aria-label="主要與備援模型">{draft.map((id, i) => {
        const m = modelMap.get(id), label = m?.label ?? id, rank = i === 0 ? '主要' : `備援 ${i}`;
        const sortable = !locked && draft.length > 1;
        return <li key={id} data-model-id={id} data-sortable={sortable || undefined} data-primary={i === 0 || undefined}
          data-drop={over === id && drag.current && drag.current.id !== id ? (draft.indexOf(drag.current.id) > i ? 'before' : 'after') : undefined}
          tabIndex={sortable ? 0 : -1} aria-label={`${rank}：${label}`} aria-describedby={sortable ? help : undefined}
          onKeyDown={e => {
            if (!sortable || e.target !== e.currentTarget || e.altKey || e.ctrlKey || e.metaKey || !['ArrowUp', 'ArrowDown'].includes(e.key)) return;
            e.preventDefault();
            const to = i + (e.key === 'ArrowUp' ? -1 : 1);
            if (to >= 0 && to < draft.length) { refocus.current = e.currentTarget; edit(order => moveModel(order, id, to)); }
          }} onPointerDown={e => {
            if (!sortable || !e.isPrimary || e.button !== 0 || (e.target instanceof Element && e.target.closest('button'))) return;
            e.currentTarget.setPointerCapture(e.pointerId); e.currentTarget.focus({ preventScroll: true });
            drag.current = { id, pointer: e.pointerId, x: e.clientX, y: e.clientY };
          }} onPointerMove={e => { if (drag.current) setOver(targetRow(e)); }}
          onPointerUp={e => {
            const to = targetRow(e);
            if (to && drag.current?.id === id) edit(order => moveModel(order, id, order.indexOf(to)));
            endDrag();
          }} onLostPointerCapture={endDrag}>
          {!readOnly && <GripVertical aria-hidden="true" size={16} className="settings-grip" />}
          <span className="settings-position">{rank}</span><span className="settings-model-name" title={id}>
            <span className="settings-model-title"><b>{label}</b>{m && <Price model={m} />}</span>{m && <small>{m.api}</small>}
            {i > 0 && m?.is_free === false && <small className="settings-billing">輪到此模型時依供應商計費</small>}</span>
          {!readOnly && <Button className="quiet settings-remove" disabled={locked || draft.length === 1}
            aria-label={`移除 ${label}`} title={draft.length === 1 ? '需保留一個主要模型' : `移除 ${label}`}
            onClick={e => {
              const row = e.currentTarget.closest('li');
              const neighbor = row?.nextElementSibling ?? row?.previousElementSibling;
              if (neighbor instanceof HTMLElement) neighbor.focus({ preventScroll: true });
              edit(order => order.length > 1 ? order.filter(key => key !== id) : order);
            }}><X size={16} aria-hidden="true" /></Button>}
        </li>;
      })}</ol>
      {!readOnly && <p className="settings-help" id={help}>拖曳模型列即可排序，也可以用 Tab 選取一列，按 ↑ 或 ↓ 移動。</p>}
      {catalogNote && <p className="settings-help" role="status">{catalogNote}</p>}
      {!readOnly && <footer className="settings-save"><span role={notice?.error ? 'alert' : 'status'} className={notice?.error ? 'accent-ink' : 'muted'}>
        {notice?.text ?? (dirty ? '有尚未儲存的變更' : '已儲存的順序')}
      </span><div>{notice?.conflict && <Button onClick={reload}>重新讀取</Button>}
        {previous && !dirty && <Button className="quiet" disabled={locked} onClick={() => void act('undo')} title={`復原上次儲存（${shortcutLabel('Z')}）`}><Undo2 size={15} />復原</Button>}
        <Button className="primary" disabled={locked || !dirty} onClick={() => void act('save')}>{busy === 'save' ? '儲存中…' : '儲存順序'}</Button>
      </div></footer>}
    </section>
    <section className="settings-connection" aria-label="工具連線"><div className="settings-connection-icon"><KeyRound size={21} aria-hidden="true" /></div>
      <div className="settings-connection-body"><div className="settings-key"><h2>主要模型金鑰</h2><Tag className={saved.key_status === 'configured' ? 'tag-good' : 'tag-warm'}>{saved.key_status === 'configured' ? '已設定' : '未設定'}</Tag></div>
        <p>{saved.key_status === 'missing' ? '請先在工具的本機金鑰檔或環境變數設定金鑰。' : '金鑰由工具在本機讀取，不會顯示在這裡。'}</p>
        {canTest && <p>{dirty ? '請先儲存順序，再測試主要模型。' : `只送內建測試圖，不會傳送專案素材。${primary && !primary.is_free ? '測試此模型可能產生費用。' : ''}`}</p>}
        {connection && <p role={connection.error ? 'alert' : 'status'} className={connection.error ? 'accent-ink' : 'settings-test-ok'}>{!connection.error && <Check size={15} />}{connection.text}</p>}
      </div>{canTest && <Button disabled={!!busy || dirty} onClick={() => void act('test')}><PlugZap size={15} />{busy === 'test' ? '測試中…' : '測試連線'}</Button>}
    </section>
  </>;
}
