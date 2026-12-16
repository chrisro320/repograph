import { t } from '../i18n';
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, Download, Expand, FolderInput, FolderOpen, FolderPlus, Image, Layers3, MoreHorizontal, Pencil, Trash2, Ungroup } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type { AssetItem, SetDetail, SetRef } from '@contract';
import { api, fileUrl, UserFacingError } from '../api';
import { errorMessage, useMeta, useRead } from '../api/hooks';
import { Button, Dialog } from '../design/ui';
import { ContextMenu } from './ContextMenu';
import { downloadFile } from './contextMenuSupport';
import { copyCommands, isFileCopyShortcut } from './fileClipboard';
import { filenameParts, filenameStem, renameObject, requestInlineRename } from './InlineName';
import { categoryCreatedNotice } from './manageNotice';
import type { ManageNotice } from './manageNotice';
import { discardObjects } from './objectDiscard';
import { shortcutLabel, usesFieldKey } from './shortcuts';
import { sectionLevel, useCommandSection } from './commandRegistry';
import { categoryPath, indexCategories } from './taxonomy';
import { TreePicker } from './TreePicker';
import { canOrganize, requireProjectConfig } from './projectConfig';
import { accessIssue } from './AccessNote';
import { AddToSet } from './AddToSet';
import { CreateSet } from './CreateSet';
import './objectActions.css';

export type ActionTarget = { kind: 'asset'; item: AssetItem } | { kind: 'set'; set: SetRef | SetDetail } |
  { kind: 'selection'; items: readonly (Pick<AssetItem, 'path' | 'cleanup' | 'protect' | 'category' | 'linked'> & Partial<Pick<AssetItem, 'set'>>)[]; parent?: SetDetail };
