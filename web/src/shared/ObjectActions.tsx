import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, Copy, Download, Expand, FolderInput, FolderOpen, FolderPlus, Image, Layers3, ListMinus, MoreHorizontal, Pencil, ShoppingBasket, Ungroup } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type { AssetItem, SetDetail, SetRef } from '@contract';
import { api, fileUrl } from '../api';
import { errorMessage, useMeta, useRead } from '../api/hooks';
import { Button, Dialog } from '../design/ui';
import { ContextMenu } from './ContextMenu';
import { copyRelativePaths } from './contextMenu';
import { number } from './format';
import { categoryCreatedNotice } from './manageNotice';
import type { ManageNotice } from './manageNotice';
import { basketChoices, basketNotice, changeBasket } from './objectBasket';
import type { BasketItem } from './objectBasket';
import { protectionGuidance, protectionText } from './protection';
import { usesFieldKey } from './shortcuts';
import { sectionLevel, useCommandSection } from './commandRegistry';
import { categoryPath, indexCategories } from './taxonomy';
import { TreePicker } from './TreePicker';
import { canOrganize, requireProjectConfig } from './projectConfig';
import { accessIssue } from './AccessNote';
import { AddToSet } from './AddToSet';
import { CreateSet } from './CreateSet';
import './objectActions.css';

export type ActionTarget = { kind: 'asset'; item: AssetItem } | { kind: 'set'; set: SetRef | SetDetail } |
  { kind: 'selection'; items: readonly (BasketItem & Pick<AssetItem, 'category'> & Partial<Pick<AssetItem, 'set'>>)[]; parent?: SetDetail };
export type ObjectChange = 'approve' | 'dissolve' | 'remove' | 'move' | 'edit';
export interface ActionLocation { x: number; y: number; trigger: HTMLElement; move?: boolean }
type Action = { id: string; label: string; icon: LucideIcon; select: (anchor: HTMLElement) => void; reason?: string; key?: string; primary?: boolean };
type Result = { revision: string; message: string; notice?: ManageNotice; open?: string };
type Operation = () => Promise<Result>;
interface Props {
  target: ActionTarget; revision: string | null; writable: boolean; blocked?: string; shortcuts?: boolean; location?: ActionLocation;
  onNotice: (notice: ManageNotice) => void; onOpenSet?: (id: string) => void; onReview?: () => void;
  beforeWrite?: () => Promise<boolean>;
  beforeChange?: (kind: ObjectChange, dissolves: boolean) => Promise<(() => void) | null | undefined>;
  detach?: (kind: ObjectChange, dissolves: boolean, write: () => Promise<ManageNotice>) => boolean;
  guardWrite?: (token: string, operation: Operation) => Promise<Result | null>;
  onChanged?: () => void; onBusy?: (busy: boolean) => void; onMenuDone?: () => void; initialCategory?: string | null;
}

