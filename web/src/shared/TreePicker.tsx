import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, KeyboardEvent } from 'react';
import { ChevronDown, ChevronRight, Plus, Search, X } from 'lucide-react';
import type { TaxNode } from '@contract';
import { number } from './format';
import { ALL_CATEGORIES, categoryPath, categoryRows, CREATE_CATEGORY, indexCategories, matchingText, pickerChange, pickerKey, pickerOptions, UNCATEGORIZED } from './taxonomy';
import type { CategoryRow } from './taxonomy';

const all: CategoryRow = { id: ALL_CATEGORIES, label: '所有類別', depth: 0, parent: null };
const NEW_CATEGORY = '@new';
interface Creating { parent: string | null; label: string }
interface Props {
  label: string;
  nodes: TaxNode[];
  maxLeaf: number | null;
  value: string | null;
  onChange: (value: string | null) => void;
  disabled?: boolean;
  clearable?: boolean;
  clearLabel?: string;
  filter?: { none: number };
  placeholder?: string;
  inlineSearch?: boolean;
  onCreate?: (label: string, parent: string | null) => void;
  createForDraft?: boolean;
  openSignal?: number;
  triggerClassName?: string;
  shortcut?: string;
  anchor?: HTMLElement;
  onDismiss?: () => void;
}

function Highlight({ text, needle }: { text: string; needle: string }) {
  const [before, match, after] = matchingText(text, needle);
  return <>{before}{match && <mark>{match}</mark>}{after}</>;
}

export function CategoryCounts({ node, count, maxLeaf, parenthesized }: {
  node?: TaxNode; count?: number; maxLeaf: number | null; parenthesized?: boolean;
}) {
  const total = node?.count ?? count;
  if (total === undefined) return null;
  return <span className="category-counts">
    <span className={node?.oversized ? 'category-overflow' : undefined}
      title={node?.oversized && maxLeaf !== null ? `這一類超過 ${number.format(maxLeaf)} 件，建議再細分` : undefined}>
      {parenthesized ? `（${number.format(total)}）` : number.format(total)}</span>
  </span>;
}