export type ObjectChange = 'approve' | 'dissolve' | 'remove' | 'move' | 'edit' | 'discard';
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
  const linked = items?.some(item => item.linked);
  const paths = () => target.kind === 'selection' ? target.items.map(item => item.path) : asset ? [asset.path] : [];
  const title = group ? t.shared.objectActions.setTitle(membership!.title) : asset ? t.shared.objectActions.quotedName(asset.name) : t.shared.objectActions.assetCount(count);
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
  const unavailable = !writable ? accessIssue(meta) ?? t.shared.general.catalogNotWritable : blocked || (working ? t.shared.objectActions.waitForOperation : undefined);
  const readOnly = unavailable || (!token ? t.shared.objectActions.waitForOperation : undefined);
  const noItems = !count ? group ? t.shared.objectActions.noFilesInSet : t.shared.general.selectAssetsFirst : undefined;
  const needItems = readOnly || noItems;
  const needDiscard = unavailable || (guardWrite && !token ? t.shared.objectActions.waitForOperation : undefined) || noItems;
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
  const itemReason = readOnly || (!count ? t.shared.general.selectAssetsFirst : undefined);
  const openForm = (next: typeof form) => { setOperationError(''); setForm(next); };
  const createCategory = canOrganize(meta) ? async (label: string, parent: string | null) => {
    const route = window.location.hash;
    if (beforeWrite && !(await beforeWrite())) {
      setPicker(null); setForm(null);
      throw Object.assign(new DOMException(t.shared.objectActions.reviewNotSaved, 'AbortError'), { cause: new UserFacingError(t.shared.objectActions.reviewNotSaved) });
    }
    if (window.location.hash !== route) throw Object.assign(new DOMException(t.shared.objectActions.operationCancelled, 'AbortError'), { cause: new UserFacingError(t.shared.objectActions.operationCancelled) });
    await requireProjectConfig(meta, t.shared.objectActions.addClassification);
    const { item } = await api.createAssetCategory({ label, parent }, token!);
    onNotice(categoryCreatedNotice(item.id, label, parent));
    return item.id;
  } : undefined;

  async function run(operation: Operation, kind: ObjectChange = 'edit', dissolves = false) {
    if ((kind === 'discard' ? needDiscard : readOnly) || busy.current) return;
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
      const navigation = kind === 'discard' && beforeChange ? beforeChange(kind, dissolves).catch(() => null) : null;
      const next = navigation ? null : await beforeChange?.(kind, dissolves);
      if (route !== window.location.hash) return;
      const result = guardWrite ? await guardWrite(token!, operation) : await operation();
      if (!result) return;
      onNotice(result.notice ?? { message: result.message, undoable: result.revision !== token });
      setForm(null); onChanged?.();
      const destination = kind === 'discard' && !result.notice?.undoable ? null : navigation ? await navigation : next;
      if (window.location.hash === route && (kind !== 'discard' || result.notice?.undoable)) { if (result.open && onOpenSet) onOpenSet(result.open); else destination?.(); }
    } catch (error) {
      if (form) setOperationError(errorMessage(error));
      else onNotice({ message: errorMessage(error), undoable: false, tone: 'error' });
    }
    finally { busy.current = false; setWorking(false); if (reportedBusy) onBusy?.(false); }
  }

  function create(name: string, category: string | null, selected?: string[], previewRevision?: string) {
    return run(async () => {
      const result = await api.createSet({ title: name, paths: selected ?? paths(), category }, previewRevision ?? token!);
      return { ...result, message: t.shared.objectActions.createdSet(result.item.title, result.item.members.length), open: result.item.id };
    }, selected ? 'edit' : transferKind, !selected && transferDissolves);
  }
  const actions: Action[] = [];
  const add = (id: string, label: string, icon: LucideIcon, select: Action['select'], reason?: string, primary = false, key?: string) => actions.push({ id, label, icon, select, reason, primary, key });
  if (group && onOpenSet) add('open-set', t.shared.objectActions.openSet, FolderOpen, () => onOpenSet(membership!.id));
  if (group && membership?.state === 'proposed') add('approve', t.shared.objectActions.approveSet, Check, () => void run(async () => ({
    ...await api.confirmSet(membership.id, {}, token!), message: t.shared.objectActions.approvedTitle(title),
  }), 'approve'), readOnly, true, 'Enter');
  add('move', t.shared.objectActions.moveToCategory, FolderInput, setPicker, readOnly || (!group && !count ? t.shared.general.selectAssetsFirst : !tree ? t.shared.objectActions.noCategoriesYet : undefined), true, 'M');
  if (!linked) add('discard', t.shared.objectDiscard.action(group), Trash2, () => void run(async () => {
    const reason = group ? membership!.title : asset ? asset.name : target.kind === 'selection' ? target.parent?.title ?? '' : '';
    const notice = await discardObjects(api, { paths: group ? set!.members : items!.map(item => item.path), reason });
    return { revision: token ?? '', message: notice.message, notice };
  }, 'discard', group || transferDissolves), needDiscard, true, 'Delete');
  if (hasParent) {
    add('remove', t.shared.objectActions.removeFromSet, Ungroup, () => void run(async () => {
      const result = await api.patchSet(set!.id, { remove: paths() }, token!);
      return { ...result, message: t.shared.objectActions.removedFromSet(title, set!.title, !result.item) };
    }, 'remove', !!set && set.members.length - count < 2), needItems || (!set ? t.shared.objectActions.setAssetsUnavailable : undefined), true);
    if (asset) add('cover', t.shared.objectActions.setCover, Image, () => void run(async () => ({ ...await api.patchSet(set!.id, { cover: asset.path }, token!),
      message: t.shared.objectActions.setAsCover(title, set!.title) })), readOnly || (!set ? t.shared.objectActions.setAssetsUnavailable : set.cover_path === asset.path ? t.shared.objectActions.alreadySetCover : undefined), !onReview);
  }
  if (!group) {
    add('join-set', moving ? t.shared.general.moveToAnotherSet : t.shared.general.addToSetEllipsis, FolderPlus, () => openForm('join'), itemReason, target.kind === 'selection');
    add('group', t.shared.general.groupTogether, Layers3, () => openForm('group'), itemReason, target.kind === 'selection');
    if (asset?.path.includes('/')) add('folder', t.shared.objectActions.createSetFromFolderEllipsis, Layers3, () => openForm('folder'), readOnly);
  }
  if (items?.length) {
    const commands = copyCommands(items.map(item => item.path), !linked);
    for (const command of commands) {
      const reason = command.id === 'copy-file' && group && set?.missing.length ? t.shared.contextMenu.setIncomplete : undefined;
      add(command.id, command.label, command.icon, command.select, reason, false, command.key);
    }
  }
  if (group || asset && !asset.linked) add('rename', t.shared.objectActions.renameAction, Pencil, anchor => {
    const subject = group ? { kind: 'set' as const, id: membership!.id } : { kind: 'asset' as const, path: asset!.path };
    if (requestInlineRename(subject, anchor)) return;
    setName(group ? membership!.title : asset!.name); setNameError(false); openForm('rename');
  }, readOnly, false, 'F2');
  if (group) {
    add('dissolve', t.shared.objectActions.dissolveSet, Ungroup, () => void run(async () => ({ ...await api.deleteSet(membership!.id, token!), message: t.shared.objectActions.dissolvedTitle(title) }), 'dissolve', true), readOnly, false, membership?.state === 'proposed' ? 'X' : undefined);
  } else {
    if (asset && onReview) add('review', t.shared.objectActions.reviewDesk, Expand, onReview, undefined, true, 'Space');
    if (asset) add('download', t.shared.objectActions.downloadOriginal, Download, () => downloadFile(fileUrl(asset.path, asset.mtime), asset.name));
  }
  const latest = useRef(actions);
  useLayoutEffect(() => { latest.current = actions; });
  useEffect(() => {
    if (!shortcuts || location || menu || picker || form) return;
    function keydown(event: KeyboardEvent) {
      const copy = isFileCopyShortcut(event);
      if (!copy && (event.defaultPrevented || event.isComposing || event.repeat || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || usesFieldKey(event))) return;
      if (copy && target.kind !== 'selection' && !(event.target instanceof Node && root.current?.contains(event.target))) return;
      const dialog = root.current?.closest('dialog[open]');
      const top = Array.from(document.querySelectorAll('dialog[open]')).at(-1);
      if (top !== (dialog ?? undefined) || document.querySelector('[role="menu"]')) return;
      const key = copy ? shortcutLabel('C') : event.key === ' ' ? 'Space' : event.key.toLowerCase();
      const action = latest.current.find(a => a.key?.toLowerCase() === key.toLowerCase());
      if (!action || action.reason || (['Space', 'enter'].includes(key) && event.target instanceof Element && event.target.closest('a,button,summary,video,audio'))) return;
      const anchor = root.current?.querySelector<HTMLElement>(`[data-object-action="${action.id}"]`) ?? root.current;
      if (anchor) { event.preventDefault(); action.select(anchor); }
    }
    window.addEventListener('keydown', keydown);
    return () => window.removeEventListener('keydown', keydown);
  }, [shortcuts, location, menu, picker, form, target.kind]);
  const label = group ? t.shared.objectActions.setActions : target.kind === 'selection' ? t.shared.objectActions.selectedAssetActions : t.shared.objectActions.assetActions;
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
      }}><MoreHorizontal size={16} aria-hidden="true" />{t.common.moreActions}</button>}</div>}
    {menu && createPortal(<ContextMenu label={label} x={menu.x} y={menu.y} testId={group ? 'set' : 'asset'} items={more.map(action => ({
      id: action.id, label: action.reason && !working ? `${action.label} · ${action.reason}` : action.label,
      icon: <action.icon size={15} aria-hidden="true" />, shortcut: action.key, disabled: !!action.reason, title: action.reason,
      onSelect: () => { menu.trigger.focus({ preventScroll: true }); action.select(menu.trigger); },
    }))} onClose={restore => { setMenu(null); if (restore) menu.trigger.focus({ preventScroll: true }); }} />, menu.trigger.closest('dialog') ?? document.body)}
    {picker && tree && <TreePicker label={t.shared.objectActions.moveToCategory} nodes={tree.assets} maxLeaf={tree.max_leaf} value={null} anchor={picker} onDismiss={dismissPicker}
      clearLabel={group ? t.shared.objectActions.clearSetCategory : hasParent || target.kind === 'selection' ? t.shared.objectActions.inheritSetCategory : t.shared.objectActions.inheritClassification} onChange={category => void run(async () => ({
        ...await api.moveAssets({ paths: paths(), sets: group ? [membership!.id] : [], category }, token!),
        message: t.shared.objectActions.categoryChanged(title, category ? categoryPath(indexCategories(tree.assets), category) : null, group && membership?.state === 'proposed'),
      }), 'move')} onCreate={createCategory} />}
    {form === 'rename' && <Dialog title={group ? t.shared.objectActions.renameSet : t.shared.objectActions.renameAction} open onClose={() => { if (!working) setForm(null); }}><form className="set-rename" onSubmit={event => {
      event.preventDefault();
      const original = group ? membership!.title : asset!.name;
      const next = group ? name.trim() : filenameStem(name, original);
      const previous = group ? original.trim() : filenameParts(original).stem;
      if (!next) {
        setNameError(true);
        nameInput.current?.focus();
      } else if (next === previous) setForm(null);
      else if (readOnly) setOperationError(readOnly);
      else void run(async () => {
        let notice: ManageNotice | undefined;
        const subject = group ? { kind: 'set' as const, id: membership!.id } : { kind: 'asset' as const, path: asset!.path };
        const result = await renameObject(subject, original, next, beforeWrite ? (await api.planned()).revision : token!, value => { notice = value; });
        return { revision: result.revision, message: notice!.message, notice };
      });
    }}><label className="gallery-field">{group ? t.shared.general.setName : t.shared.objectActions.renameAction}<input autoFocus ref={nameInput} value={name} disabled={working}
      aria-describedby={nameError || operationError ? nameHint : undefined} aria-invalid={nameError || undefined}
      onFocus={event => { if (asset) event.currentTarget.setSelectionRange(0, filenameParts(asset.name).stem.length); }}
      onChange={event => { setName(event.target.value); setNameError(false); setOperationError(''); }} /></label>
      {(nameError || operationError) && <p id={nameHint} className="review-warning" role="alert">{nameError ? t.shared.general.enterName : operationError}</p>}
      <Button type="submit" disabled={working}>{t.shared.objectActions.renameAction}</Button></form></Dialog>}
    {form === 'join' && <AddToSet count={count} blocked={readOnly} pending={working} moving={moving} exclude={excluded} initialName={initialName}
      operationError={operationError} onClose={() => setForm(null)} onCreate={next => create(next, setCategory)}
      onAdd={id => run(async () => {
        const result = await api.patchSet(id, { add: paths() }, token!);
        return { ...result, message: result.revision === token ? t.shared.objectActions.alreadyInSet(result.item!.title)
          : t.shared.objectActions.addedOrMovedToSet(result.item!.title, moving), open: target.kind === 'selection' || location ? id : undefined };
      }, transferKind, transferDissolves)} />}
    {(form === 'group' || form === 'folder' && asset) && <CreateSet count={count} nodes={tree?.assets ?? []} maxLeaf={tree?.max_leaf ?? null}
      initialName={initialName} initialCategory={setCategory} blocked={readOnly} pending={working} operationError={operationError} onCreateCategory={createCategory}
      folder={form === 'folder' ? { path: asset!.path } : undefined} onClose={() => setForm(null)} onCreate={create} />}
  </div>;
}