export function ObjectActions({ target, revision, writable, blocked, shortcuts = true, location, onNotice, onOpenSet, onReview,
  beforeWrite, beforeChange, detach, guardWrite, onChanged, onBusy, onMenuDone, initialCategory }: Props) {
  const { meta } = useMeta();
  const fields = meta?.review_fields ?? [];
  const taxonomy = useRead('taxonomy', []).resource;
  const tree = taxonomy.state === 'ready' ? taxonomy.data : null;
  const asset = target.kind === 'asset' ? target.item : null;
  const group = target.kind === 'set';
  const membership = group ? target.set : asset?.set;
  const supplied = membership && 'items' in membership ? membership : target.kind === 'selection' ? target.parent : null;
  const detail = useRead('set', membership && !supplied ? [membership.id] : null).resource;
  const set = supplied ?? (detail.state === 'ready' ? detail.data : null);
  const token = group ? set?.revision : revision;
  const items = group ? set?.items : target.kind === 'selection' ? target.items : [target.item];
  const count = group ? set?.items.length ?? 0 : target.kind === 'selection' ? target.items.length : 1;
  const paths = () => target.kind === 'selection' ? target.items.map(item => item.path) : asset ? [asset.path] : [];
  const title = group ? `素材組「${membership!.title}」` : asset ? `「${asset.name}」` : `${number.format(count)} 件素材`;
  const root = useRef<HTMLDivElement>(null);
  const [menu, setMenu] = useState<ActionLocation | null>(!location?.move ? location ?? null : null);
  const [picker, setPicker] = useState<HTMLElement | null>(location?.move ? location.trigger : null);
  const [form, setForm] = useState<'rename' | 'join' | 'group' | 'folder' | null>(null);
  const [name, setName] = useState('');
  const [nameError, setNameError] = useState(false);
  const nameHint = useId();
  const nameInput = useRef<HTMLInputElement>(null);
  const [operationError, setOperationError] = useState('');
  const [working, setWorking] = useState(false);
  const busy = useRef(false);
  useEffect(() => {
    if (location && !menu && !picker && !form && !working) onMenuDone?.();
  }, [location, menu, picker, form, working, onMenuDone]);
  const previous = useRef(token);
  useLayoutEffect(() => {
    if (previous.current && token !== previous.current && !busy.current) { setMenu(null); setPicker(null); setForm(null); }
    previous.current = token;
  }, [token]);
  const dismissPicker = useCallback(() => setPicker(null), []);
  const readOnly = !writable ? accessIssue(meta) ?? '圖錄無法寫入' : blocked || (!token || working ? '請等目前的操作完成。' : undefined);
  const needItems = readOnly || (!count ? group ? '這組沒有可用的檔案。' : '請先選取素材。' : undefined);
  const { removeFirst, both } = basketChoices(items ?? []);
  const protectedHint = asset && asset.cleanup !== 'to_clean' && asset.protect.length ? `${protectionText(asset.protect, fields)}。${protectionGuidance(asset.protect, fields)}` : undefined;
  const hasParent = !!(asset?.set || target.kind === 'selection' && target.parent);
  const solePath = count === 1 ? items?.[0]?.path : undefined;
  const initialName = asset?.name ?? solePath?.slice(solePath.lastIndexOf('/') + 1) ?? '';
  const setCategory = initialCategory ?? asset?.category ?? (target.kind === 'selection' && count === 1 ? target.items[0].category : null);
  const moving = hasParent || target.kind === 'selection' && target.items.some(item => item.set);
  const firstSet = target.kind === 'selection' ? target.items[0]?.set?.id : undefined;
  const excluded = asset?.set?.id ?? (target.kind === 'selection' ? target.parent?.id ??
    (firstSet && target.items.every(item => item.set?.id === firstSet) ? firstSet : undefined) : undefined);
  const transferKind = hasParent ? 'remove' : 'edit';
  const transferDissolves = hasParent && !!set && set.members.length - count < 2;
  const itemReason = readOnly || (!count ? '請先選取素材。' : undefined);
  const openForm = (next: typeof form) => { setOperationError(''); setForm(next); };
  const createCategory = canOrganize(meta) ? async (label: string, parent: string | null) => {
    const route = window.location.hash;
    if (beforeWrite && !(await beforeWrite())) {
      setPicker(null); setForm(null);
      throw new DOMException('審閱資料未儲存。', 'AbortError');
    }
    if (window.location.hash !== route) throw new DOMException('操作已取消。', 'AbortError');
    await requireProjectConfig(meta, '新增分類');
    const { item } = await api.createAssetCategory({ label, parent }, token!);
    onNotice(categoryCreatedNotice(item.id, label, parent));
    return item.id;
  } : undefined;

  async function run(operation: Operation, kind: ObjectChange = 'edit', dissolves = false) {
    if (readOnly || !token || busy.current) return;
    const route = window.location.hash;
    busy.current = true; setWorking(true); setOperationError('');
    let reportedBusy = false;
    try {
      if (beforeWrite && !(await beforeWrite())) {
        setForm(null); setPicker(null);
        return;
      }
      if (window.location.hash !== route) return;
      if (!guardWrite && detach?.(kind, dissolves, async () => {
        const result = await operation();
        return result.notice ?? { message: result.message, undoable: result.revision !== token };
      })) {
        setPicker(null); setForm(null);
        return;
      }
      reportedBusy = true;
      onBusy?.(true);
      const next = await beforeChange?.(kind, dissolves);
      if (route !== window.location.hash) return;
      const result = guardWrite ? await guardWrite(token, operation) : await operation();
      if (!result) return;
      onNotice(result.notice ?? { message: result.message, undoable: result.revision !== token });
      setForm(null); onChanged?.();
      if (window.location.hash === route) { if (result.open && onOpenSet) onOpenSet(result.open); else next?.(); }
    } catch (error) {
      if (form) setOperationError(errorMessage(error));
      else onNotice({ message: errorMessage(error), undoable: false, tone: 'error' });
    }
    finally { busy.current = false; setWorking(false); if (reportedBusy) onBusy?.(false); }
  }

  function create(name: string, category: string | null, selected?: string[], previewRevision?: string) {
    return run(async () => {
      const result = await api.createSet({ title: name, paths: selected ?? paths(), category }, previewRevision ?? token!);
      return { ...result, message: `已建立素材組「${result.item.title}」（${number.format(result.item.members.length)} 件）`, open: result.item.id };
    }, selected ? 'edit' : transferKind, !selected && transferDissolves);
  }
  const actions: Action[] = [];
  const add = (id: string, label: string, icon: LucideIcon, select: Action['select'], reason?: string, primary = false, key?: string) => actions.push({ id, label, icon, select, reason, primary, key });
  if (group && onOpenSet) add('open-set', '開啟素材組', FolderOpen, () => onOpenSet(membership!.id));
  if (group && membership?.state === 'proposed') add('approve', '核准素材組', Check, () => void run(async () => ({
    ...await api.confirmSet(membership.id, {}, token!), message: `已核准${title}`,
  }), 'approve'), readOnly, true, 'Enter');
  add('move', '移到類別', FolderInput, setPicker, readOnly || (!group && !count ? '請先選取素材。' : !tree ? '尚未取得類別。' : undefined), true, 'M');
  function basket(remove: boolean, primary: boolean) {
    add(remove ? 'basket-remove' : 'basket-add', `${group ? '整組' : ''}${remove ? '移出' : '加入'}清理籃`, remove ? ListMinus : ShoppingBasket, () => void run(async () => {
      const result = await changeBasket(api, items!, remove, token!);
      const notice = basketNotice(result.item, remove, result.revision !== token, fields,
        paths => api.patchAssets({ paths, patch: { cleanup: 'to_clean', allow_protected: true } }, result.revision));
      return { ...result, message: notice.message, notice };
    }), needItems, primary);
  }
  basket(removeFirst, true);
  if (both) basket(true, false);
  if (hasParent) {
    add('remove', '移出組', Ungroup, () => void run(async () => {
      const result = await api.patchSet(set!.id, { remove: paths() }, token!);
      return { ...result, message: `已將${title}移出「${set!.title}」${result.item ? '' : '，素材組已解散'}` };
    }, 'remove', !!set && set.members.length - count < 2), needItems || (!set ? '尚未取得組內素材。' : undefined), true);
    if (asset) add('cover', '設為組封面', Image, () => void run(async () => ({ ...await api.patchSet(set!.id, { cover: asset.path }, token!),
      message: `已將${title}設為「${set!.title}」的封面` })), readOnly || (!set ? '尚未取得組內素材。' : set.cover_path === asset.path ? '目前就是組封面。' : undefined), !onReview);
  }
  if (!group) {
    add('join-set', moving ? '移至另一組' : '加入素材組…', FolderPlus, () => openForm('join'), itemReason, target.kind === 'selection');
    add('group', '組成一組', Layers3, () => openForm('group'), itemReason, target.kind === 'selection');
    if (asset?.path.includes('/')) add('folder', '從同資料夾建立素材組…', Layers3, () => openForm('folder'), readOnly);
  }
  if (group) {
    add('rename', '改名', Pencil, () => { setName(membership!.title); setNameError(false); openForm('rename'); }, readOnly);
    add('dissolve', '解散素材組', Ungroup, () => void run(async () => ({ ...await api.deleteSet(membership!.id, token!), message: `已解散${title}` }), 'dissolve', true), readOnly, false, membership?.state === 'proposed' ? 'X' : undefined);
  } else {
    if (asset && onReview) add('review', '審閱台', Expand, onReview, undefined, true, 'Space');
    if (asset) add('download', '下載原檔', Download, () => {
      const a = document.createElement('a'); a.href = fileUrl(asset.path, asset.mtime); a.download = asset.name; a.click();
    });
    add('copy', '複製相對路徑', Copy, () => { void copyRelativePaths(paths()).then(ok => onNotice({ message: ok ? '已複製相對路徑' : '無法複製路徑', undoable: false, tone: ok ? 'default' : 'error' })); }, !count ? '請先選取素材。' : undefined);
  }
  const latest = useRef(actions);
  useLayoutEffect(() => { latest.current = actions; });
  useEffect(() => {
    if (!shortcuts || location || menu || picker || form) return;
    function keydown(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing || event.repeat || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || usesFieldKey(event)) return;
      const dialog = root.current?.closest('dialog[open]');
      const top = Array.from(document.querySelectorAll('dialog[open]')).at(-1);
      if (top !== (dialog ?? undefined) || document.querySelector('[role="menu"]')) return;
      const key = event.key === ' ' ? 'Space' : event.key.toLowerCase();
      const action = latest.current.find(a => a.key?.toLowerCase() === key.toLowerCase());
      if (!action || action.reason || (['Space', 'enter'].includes(key) && event.target instanceof Element && event.target.closest('a,button,summary,video,audio'))) return;
      const anchor = root.current?.querySelector<HTMLElement>(`[data-object-action="${action.id}"]`) ?? root.current;
      if (anchor) { event.preventDefault(); action.select(anchor); }
    }
    window.addEventListener('keydown', keydown);
    return () => window.removeEventListener('keydown', keydown);
  }, [shortcuts, location, menu, picker, form]);
  const label = group ? '整組操作' : target.kind === 'selection' ? '選取素材操作' : '素材操作';
  useCommandSection(shortcuts && !location && !menu && !picker && !form ? {
    title: label,
    shortcuts: actions.flatMap(action => action.key && !action.reason ? [{ keys: [action.key], label: action.label }] : []),
  } : null, sectionLevel.panel, root);
  const more = location ? actions : actions.filter(a => !a.primary);
  function button(action: Action) {
    const Icon = action.icon;
    return <button type="button" key={action.id} className={`button object-command${action.id === 'approve' ? ' primary' : ''}`} data-object-action={action.id}
      aria-keyshortcuts={action.key} disabled={!!action.reason} title={action.reason} onClick={event => action.select(event.currentTarget)}>
      <Icon size={16} aria-hidden="true" />{action.label}{action.key && action.key !== 'Space' && <kbd>{action.key}</kbd>}
      {!working && action.reason && <small>{action.reason}</small>}</button>;
  }
  return <div ref={root} className={`object-actions${location ? ' object-context' : ''}`} aria-label={label}>
    {!location && <div className="object-command-row">{actions.filter(a => a.primary).map(button)}
      {!!more.length && <button type="button" className="button quiet object-more" aria-haspopup="menu" aria-expanded={!!menu} onClick={event => {
        const trigger = event.currentTarget, rect = trigger.getBoundingClientRect(); setMenu({ trigger, x: rect.left, y: rect.bottom + 3 });
      }}><MoreHorizontal size={16} aria-hidden="true" />更多操作</button>}</div>}
    {!location && protectedHint && <p className="object-protection">{protectedHint}</p>}
    {menu && createPortal(<ContextMenu label={label} x={menu.x} y={menu.y} testId={group ? 'set' : 'asset'} items={more.map(action => ({
      id: action.id, label: action.reason && !working ? `${action.label} · ${action.reason}` : action.label,
      icon: <action.icon size={15} aria-hidden="true" />, shortcut: action.key, disabled: !!action.reason, title: action.reason,
      onSelect: () => { menu.trigger.focus({ preventScroll: true }); action.select(menu.trigger); },
    }))} onClose={restore => { setMenu(null); if (restore) menu.trigger.focus({ preventScroll: true }); }} />, menu.trigger.closest('dialog') ?? document.body)}
    {picker && tree && <TreePicker label="移到類別" nodes={tree.assets} maxLeaf={tree.max_leaf} value={null} anchor={picker} onDismiss={dismissPicker}
      clearLabel={group ? '清除組類別' : hasParent || target.kind === 'selection' ? '沿用組類別或規則' : '沿用分類規則'} onChange={category => void run(async () => ({
        ...await api.moveAssets({ paths: paths(), sets: group ? [membership!.id] : [], category }, token!),
        message: `${category ? `已將${title}移至「${categoryPath(indexCategories(tree.assets), category)}」` : `已清除${title}指定的類別`}${group && membership?.state === 'proposed' ? '並核准' : ''}`,
      }), 'move')} onCreate={createCategory} />}
    {form === 'rename' && <Dialog title="素材組改名" open onClose={() => { if (!working) setForm(null); }}><form className="set-rename" onSubmit={event => {
      event.preventDefault();
      const next = name.trim();
      if (!next) {
        setNameError(true);
        nameInput.current?.focus();
      } else if (next === membership?.title.trim()) setForm(null);
      else if (readOnly) setOperationError(readOnly);
      else void run(async () => ({ ...await api.patchSet(membership!.id, { title: next }, token!), message: `已將${title}改名為「${next}」` }));
    }}><label className="gallery-field">組名<input autoFocus ref={nameInput} value={name} disabled={working}
      aria-describedby={nameError || operationError ? nameHint : undefined} aria-invalid={nameError || undefined}
      onChange={event => { setName(event.target.value); setNameError(false); setOperationError(''); }} /></label>
      {(nameError || operationError) && <p id={nameHint} className="review-warning" role="alert">{nameError ? '請輸入名稱' : operationError}</p>}
      <Button type="submit" disabled={working}>儲存組名</Button></form></Dialog>}
    {form === 'join' && <AddToSet count={count} blocked={readOnly} pending={working} moving={moving} exclude={excluded} initialName={initialName}
      operationError={operationError} onClose={() => setForm(null)} onCreate={next => create(next, setCategory)}
      onAdd={id => run(async () => {
        const result = await api.patchSet(id, { add: paths() }, token!);
        return { ...result, message: result.revision === token ? `素材已在「${result.item!.title}」內`
          : `已${moving ? '移至' : '加入'}素材組「${result.item!.title}」`, open: target.kind === 'selection' || location ? id : undefined };
      }, transferKind, transferDissolves)} />}
    {(form === 'group' || form === 'folder' && asset) && <CreateSet count={count} nodes={tree?.assets ?? []} maxLeaf={tree?.max_leaf ?? null}
      initialName={initialName} initialCategory={setCategory} blocked={readOnly} pending={working} operationError={operationError} onCreateCategory={createCategory}
      folder={form === 'folder' ? { path: asset!.path, selectedPaths: paths() } : undefined} onClose={() => setForm(null)} onCreate={create} />}
  </div>;
}