export function TreePicker({ label, nodes, maxLeaf, value, onChange, disabled, clearable = true, clearLabel, filter, placeholder = all.label, inlineSearch, onCreate, createForDraft, openSignal, triggerClassName, shortcut, anchor, onDismiss }: Props) {
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const popover = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(anchor !== undefined);
  const [term, setTerm] = useState('');
  const [active, setActive] = useState(ALL_CATEGORIES);
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const [creating, setCreating] = useState<Creating | null>(null);
  const index = useMemo(() => indexCategories(nodes), [nodes]);
  const trimmed = term.trim();
  const needle = trimmed.toLocaleLowerCase();
  const branch = creating ? [] : categoryRows(nodes, needle, expanded, collapsed);
  const shortcuts: CategoryRow[] = needle ? [] : [
    ...(filter ? [{ id: UNCATEGORIZED, label: '未分類', count: filter.none, depth: 0, parent: null }] : []),
    ...(onCreate ? [{ id: NEW_CATEGORY, label: '新增類別…', depth: 0, parent: null }] : []),
  ];
  const createRow: CategoryRow | null = onCreate && trimmed
    ? { id: CREATE_CATEGORY, label: `${creating?.parent ? `在「${creating.label}」下` : ''}${createForDraft ? '預定新增' : '建立'}「${trimmed}」${createForDraft ? '' : '並移入'}`, depth: 0, parent: null }
    : null;
  const createRows = createRow ? [createRow] : [];
  const { head, tail, rows } = creating ? { head: null, tail: createRows, rows: createRows }
    : pickerOptions(branch, needle, clearable ? (clearLabel ? { ...all, label: clearLabel } : all) : null, shortcuts, createRow);
  const firstMatch = needle ? branch.find(row => row.label.toLocaleLowerCase().includes(needle) || row.id.toLocaleLowerCase().includes(needle)) : null;
  const activeId = rows.some(row => row.id === active) ? active : firstMatch?.id ?? rows[0]?.id;
  const rowId = (row: string) => `${id}-${encodeURIComponent(row)}`;
  const selection = value ? categoryPath(index, value) : placeholder;

  function show(text = '') {
    if (disabled) return;
    setTerm(text);
    setCreating(null);
    setCollapsed(new Set());
    setActive(text ? '@search' : value ?? ALL_CATEGORIES);
    setExpanded(previous => new Set([...previous, ...(index.get(value ?? '') ?? []).slice(0, -1).map(crumb => crumb.id)]));
    setOpen(true);
  }
  function close(restoreFocus: boolean) {
    setOpen(false);
    if (restoreFocus) (anchor ?? (inlineSearch ? input : trigger).current)?.focus({ preventScroll: !!anchor });
    onDismiss?.();
  }
  function startCreate(parent: CategoryRow | null) {
    setCreating(parent ? { parent: parent.id, label: parent.label } : { parent: null, label: '' });
    setTerm('');
    setActive(CREATE_CATEGORY);
    input.current?.focus();
  }
  function leaveCreate() {
    setActive(creating?.parent ?? ALL_CATEGORIES);
    setCreating(null);
    setTerm('');
  }
  function select(row: string) {
    if (disabled) return;
    if (row === NEW_CATEGORY) { startCreate(null); return; }
    if (row === CREATE_CATEGORY) {
      const created = term.trim();
      if (!created || !onCreate) return;
      const parent = creating?.parent ?? null;
      close(true);
      onCreate(created, parent);
      return;
    }
    if (!clearable && row === ALL_CATEGORIES) return;
    close(true);
    onChange(pickerChange(row));
  }
  function expand(row: string, next: boolean) {
    const change = (previous: Set<string>, add: boolean) => {
      const result = new Set(previous);
      if (add) result.add(row); else result.delete(row);
      return result;
    };
    if (needle) setCollapsed(previous => change(previous, !next));
    else setExpanded(previous => change(previous, next));
  }
  const lastSignal = useRef(openSignal ?? 0);
  useEffect(() => {
    if (openSignal !== undefined && openSignal !== lastSignal.current) {
      lastSignal.current = openSignal;
      if (!disabled) show();
    }
  }, [openSignal, disabled]);

  useLayoutEffect(() => {
    if (!open || disabled) return;
    const popup = popover.current!;
    const marker = anchor ?? root.current!;
    const place = () => {
      const rect = marker.getBoundingClientRect();
      const margin = 10;
      const width = Math.min(Math.max(rect.width, 300), window.innerWidth - 2 * margin);
      const above = rect.top - margin, below = window.innerHeight - rect.bottom - margin;
      const flip = below < 260 && above > below;
      Object.assign(popup.style, { width: `${width}px`, left: `${Math.max(margin, Math.min(rect.left, window.innerWidth - width - margin))}px`,
        maxHeight: `${Math.max(88, flip ? above : below)}px`, top: flip ? 'auto' : `${rect.bottom + 5}px`,
        bottom: flip ? `${window.innerHeight - rect.top + 5}px` : 'auto' });
    };
    place();
    popup.showPopover();
    input.current?.focus();
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !root.current?.contains(event.target)) close(false);
    };
    document.addEventListener('pointerdown', outside, true);
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      if (popup.matches(':popover-open')) popup.hidePopover();
      document.removeEventListener('pointerdown', outside, true);
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [open, disabled, anchor, onDismiss]);
  useLayoutEffect(() => {
    if (!open || activeId === undefined) return;
    document.getElementById(`${id}-${encodeURIComponent(activeId)}`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [id, activeId, open]);

  function useKey(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing) return;
    if (!open) {
      if (['ArrowDown', 'ArrowUp', 'Enter'].includes(event.key)) { event.preventDefault(); show(); }
      return;
    }
    if (creating) {
      if (event.key === 'Escape' || (event.key === 'Backspace' && !term)) {
        event.preventDefault(); event.stopPropagation(); leaveCreate();
      } else if (event.key === 'Enter') {
        event.preventDefault(); event.stopPropagation(); if (trimmed) select(CREATE_CATEGORY);
      }
      return;
    }
    if (createForDraft && onCreate && event.altKey && event.key === 'Enter') {
      const parent = branch.find(row => row.id === activeId);
      if (parent) {
        event.preventDefault();
        event.stopPropagation();
        startCreate(parent);
        return;
      }
    }
    const action = activeId === undefined ? event.key === 'Escape' ? { kind: 'close' as const } : null : pickerKey(event.key, rows, activeId);
    if (!action && !['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
    event.preventDefault();
    event.stopPropagation();
    if (!action) return;
    switch (action.kind) {
      case 'close': close(true); break;
      case 'select': select(action.id); break;
      case 'move': setActive(action.id); break;
      case 'expand': case 'collapse': expand(action.id, action.kind === 'expand'); break;
    }
  }

  const renderRow = (row: CategoryRow) => {
    if (row.id === CREATE_CATEGORY || row.id === NEW_CATEGORY) {
      return <div role="treeitem" className="taxonomy-picker-row taxonomy-picker-create select-row" key={row.id} id={rowId(row.id)}
        aria-level={1} aria-selected={false} data-row-focus={activeId === row.id || undefined} data-create="true"
        onPointerDown={event => event.preventDefault()} onClick={() => select(row.id)}>
        <Plus size={14} aria-hidden="true" />
        <span className="taxonomy-picker-label">{row.label}</span>
      </div>;
    }
    const rowLabel = inlineSearch && needle && row.node ? categoryPath(index, row.id) : row.label;
    return <div role="treeitem" className="taxonomy-picker-row select-row" key={row.id} id={rowId(row.id)}
      aria-level={row.depth + 1} aria-selected={(value ?? ALL_CATEGORIES) === row.id}
      aria-expanded={row.expandable ? row.expanded : undefined} data-row-focus={activeId === row.id || undefined} data-node={!!row.node}
      title={row.node?.note || undefined} style={{ '--category-depth': row.depth } as CSSProperties}
      onPointerDown={event => event.preventDefault()} onClick={() => select(row.id)}>
      {row.node && (row.expandable ? <span className="taxonomy-picker-chevron" aria-hidden="true" onClick={event => {
        event.stopPropagation(); setActive(row.id); expand(row.id, !row.expanded);
      }}>{row.expanded ? <ChevronDown size={15} /> : <ChevronRight size={15} />}</span> : <span className="taxonomy-picker-chevron" />)}
      <span className="taxonomy-picker-label"><Highlight text={rowLabel} needle={needle} />
        {row.node && needle && !rowLabel.toLocaleLowerCase().includes(needle) && row.id.includes(needle) && <small><Highlight text={row.id} needle={needle} /></small>}</span>
      <CategoryCounts node={row.node} count={row.count} maxLeaf={maxLeaf} parenthesized={!row.node} />
      {onCreate && row.node && <button type="button" tabIndex={-1} className="taxonomy-picker-add" aria-label={`在「${row.label}」下新增子類別`}
        title={`在「${row.label}」下新增子類別`} onPointerDown={event => event.preventDefault()}
        onClick={event => { event.stopPropagation(); startCreate(row); }}><Plus size={14} aria-hidden="true" /></button>}
    </div>;
  };
  const search = <input ref={input} role="combobox" aria-label={creating ? '新類別名稱' : `搜尋${label}`} aria-expanded={open && !disabled} aria-controls={open ? `${id}-tree` : undefined}
    aria-haspopup="tree" disabled={disabled} aria-activedescendant={open && activeId !== undefined ? rowId(activeId) : undefined}
    placeholder={creating ? '輸入新類別名稱' : inlineSearch ? '搜尋類別…' : onCreate ? '搜尋類別，或輸入新名稱建立…' : '搜尋名稱或類別 ID'} value={open ? term : ''} onKeyDown={useKey}
    onClick={inlineSearch && !open ? () => show() : undefined} onChange={event => {
      if (!open) { show(event.target.value); return; }
      setTerm(event.target.value); setCollapsed(new Set()); setActive('@search');
    }} />;
  return <div className="taxonomy-picker" ref={root} onBlur={event => {
    if (event.relatedTarget instanceof Node && !root.current?.contains(event.relatedTarget)) close(false);
  }}>
    {!anchor && <div className={`taxonomy-picker-controls${triggerClassName ? ' taxonomy-picker-styled' : ''}`}>
      {inlineSearch ? <label className="taxonomy-picker-inline"><Search size={16} aria-hidden="true" />{search}</label>
        : <button type="button" ref={trigger} aria-disabled={disabled || undefined} disabled={disabled}
          className={triggerClassName ? `taxonomy-picker-trigger ${triggerClassName}` : 'taxonomy-picker-trigger'}
          aria-label={`${label}：${selection}`} title={shortcut ? `${selection}（快捷鍵 ${shortcut}）` : selection}
          aria-haspopup="tree" aria-expanded={open && !disabled} aria-controls={`${id}-tree`} aria-keyshortcuts={shortcut}
          onClick={() => { if (!disabled) open ? close(true) : show(); }}
          onKeyDown={event => {
            if (disabled || event.nativeEvent.isComposing) return;
            if (clearable && value !== null && ['Backspace', 'Delete'].includes(event.key)) { event.preventDefault(); select(ALL_CATEGORIES); }
            else if (['ArrowDown', 'ArrowUp'].includes(event.key)) { event.preventDefault(); show(); }
          }}><span>{selection}</span>{shortcut && <kbd className="taxonomy-picker-kbd">{shortcut}</kbd>}<ChevronDown size={14} aria-hidden="true" /></button>}
      {clearable && value !== null && <button type="button" disabled={disabled} className="taxonomy-picker-clear" aria-label={`清除${label}`} title={`清除${label}`}
        onClick={() => select(ALL_CATEGORIES)}><X size={15} aria-hidden="true" /></button>}
    </div>}
    {open && !disabled && <div className="taxonomy-picker-popup" ref={popover} popover="manual">
      {!inlineSearch && <label className="taxonomy-picker-search">{creating ? <Plus size={16} aria-hidden="true" /> : <Search size={16} aria-hidden="true" />}
        {creating && <span className="taxonomy-picker-scope">{creating.parent ? `新增到「${creating.label}」` : '新增類別'}</span>}{search}</label>}
      <div role="tree" id={`${id}-tree`} aria-label={label} className="taxonomy-picker-tree">
        {head && <div className="taxonomy-picker-fixed">{renderRow(head)}</div>}
        <div className="taxonomy-picker-branch">{branch.length ? branch.map(renderRow)
          : creating ? <p role="status">{createForDraft ? '按 Enter 選定名稱，送出表單時才會建立。' : creating.parent ? `輸入名稱後按 Enter，建立在「${creating.label}」底下。` : '輸入名稱後按 Enter 建立。'}</p>
          : createRow ? <p role="status">{createForDraft ? '沒有相符類別，按 Enter 選定要新增的名稱。' : '沒有相符類別，按 Enter 建立並移入。'}</p>
            : <p role="status">{needle ? '沒有符合搜尋的類別。' : '此專案尚未設定類別。'}</p>}</div>
        {!!tail.length && <div className="taxonomy-picker-fixed taxonomy-picker-bottom">{tail.map(renderRow)}</div>}
        {createForDraft && onCreate && !creating && !needle && <p className="taxonomy-picker-draft-hint">Alt + Enter：在目前類別下新增</p>}
      </div>
    </div>}
  </div>;
}
