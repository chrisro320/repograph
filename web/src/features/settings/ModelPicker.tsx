import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Plus, Search } from 'lucide-react';
import type { JudgeModel } from '@contract';
import { Button, Tag } from '../../design/ui';
import { SlidingSelection } from '../../shared/SlidingSelection';
import { availableModels } from './order';

export function Price({ model }: { model: JudgeModel }) {
  return <Tag className={model.note === '查不到價格' ? '' : model.is_free ? 'tag-good' : 'tag-warm'}>{model.note === '查不到價格' ? '價格未知' : model.is_free ? '免費' : '付費'}</Tag>;
}
export function ModelPicker({ models, order, disabled, onAdd }: {
  models: JudgeModel[]; order: string[]; disabled: boolean; onAdd: (id: string) => void;
}) {
  const id = useId();
  const root = useRef<HTMLDivElement>(null), trigger = useRef<HTMLButtonElement>(null), input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null), menu = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false), [term, setTerm] = useState(''), [index, setIndex] = useState(0);
  const [placement, setPlacement] = useState({ left: 0, top: 0, width: 384 });
  const options = useMemo(() => availableModels(models, order, term).sort((a, b) => a.api.localeCompare(b.api) || a.label.localeCompare(b.label)), [models, order, term]);
  const active = Math.min(index, options.length - 1);
  const close = (restore: boolean) => { setOpen(false); if (restore) trigger.current?.focus({ preventScroll: true }); };
  function add(model: JudgeModel) { close(true); onAdd(model.id); }
  useEffect(() => {
    if (!open) return;
    input.current?.focus({ preventScroll: true });
    const outside = (e: PointerEvent) => { if (e.target instanceof Node && !root.current?.contains(e.target) && !menu.current?.contains(e.target)) close(false); };
    const scroll = (event: Event) => { if (!(event.target instanceof Node) || !menu.current?.contains(event.target)) close(false); };
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('scroll', scroll, true);
    window.addEventListener('resize', scroll);
    return () => { document.removeEventListener('pointerdown', outside, true); document.removeEventListener('scroll', scroll, true); window.removeEventListener('resize', scroll); };
  }, [open]);
  useEffect(() => {
    const box = list.current;
    const row = box?.querySelectorAll<HTMLElement>('[role=\"option\"]')[active];
    if (!open || !box || !(row instanceof HTMLElement)) return;
    const rowBox = row.getBoundingClientRect(), boxRect = box.getBoundingClientRect();
    if (rowBox.top < boxRect.top) box.scrollTop -= boxRect.top - rowBox.top;
    else if (rowBox.bottom > boxRect.bottom) box.scrollTop += rowBox.bottom - boxRect.bottom;
  }, [open, active, id]);
  return <div className="settings-picker" ref={root} onBlur={e => {
    if (e.relatedTarget instanceof Node && !root.current?.contains(e.relatedTarget) && !menu.current?.contains(e.relatedTarget)) close(false);
  }}>
    <Button disabled={disabled} aria-expanded={open} aria-haspopup="listbox" aria-controls={open ? id : undefined}
      onClick={e => {
        trigger.current = e.currentTarget;
        const rect = e.currentTarget.getBoundingClientRect(), width = Math.min(384, window.innerWidth - 32);
        const top = window.innerHeight - rect.bottom < 320 && rect.top > 320 ? rect.top - 320 : Math.min(rect.bottom + 4, window.innerHeight - 120);
        setPlacement({ left: Math.max(16, Math.min(rect.right - width, window.innerWidth - width - 16)), top, width });
        setTerm(''); setIndex(0); setOpen(!open);
      }}><Plus size={16} aria-hidden="true" />新增模型</Button>
    {open && !disabled && createPortal(<div ref={menu} className="settings-menu" style={{ left: placement.left, top: placement.top, width: placement.width }}>
      <label className="settings-search"><Search size={16} aria-hidden="true" /><input ref={input} type="search" role="combobox" autoComplete="off"
        aria-label="搜尋可新增的模型" aria-expanded="true" aria-controls={id} aria-activedescendant={active >= 0 ? `${id}-${active}` : undefined}
        placeholder="模型名稱、供應商或免費" value={term} onChange={e => { setTerm(e.target.value); setIndex(0); }}
        onKeyDown={e => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(true); }
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); setIndex(Math.max(0, Math.min(options.length - 1, active + (e.key === 'ArrowDown' ? 1 : -1)))); }
          if (e.key === 'Enter' && options[active]) { e.preventDefault(); add(options[active]); }
        }} /></label>
      <SlidingSelection ref={list} role="listbox" id={id} aria-label="可新增的模型" className="settings-options" options=".select-row">
        {[...new Set(options.map(model => model.api))].map(source => <div key={source} role="group" aria-label={source}>
          <div className="settings-option-group">{source}</div>{options.filter(model => model.api === source).map(m => {
            const i = options.indexOf(m);
            return <div className="select-row" key={m.id} id={`${id}-${i}`} role="option" aria-selected={i === active}
              onPointerDown={e => e.preventDefault()} onClick={() => add(m)}>
              <span className="settings-model-name"><span className="settings-model-title"><b>{m.label}</b><Price model={m} /></span><small>{m.api}</small></span>
            </div>;
          })}
        </div>)}
      </SlidingSelection>{!options.length && <p className="settings-no-options" role="status">{term.trim() ? '沒有符合搜尋的模型。' : '清單裡的模型都已加入。'}</p>}
    </div>, document.body)}
  </div>;
}
