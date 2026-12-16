import { t } from '../i18n';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, KeyboardEvent } from 'react';
import { ChevronDown, ChevronRight, Plus, Search, X } from 'lucide-react';
import type { TaxNode } from '@contract';
import { errorMessage } from '../api/hooks';
import { useBlankCommit } from './blankCommit';
import { number } from './format';
import { ALL_CATEGORIES, categoryPath, categoryRows, CREATE_CATEGORY, indexCategories, matchingText, pickerChange, pickerKey, pickerOptions, UNCATEGORIZED } from './taxonomy';
import type { CategoryRow, PickerAction } from './taxonomy';
import { SlidingSelection } from './SlidingSelection';
import { sectionLevel, useCommandSection } from './commandRegistry';
import { usePresenceMotion } from '../design/motion';
import { CategoryPreviewPopover, useCategoryPreview } from './CategoryPreviewPopover';
import { findCategoryNode, taxonomyHasVisuals } from './categoryPreview';
import type { GroupPreviewEntry } from './categoryPreview';

const all: CategoryRow = { id: ALL_CATEGORIES, label: t.shared.treePicker.allCategories, depth: 0, parent: null };
const NEW_CATEGORY = '@new';
interface Creating { parent: string | null; label: string; name: string }
const filterLevel = t.shared.treePicker.allInCategory;
const destinationLevel = t.shared.treePicker.placeAtLevel;
interface Props {
  label: string;
  nodes: TaxNode[];
  maxLeaf: number | null;
  value: string | null;
  onChange: (value: string | null) => void;
  disabled?: boolean;
  clearable?: boolean;
  clearLabel?: string;
  filter?: { none?: number };
  placeholder?: string;
  inlineSearch?: boolean;
  onCreate?: (label: string, parent: string | null) => Promise<string>;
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
      title={node?.oversized && maxLeaf !== null ? t.shared.treePicker.oversizedCategory(maxLeaf) : undefined}>
      {parenthesized ? t.shared.treePicker.parenthesizedNumber(total) : number.format(total)}</span>
  </span>;
}

export function TreePicker({ label, nodes, maxLeaf, value, onChange, disabled, clearable = true, clearLabel, filter, placeholder = all.label, inlineSearch, onCreate, openSignal, triggerClassName, shortcut, anchor, onDismiss }: Props) {
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const popover = useRef<HTMLDivElement>(null);
  const popoverExit = usePresenceMotion(popover);
  const input = useRef<HTMLInputElement>(null);
  const branchRef = useRef<HTMLDivElement>(null);
  const session = useRef(0);
  const [open, setOpen] = useState(anchor !== undefined);
  const [term, setTerm] = useState('');
  const [active, setActive] = useState(ALL_CATEGORIES);
  const [focusInTree, setFocusInTree] = useState(false);
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [searchExpansion, setSearchExpansion] = useState<Map<string, boolean>>(() => new Map());
  const [creating, setCreating] = useState<Creating | null>(null);
  const [saving, setSaving] = useState(false);
  const [reveal, setReveal] = useState<string | null>(null);
  const [highlight, setHighlight] = useState<string | null>(null);
  const [error, setError] = useState('');
  const index = useMemo(() => indexCategories(nodes), [nodes]);
  const visuals = useMemo(() => taxonomyHasVisuals(nodes), [nodes]);
  const preview = useCategoryPreview(!open || !visuals || !!creating || saving || !!reveal);
  const trimmed = term.trim();
  const needle = trimmed.toLocaleLowerCase();
  const branch = open ? categoryRows(nodes, needle, expanded, searchExpansion, filter ? filterLevel : destinationLevel) : [];
  const shortcuts: CategoryRow[] = [
    ...(filter?.none !== undefined ? [{ id: UNCATEGORIZED, label: t.shared.general.uncategorized, count: filter.none, depth: 0, parent: null }] : []),
    ...(onCreate ? [{ id: NEW_CATEGORY, label: t.shared.treePicker.newCategoryEllipsis, depth: 0, parent: null }] : []),
  ];
  const name = creating ? creating.name.trim() : trimmed;
  const createRow: CategoryRow | null = onCreate && (creating || trimmed)
    ? { id: CREATE_CATEGORY, label: creating?.parent
      ? name ? t.shared.treePicker.newChildNamed(creating.label, name) : t.shared.treePicker.newChild(creating.label)
      : name ? t.shared.treePicker.newNamedCategory(name) : t.shared.treePicker.newCategory, depth: 0, parent: null }
    : null;
  const { head, tail, rows } = pickerOptions(branch, needle, clearable ? (clearLabel ? { ...all, label: clearLabel } : all) : null,
    creating && createRow ? [...shortcuts.filter(row => row.id !== NEW_CATEGORY), createRow] : shortcuts, createRow);
  const firstMatch = needle ? branch.find(row => row.node && (row.label.toLocaleLowerCase().includes(needle) || row.id.toLocaleLowerCase().includes(needle))) : null;
  const activeId = rows.find(row => row.id === active)?.id
    ?? (focusInTree && active.includes('/') ? branch.find(row => row.id === active.slice(0, active.lastIndexOf('/')))?.id : undefined)
    ?? firstMatch?.id ?? rows[0]?.id;
  const rowId = (row: string) => `${id}-${encodeURIComponent(row)}`;
  const selection = value ? categoryPath(index, value) : placeholder;

  function show(text = '') {
    if (disabled) return;
    session.current++;
    setTerm(text);
    setCreating(null);
    setSaving(false);
    setReveal(null);
    setHighlight(null);
    setError('');
    setFocusInTree(false);
    setSearchExpansion(new Map());
    setActive(text ? '@search' : value ?? ALL_CATEGORIES);
    setExpanded(previous => new Set([...previous, ...(index.get(value ?? '') ?? []).slice(0, -1).map(crumb => crumb.id)]));
    setOpen(true);
  }
  function close(restoreFocus: boolean) {
    session.current++;
    setOpen(false);
    if (restoreFocus) (anchor ?? (inlineSearch ? input : trigger).current)?.focus({ preventScroll: true });
    onDismiss?.();
  }
  function focusRow(row: string) {
    setActive(row);
    setFocusInTree(true);
    document.getElementById(rowId(row))?.focus({ preventScroll: true });
  }
  function startCreate(parent: CategoryRow | null) {
    if (saving || reveal) return;
    setCreating({ parent: parent?.id ?? null, label: parent?.label ?? '', name: '' });
    setFocusInTree(false);
    setError('');
    input.current?.focus({ preventScroll: true });
  }
  function leaveCreate() {
    if (creating?.parent) focusRow(creating.parent);
    else focusRow(NEW_CATEGORY);
    setCreating(null);
    setError('');
  }
  useBlankCommit(root, open && !!creating && !!name, () => { void create(true); });
  async function create(dismiss = false) {
    if (!name || !onCreate || saving || reveal) return;
    const current = session.current;
    setSaving(true);
    setError('');
    try {
      const created = await onCreate(name, creating?.parent ?? null);
      if (current === session.current) {
        if (dismiss) close(false);
        else setReveal(created);
      }
    } catch (reason) {
      if (current === session.current) setError(errorMessage(reason));
    } finally {
      if (current === session.current) setSaving(false);
    }
  }
  function select(row: CategoryRow) {
    if (disabled || saving || reveal) return;
    if (row.id === CREATE_CATEGORY) { void create(); return; }
    if (creating) return;
    if (row.id === NEW_CATEGORY) { startCreate(null); return; }
    close(true);
    onChange(pickerChange(row));
  }
  function expand(row: string, next: boolean) {
    if (needle) setSearchExpansion(previous => new Map(previous).set(row, next));
    else setExpanded(previous => {
      const result = new Set(previous);
      if (next) result.add(row); else result.delete(row);
      return result;
    });
  }
  function handleAction(action: PickerAction) {
    if (action.kind === 'close') { close(true); return; }
    if (action.kind === 'move') { focusRow(action.id); return; }
    if (action.kind === 'expand' || action.kind === 'collapse') {
      expand(action.id, action.kind === 'expand');
      focusRow(action.id);
    } else {
      const row = rows.find(row => row.id === action.id);
      if (row) select(row);
    }
  }
  function selectPreviewEntry(entry: GroupPreviewEntry) {
    if (disabled || saving || reveal || creating) return;
    if (!entry.direct && entry.hasChildren) {
      const ancestors = index.get(entry.id)?.slice(0, -1).map(crumb => crumb.id) ?? [];
      for (const ancestor of ancestors) expand(ancestor, true);
      expand(entry.id, true);
      focusRow(entry.id);
      return;
    }
    close(true);
    onChange(entry.id);
  }
  function activate(row: CategoryRow) {
    if (disabled || saving || reveal || (creating && row.id !== CREATE_CATEGORY)) return;
    const action = pickerKey('Enter', rows, row.id);
    if (action) handleAction(action);
  }
  const lastSignal = useRef(openSignal ?? 0);
  useEffect(() => {
    if (openSignal !== undefined && openSignal !== lastSignal.current) {
      lastSignal.current = openSignal;
      if (!disabled) show();
    }
  }, [openSignal, disabled]);

  useLayoutEffect(() => {
    if (!open) return;
    const popup = popover.current!;
    const marker = anchor ?? root.current!;
    const place = () => {
      const rect = marker.getBoundingClientRect();
      const margin = 10;
      const width = Math.min(Math.max(rect.width, 300), window.innerWidth - 2 * margin);
      const above = rect.top - margin, below = window.innerHeight - rect.bottom - margin;
      const gap = inlineSearch ? 0 : 5;
      const flip = below < (inlineSearch ? 88 : 360) && above > below;
      Object.assign(popup.style, { width: `${width}px`, left: `${Math.max(margin, Math.min(rect.left, window.innerWidth - width - margin))}px`,
        height: `${Math.min(360, Math.max(88, (flip ? above : below) - gap))}px`, top: flip ? 'auto' : `${rect.bottom + gap}px`,
        bottom: flip ? `${window.innerHeight - rect.top + gap}px` : 'auto' });
    };
    place();
    popup.showPopover();
    input.current?.focus({ preventScroll: true });
    const outside = (event: PointerEvent) => {
      if (!event.defaultPrevented && event.target instanceof Node && !root.current?.contains(event.target)) close(false);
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
  }, [open, anchor, inlineSearch, onDismiss]);
  useLayoutEffect(() => {
    if (!open || !reveal) return;
    const path = index.get(reveal);
    if (!path) return;
    setExpanded(previous => new Set([...previous, ...path.slice(0, -1).map(crumb => crumb.id)]));
    setTerm('');
    setCreating(null);
    setReveal(null);
    setHighlight(reveal);
    setActive(reveal);
    setFocusInTree(true);
  }, [open, reveal, index]);
  useLayoutEffect(() => {
    if (!open || !focusInTree || activeId === undefined) return;
    const row = document.getElementById(`${id}-${encodeURIComponent(activeId)}`);
    if (!row) return;
    row.focus({ preventScroll: true });
    const branch = branchRef.current;
    if (!branch?.contains(row)) return;
    const visible = branch.getBoundingClientRect();
    const rect = row.getBoundingClientRect();
    if (rect.top < visible.top) branch.scrollTop += rect.top - visible.top;
    else if (rect.bottom > visible.bottom) branch.scrollTop += rect.bottom - visible.bottom;
  }, [id, activeId, open, focusInTree]);
  useEffect(() => {
    if (!highlight) return;
    const timer = window.setTimeout(() => setHighlight(null), 1400);
    return () => window.clearTimeout(timer);
  }, [highlight]);

  function useKey(event: KeyboardEvent<HTMLElement>) {
    if (disabled || event.nativeEvent.isComposing || event.ctrlKey || event.metaKey) return;
    if (!open) {
      if (['ArrowDown', 'ArrowUp', 'Enter'].includes(event.key)) { event.preventDefault(); show(); }
      return;
    }
    const typing = event.target === input.current;
    if (saving || reveal) {
      if (event.key === 'Enter' || event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); }
      return;
    }
    if (creating) {
      if (event.key === 'Escape' || event.key === 'Enter' || (event.key === 'Backspace' && !creating.name)) {
        event.preventDefault(); event.stopPropagation();
        if (event.key === 'Enter') void create();
        else leaveCreate();
      }
      return;
    }
    if (onCreate && event.altKey && event.key === 'Enter') {
      const parent = branch.find(row => row.id === activeId && row.node);
      if (parent) {
        event.preventDefault(); event.stopPropagation(); startCreate(parent);
      }
      return;
    }
    if (event.altKey || (typing && [' ', 'ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key))) return;
    const action = event.key === 'Escape' ? { kind: 'close' as const }
      : activeId === undefined ? null
      : typing && active === '@search' && ['ArrowDown', 'ArrowUp'].includes(event.key) ? { kind: 'move' as const, id: activeId }
      : pickerKey(event.key, rows, activeId);
    if (!action) return;
    event.preventDefault();
    event.stopPropagation();
    handleAction(action);
  }

  useCommandSection(open ? {
    title: label,
    shortcuts: [
      { keys: ['↑', '↓'], label: t.shared.treePicker.previousNextCategory },
      { keys: ['←', '→'], label: t.shared.treePicker.collapseExpand },
      { keys: ['Enter'], label: t.shared.treePicker.chooseThisCategory },
      ...onCreate ? [{ keys: ['Alt+Enter'], label: t.shared.treePicker.addChildToCurrent }] : [],
      { keys: ['Esc'], label: t.common.close },
    ],
  } : null, sectionLevel.overlay, root);
  const renderRow = (row: CategoryRow) => {
    const addRow = row.id === CREATE_CATEGORY || row.id === NEW_CATEGORY;
    const rowLabel = inlineSearch && needle && row.node ? categoryPath(index, row.id) : row.label;
    const showAdd = onCreate && row.node;
    const previewNode = row.node ?? (row.target ? findCategoryNode(nodes, row.target) : null);
    const previewMode = row.target && !filter ? 'direct' as const : 'auto' as const;
    const canPreview = visuals && !!previewNode;
    return <div role="treeitem" tabIndex={-1} className={`taxonomy-picker-row select-row${addRow ? ' taxonomy-picker-create' : row.target ? ' taxonomy-picker-level' : ''}`}
      key={row.id} id={rowId(row.id)} aria-level={row.depth + 1} aria-selected={row.expandable ? undefined : !addRow && (value ?? ALL_CATEGORIES) === (row.target ?? row.id)}
      aria-expanded={row.expandable ? row.expanded : undefined} aria-disabled={row.id === CREATE_CATEGORY && (!name || saving || !!reveal) || undefined}
      data-picker-row="" data-row-focus={activeId === row.id || undefined} data-created={highlight === row.id || undefined}
      title={canPreview ? undefined : row.node?.note || undefined} style={{ '--category-depth': row.depth } as CSSProperties}
      onPointerEnter={canPreview ? event => preview.enter({ node: previewNode, anchor: event.currentTarget, mode: previewMode }, event) : undefined}
      onPointerLeave={canPreview ? event => preview.leave(event.currentTarget) : undefined}
      onPointerDown={event => event.preventDefault()} onClick={() => { preview.dismiss(); activate(row); }}>
      {addRow ? <Plus size={14} aria-hidden="true" /> : (row.node || row.target) && <span className="taxonomy-picker-chevron" aria-hidden="true">
        {row.expandable && <ChevronRight size={16} className="disclosure" data-open={row.expanded || undefined} />}
      </span>}
      <span className="taxonomy-picker-label">{addRow ? rowLabel : <Highlight text={rowLabel} needle={needle} />}
        {row.node && needle && !rowLabel.toLocaleLowerCase().includes(needle) && row.id.includes(needle) && <small><Highlight text={row.id} needle={needle} /></small>}</span>
      <CategoryCounts node={row.node} count={row.count} maxLeaf={maxLeaf} parenthesized={!row.node} />
      {showAdd && <button type="button" tabIndex={-1} className="taxonomy-picker-add" aria-label={t.shared.treePicker.newChild(row.label)}
        disabled={disabled || !!creating || saving || !!reveal} title={t.shared.treePicker.newChildShortcut(row.label)}
        onClick={event => { event.stopPropagation(); startCreate(row); }}><Plus size={14} aria-hidden="true" /></button>}
    </div>;
  };
  const search = <input ref={input} role="combobox" aria-label={creating ? t.shared.treePicker.newCategoryName : t.shared.treePicker.searchNamed(label)} aria-expanded={open} aria-controls={open ? `${id}-tree` : undefined}
    aria-haspopup="tree" disabled={disabled && !open} readOnly={disabled || saving || !!reveal} aria-activedescendant={open && !creating && !focusInTree && activeId !== undefined ? rowId(activeId) : undefined}
    placeholder={creating ? t.shared.treePicker.enterNewCategoryName : inlineSearch ? t.shared.treePicker.searchCategories : onCreate ? t.shared.treePicker.searchOrNewCategory : t.shared.treePicker.searchNameOrId}
    value={open ? creating?.name ?? term : ''} onKeyDown={useKey} onFocus={() => setFocusInTree(false)}
    onClick={inlineSearch && !open ? () => show() : undefined} onChange={event => {
      if (!open) { show(event.target.value); return; }
      if (creating) { setCreating({ ...creating, name: event.target.value }); setError(''); return; }
      setTerm(event.target.value); setSearchExpansion(new Map()); setActive('@search'); setError('');
    }} />;
  const clearSearch = inlineSearch && open && !creating && term !== '';
  const clearButtonLabel = clearSearch ? t.shared.treePicker.clearSearch : t.shared.treePicker.clearNamed(label);
  return <div className="taxonomy-picker" ref={root} onBlur={event => {
    if (event.relatedTarget instanceof Node && !root.current?.contains(event.relatedTarget)) close(false);
  }}>
    {!anchor && <div className={`taxonomy-picker-controls${triggerClassName ? ' taxonomy-picker-styled' : ''}`}>
      {inlineSearch ? <label className="taxonomy-picker-inline">{creating ? <Plus size={16} aria-hidden="true" /> : <Search size={16} aria-hidden="true" />}{search}</label>
        : <button type="button" ref={trigger} aria-disabled={disabled || undefined} disabled={disabled}
          className={triggerClassName ? `taxonomy-picker-trigger ${triggerClassName}` : 'taxonomy-picker-trigger'}
          aria-label={t.shared.general.labelValue(label, selection)} title={shortcut ? t.shared.treePicker.shortcutTitle(selection, shortcut) : selection}
          aria-haspopup="tree" aria-expanded={open} aria-controls={`${id}-tree`} aria-keyshortcuts={shortcut}
          onClick={() => { if (!disabled) open ? close(true) : show(); }}
          onKeyDown={event => {
            if (disabled || event.nativeEvent.isComposing) return;
            if (clearable && value !== null && ['Backspace', 'Delete'].includes(event.key)) { event.preventDefault(); select(all); }
            else if (['ArrowDown', 'ArrowUp'].includes(event.key)) { event.preventDefault(); show(); }
          }}><span>{selection}</span>{shortcut && <kbd className="taxonomy-picker-kbd">{shortcut}</kbd>}<ChevronDown size={14} aria-hidden="true" /></button>}
      {clearSearch || clearable && value !== null ? <button type="button" disabled={disabled} className="taxonomy-picker-clear" aria-label={clearButtonLabel} title={clearButtonLabel}
        onClick={() => {
          if (clearSearch) {
            show();
            input.current?.focus({ preventScroll: true });
          } else select(all);
        }}><X size={16} aria-hidden="true" /></button> : null}
    </div>}
    {open && <div className="taxonomy-picker-popup" ref={popoverExit} popover="manual">
      {!inlineSearch && <label className="taxonomy-picker-search">{creating ? <Plus size={16} aria-hidden="true" /> : <Search size={16} aria-hidden="true" />}
        {creating && <span className="taxonomy-picker-scope">{creating.parent ? t.shared.treePicker.addToCategory(creating.label) : t.shared.treePicker.newCategory}</span>}{search}</label>}
      {error && <p role="alert" className="taxonomy-picker-error">{error}</p>}
      <div role="tree" id={`${id}-tree`} aria-label={label} aria-disabled={disabled || undefined} className="taxonomy-picker-tree" onKeyDown={useKey}>
        {head && <div className="taxonomy-picker-fixed">{renderRow(head)}</div>}
        <SlidingSelection className="taxonomy-picker-branch" ref={branchRef} options=".taxonomy-picker-row" reflow=".taxonomy-picker-row">{branch.length ? branch.map(renderRow)
          : <p role="status">{needle ? t.shared.treePicker.noMatchingCategories : t.shared.treePicker.noProjectCategories}</p>}</SlidingSelection>
        {!!tail.length && <div className="taxonomy-picker-fixed taxonomy-picker-bottom">{tail.map(renderRow)}</div>}
      </div>
    </div>}
    {open && visuals && <CategoryPreviewPopover controller={preview} containerRef={popover} onSelect={selectPreviewEntry} />}
  </div>;
}
