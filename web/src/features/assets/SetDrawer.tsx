import { t, number } from '../../i18n';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent, PointerEvent, ReactNode, Ref } from 'react';
import { Check, Expand, Layers3, Ungroup } from 'lucide-react';
import type { AssetItem, SetDetail, SetPatch, SetRole, SetSimilar } from '@contract';
import { api } from '../../api';
import { errorMessage, useMeta, useRead } from '../../api/hooks';
import { useSwitchMotion } from '../../design/motion';
import { focusInOverlay, focusOrigin, returnFocus } from '../../design/outsideDismiss';
import { Button, Panel, PanelHeading, Skeleton, StatusDot } from '../../design/ui';
import { AccessNote, accessIssue } from '../../shared/AccessNote';
import { indexRoles, memberCaptions, membersByRole } from '../../shared/assetSets';
import { cardContext, shouldUseNativeContextMenu } from '../../shared/contextMenuSupport';
import { copyFiles, copySetFiles, isFileCopyShortcut } from '../../shared/fileClipboard';
import { InlineName } from '../../shared/InlineName';
import { PointerDragOverlay, usePointerDrag, usePointerDrop } from '../../shared/pointerDrag';
import { useReflow } from '../../shared/listMotion';
import { SetIdentity } from '../../shared/SetIdentity';
import { SetThumb } from '../../shared/SetThumb';
import { markSharedMediaOrigin } from '../../shared/sharedMediaTransition';
import type { ManageNotice } from '../../shared/manageNotice';
import type { SetReviewPanelProps } from '../../shared/reviewNavigation';
import { Failure } from '../../shared/ui';
import { SlidingSelection } from '../../shared/SlidingSelection';
import { sectionLevel, useCommandSection } from '../../shared/commandRegistry';
import { useVisit } from '../../shared/recentVisits';
import { emptyPathSelection, extendPathSelection, togglePathSelection } from './gallerySelection';
import type { PathSelection } from './gallerySelection';
import { ObjectActions } from '../../shared/ObjectActions';
import type { ActionLocation, ObjectChange } from '../../shared/ObjectActions';
import { SetMemberCard } from './SetPlate';
import { prepareFileDetail } from './galleryPreparation';
import { draggedMemberPaths, removeSetMembers } from '../../shared/setMemberDrag';
import type { MemberSet } from '../../shared/setMemberDrag';


export function SetDrawer(props: SetReviewPanelProps) {
  const { id, embedded } = props;
  const { resource, retry } = useRead('set', [id]);
  const set = resource.state === 'ready' ? resource.data : null;
  const layout = useRef<HTMLDivElement>(null);
  useSwitchMotion(layout, set?.id);
  const content = <SetDrawerContent key={set?.id ?? id} {...props} set={set} layout={set ? layout : undefined}
    fallback={resource.state === 'error' ? <Failure error={resource.error} retry={retry} /> : <Skeleton variant="detail" label={t.assets.sets.loadingAssetSet} />} />;
  return embedded ? <section className="gallery-feature set-drawer set-drawer-embedded" aria-label={t.assets.sets.assetSetManagement}>{content}</section>
    : <Panel label={t.assets.sets.assetSetReview} className="asset-review set-drawer">{content}</Panel>;
}

function SetDrawerContent({ writable, moveShortcutBlocked, blockedReason, categories, activePath, memberUrl, onClose, onDiscard, openPreview, findNext, noNext,
  onManageAction, beforeWrite, settle, embedded, onBusy, set, layout, fallback }: SetReviewPanelProps & {
  set: SetDetail | null; layout: Ref<HTMLDivElement> | undefined; fallback: ReactNode;
}) {
  const { meta } = useMeta();
  const labels = useMemo(() => indexRoles(meta?.set_roles), [meta?.set_roles]);
  const [working, setWorking] = useState(false);
  const busy = useRef(false);
  const heading = useRef<HTMLDivElement>(null);
  const footer = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const roleGrid = useRef<HTMLDivElement>(null);
  const { drag, start: startDrag, ghost, cancel: cancelDrag } = usePointerDrag<{ set: MemberSet; paths: string[]; name: string }>();
  const [error, setError] = useState('');
  const [draft, setDraft] = useState<(PathSelection & { revision: string }) | null>(null);
  const [menu, setMenu] = useState<{ path: string | null; location: ActionLocation; serial: number; revision: string } | null>(null);
  const serial = useRef(0);
  const [roleTab, setRoleTab] = useState<SetRole | null>(null);
  const [term, setTerm] = useState('');
  const [section, setSection] = useState<'members' | 'manage'>('members');
  const proposed = set?.state === 'proposed';
  const blocked = working ? t.assets.sets.waitForTheCurrentOperationToFinish : blockedReason;
  const locked = !writable || !!blocked;
  const writeReason = !writable ? accessIssue(meta) ?? t.assets.sets.theCatalogIsNotWritable : blocked;
  const roles = useMemo(() => set ? membersByRole(set.items, labels) : [], [set?.items, labels]);
  const captions = useMemo(() => set ? memberCaptions(set.items, labels) : new Map<string, string>(), [set?.items, labels]);
  const needle = term.trim().toLocaleLowerCase();
  const matchingRoles = useMemo(() => needle ? roles.flatMap(group => {
    const members = group.members.filter(item => item.name.toLocaleLowerCase().includes(needle) ||
      captions.get(item.path)?.toLocaleLowerCase().includes(needle));
    return members.length ? [{ ...group, members }] : [];
  }) : roles, [roles, captions, needle]);
  const filteredRole = roles.some(group => group.role === roleTab) ? roleTab : null;
  useSwitchMotion(list, section);
  useSwitchMotion(roleGrid, filteredRole);
  const visibleRoles = filteredRole === null ? matchingRoles : matchingRoles.filter(group => group.role === filteredRole);
  const visibleMembers = visibleRoles.flatMap(group => group.members);
  const cover = set?.items.find(item => item.path === set.cover_path) ?? set?.items[0];
  const selection = draft && draft.revision === set?.revision ? draft : emptyPathSelection;
  const selecting = selection.paths.size > 0;
  useVisit(set && !embedded ? { kind: 'set', id: set.id, title: set.title, thumb: cover?.kind === 'image' ? cover.path : undefined, mtime: cover?.mtime } : null);
  useCommandSection(!set ? null : {
    title: t.assets.shared.assetSet,
    shortcuts: [
      ...embedded ? [] : [{ keys: ['Space'], label: t.assets.sets.reviewTheFocusedMemberOrCover }],
      { keys: ['Shift+Space'], label: t.assets.sets.selectARangeOfMembers },
      ...writable && !selecting ? [{ keys: ['M'], label: t.assets.sets.moveTheFocusedMemberToACategory }] : [],
      ...selecting ? [{ keys: ['Esc'], label: t.assets.sets.clearSelection }] : embedded ? [] : [{ keys: ['Esc'], label: t.assets.sets.closeAssetSet }],
    ],
  }, sectionLevel.panel, heading);
  const activeMenu = set && menu?.revision === set.revision ? menu : null;
  const menuItem = activeMenu?.path && set ? set.items.find(item => item.path === activeMenu.path) : null;
  function openMenu(location: ActionLocation, path: string | null = null) {
    if (set) setMenu({ location, path, serial: ++serial.current, revision: set.revision });
  }
  useLayoutEffect(() => { setMenu(null); }, [draft, section, set?.revision]);
  useLayoutEffect(() => { cancelDrag(); }, [cancelDrag, set?.id, set?.revision]);
  useLayoutEffect(() => { if (list.current) list.current.scrollTop = 0; }, [section, filteredRole, needle]);

  function changeBusy(next: boolean) {
    setWorking(next);
    onBusy?.(next);
  }
  function clearSelection() {
    if (document.activeElement === document.body || footer.current?.contains(document.activeElement)) {
      heading.current?.focus({ preventScroll: true });
    }
    setDraft(null);
  }

  function selectMembers(members: readonly Pick<SetDetail['items'][number], 'path'>[]) {
    if (set && !busy.current) {
      setDraft({ ...extendPathSelection(selection, members), revision: set.revision });
    }
  }

  function toggleMember(path: string, range: boolean) {
    if (set && !busy.current) {
      const index = visibleMembers.findIndex(item => item.path === path);
      const base = range && selection.anchor === null && activePath ? { ...selection, anchor: activePath } : selection;
      setDraft({ ...togglePathSelection(base, visibleMembers, index, range), revision: set.revision });
    }
  }

  useEffect(() => {
    if (embedded) return;
    const origin = focusOrigin(document.activeElement);
    if (!document.querySelector('dialog[open]') && !focusInOverlay()) heading.current?.focus({ preventScroll: true });
    return () => { if (!focusInOverlay()) returnFocus(origin); };
  }, [embedded]);
  const leavesQueue = (kind: ObjectChange, dissolves: boolean) => kind === 'discard' || dissolves || (proposed && (kind === 'approve' || kind === 'move'));
  async function afterChange(kind: ObjectChange, dissolves: boolean) {
    if (kind === 'discard') return (await findNext?.().catch(() => null)) ?? onDiscard ?? onClose;
    if (leavesQueue(kind, dissolves)) return (await findNext?.()) ?? (dissolves ? onClose : noNext ?? onClose);
  }
  function detach(kind: ObjectChange, dissolves: boolean, write: () => Promise<ManageNotice>) {
    if (!settle || !leavesQueue(kind, dissolves)) return false;
    settle(write);
    return true;
  }
  async function afterMemberChange(kind: ObjectChange, dissolves: boolean, paths: ReadonlySet<string>) {
    if (kind === 'discard' && set) {
      if (set.items.every(item => paths.has(item.path))) return (await findNext?.().catch(() => null)) ?? onDiscard ?? onClose;
      if (!activePath || !paths.has(activePath)) return;
      const index = set.items.findIndex(item => item.path === activePath);
      const next = [...set.items.slice(index + 1), ...set.items.slice(0, index)].find(item => !paths.has(item.path));
      return next ? () => openPreview(next.path) : onDiscard ?? onClose;
    }
    if (dissolves) return (await findNext?.()) ?? onClose;
    if (kind !== 'remove' || !set || !activePath || !paths.has(activePath)) return;
    const index = set.items.findIndex(item => item.path === activePath);
    const next = [...set.items.slice(index + 1), ...set.items.slice(0, index)].find(item => !paths.has(item.path));
    return next ? () => openPreview(next.path) : onClose;
  }

  usePointerDrop(footer, () => {
    const payload = drag?.payload;
    if (!payload || !set || locked || busy.current || payload.set.id !== set.id || payload.set.revision !== set.revision) return;
    const route = window.location.hash;
    busy.current = true;
    changeBusy(true); setError('');
    void (async () => {
      try {
        if (beforeWrite && !(await beforeWrite())) return;
        const next = await afterMemberChange('remove', set.members.length - payload.paths.length < 2, new Set(payload.paths));
        if (window.location.hash !== route) return;
        const notice = await removeSetMembers(payload.set, payload.paths, payload.name);
        onManageAction(notice);
        clearSelection();
        if (window.location.hash === route) next?.();
      } catch (reason) { setError(errorMessage(reason)); }
      finally { busy.current = false; changeBusy(false); }
    })();
  });

  function patch(changes: SetPatch, message?: string, revisionOverride?: string) {
    if (!set || locked || busy.current) return;
    const route = window.location.hash;
    void (async () => {
      if (beforeWrite && !(await beforeWrite())) return;
      if (route !== window.location.hash || busy.current) return;
      busy.current = true;
      changeBusy(true); setError('');
      try {
        const next = changes.remove && set.members.length - changes.remove.length < 2 ? await afterChange('remove', true) : null;
        if (route !== window.location.hash) return;
        const result = await api.patchSet(set.id, changes, revisionOverride ?? set.revision);
        onManageAction({ message: result.item ? message ?? t.assets.sets.updated(set.title) : t.assets.sets.dissolved(set.title), undoable: result.revision !== set.revision });
        if (!result.item && route === window.location.hash) next?.();
      } finally { busy.current = false; changeBusy(false); }
    })().catch(reason => setError(errorMessage(reason)));
  }

  function handleKeys(event: KeyboardEvent<HTMLDivElement>) {
    if (event.defaultPrevented || event.nativeEvent.isComposing || !embedded && (event.target as HTMLElement).closest('dialog')) return;
    if (!embedded && event.key === ' ' && !event.repeat && !event.altKey && !event.ctrlKey && !event.metaKey && cover && !working &&
        !(event.target as HTMLElement).closest('button, a, input, textarea, select, summary, [contenteditable]')) {
      event.preventDefault();
      markSharedMediaOrigin(event.currentTarget.querySelector('.set-cover'), cover.path, 'drawer');
      openPreview(cover.path);
    }
    if (event.key === 'Escape' && !working && (selecting || !embedded)) {
      event.preventDefault();
      if (selecting) clearSelection(); else onClose();
    }
  }

  return <div ref={layout} className="set-drawer-layout" tabIndex={-1} onKeyDown={handleKeys} aria-busy={working || undefined}
    onContextMenu={event => {
      const target = event.target;
      if (!set || event.defaultPrevented || !(target instanceof Element) || !event.currentTarget.contains(target) ||
          shouldUseNativeContextMenu(target) || target.closest('button, a, input, select, textarea, label, .set-edit, .set-similar, [role="menu"]')) return;
      event.preventDefault();
      const selected = selecting && target.closest('.set-roles, .set-drawer-footer') ? selection.paths.values().next().value : null;
      openMenu({ x: event.clientX, y: event.clientY, trigger: heading.current ?? event.currentTarget }, selected);
    }}>
      <div className="set-drawer-top">
      <div tabIndex={-1} ref={heading} onKeyDown={set ? event => {
        if (event.target !== event.currentTarget) return;
        if (!selecting && isFileCopyShortcut(event.nativeEvent)) {
          event.preventDefault(); void copySetFiles(set.id); return;
        }
        cardContext((x, y, trigger) => openMenu({ x, y, trigger })).onContextKeyDown(event);
      } : undefined}>{embedded ? <h3>{set ? <InlineName target={{ kind: 'set', id: set.id }} name={set.title} revision={set.revision}
        writable={!locked} beforeWrite={beforeWrite} onNotice={onManageAction} onBusy={changeBusy} /> : t.assets.shared.assetSet}</h3>
        : <PanelHeading kicker={t.assets.shared.assetSet} onClose={working ? undefined : onClose}>{set ? <InlineName target={{ kind: 'set', id: set.id }}
          name={set.title} revision={set.revision} writable={!locked} beforeWrite={beforeWrite} onNotice={onManageAction} onBusy={changeBusy} />
          : t.assets.shared.assetSet}</PanelHeading>}</div>
      {!set ? fallback : <>
        <div className="set-drawer-overview">
          {cover && <button className="set-cover" type="button" disabled={!!blocked} data-shared-media={cover.path} data-shared-role="drawer" aria-label={t.assets.sets.viewCover(cover.name)}
            onPointerDown={event => { if (event.button === 0 && meta) void prepareFileDetail(cover.path, meta.repo_root, undefined, true, cover); }}
            onContextMenu={event => {
              if (shouldUseNativeContextMenu(event.target)) return;
              event.preventDefault();
              openMenu({ x: event.clientX, y: event.clientY, trigger: event.currentTarget }, cover.path);
            }}
            onKeyDown={event => {
              if (!selecting && isFileCopyShortcut(event.nativeEvent)) { event.preventDefault(); void copyFiles([cover.path]); }
            }}
            onClick={event => { if (!embedded) markSharedMediaOrigin(event.currentTarget, cover.path, 'drawer'); openPreview(cover.path); }}>
            <SetThumb item={cover} kind={cover.kind} width={640} eager /><span><Expand size={14} aria-hidden="true" />{t.assets.sets.cover}</span></button>}
          <div>
            <p className="set-drawer-meta"><Layers3 size={16} aria-hidden="true" />{set.missing.length
              ? t.assets.sets.missingCounts(set.items.length, set.missing.length) : t.assets.sets.memberCount(set.members.length)}
              <StatusDot label={proposed ? t.assets.sets.pendingApproval : t.assets.sets.approved} tone={proposed ? 'warm' : 'good'} /></p>
            <SetIdentity set={set} categories={categories} />
          </div>
        </div>
        <div className="set-group-actions"><ObjectActions target={{ kind: 'set', set }} revision={set.revision} writable={writable} onNotice={onManageAction}
          onBusy={changeBusy} blocked={blocked} shortcuts={!moveShortcutBlocked && !selecting} beforeWrite={beforeWrite} beforeChange={afterChange} detach={detach} /></div>
        <AccessNote meta={meta} />
        {error && <p className="review-warning" role="alert">{error}</p>}
        <SlidingSelection look="underline" className="set-drawer-tabs" role="tablist" aria-label={t.assets.sets.assetSetContents}>
          <button type="button" role="tab" aria-selected={section === 'members'} tabIndex={section === 'members' ? 0 : -1} onClick={() => setSection('members')}>{t.assets.sets.setMembers}</button>
          <button type="button" role="tab" aria-selected={section === 'manage'} tabIndex={section === 'manage' ? 0 : -1} onClick={() => { clearSelection(); setSection('manage'); }}>{t.assets.sets.manageAssetSet}</button>
        </SlidingSelection>
        {section === 'members' && <div className="set-member-tools">
          <label className="gallery-field"><span className="visually-hidden">{t.assets.sets.searchSetMembers}</span>
            <input type="search" placeholder={t.assets.sets.searchSetMembers} value={term} onChange={event => setTerm(event.target.value)} /></label>
          {roles.length > 1 && <SlidingSelection look="chip" className="set-role-tabs" role="tablist" aria-label={t.assets.sets.viewMembersByRole}>
            <button type="button" role="tab" aria-selected={filteredRole === null} tabIndex={filteredRole === null ? 0 : -1} onClick={() => setRoleTab(null)}>{t.assets.sets.allCount(set.items.length)}</button>
            {roles.map(group => <button key={group.role} type="button" role="tab" aria-selected={filteredRole === group.role} tabIndex={filteredRole === group.role ? 0 : -1}
              onClick={() => setRoleTab(group.role)}>{labels.get(group.role) ?? group.role} {group.members.length}</button>)}
          </SlidingSelection>}
        </div>}
      </>}
      </div>
      {set && <>
        <div className="set-members-scroll" ref={list}>
        {section === 'members' ? <>
        <div className="set-roles" ref={roleGrid} aria-label={t.assets.sets.setMembers} data-selecting={selecting || undefined}
          onPointerDownCapture={(event: PointerEvent<HTMLDivElement>) => {
            if (event.button !== 0 || selecting || !meta || !set) return;
            const row = (event.target as Element).closest<HTMLElement>('.set-member');
            const link = (event.target as Element).closest<HTMLAnchorElement>('a[href]');
            if (!row || !link) return;
            const member = set.items.find(item => item.path === row.dataset.flip);
            if (member) void prepareFileDetail(member.path, meta.repo_root, undefined, false, member);
          }}>
          {visibleMembers.length ? <div className="set-role-head">
            <h3>{t.assets.sets.selectableCount(visibleMembers.length)}</h3><Button className="quiet set-quick-select" disabled={working}
              onClick={() => selectMembers(visibleMembers)}>{t.assets.sets.selectAllCurrentResults}</Button>
          </div> : <p className="muted">{t.assets.sets.noMatchingSetMembersFound}</p>}
          {visibleRoles.map(({ role, members }) => <section key={role} className="set-role">
            <div className="set-role-head">
              <h3>{labels.get(role) ?? role} <small>{number.format(members.length)}</small></h3>
              <Button className="quiet set-quick-select" disabled={working}
                aria-label={t.assets.sets.selectRole(labels.get(role) ?? role)} onClick={() => selectMembers(members)}>{t.assets.sets.selectThisGroup}</Button>
            </div>
            <MemberList>{members.map(item => <SetMemberCard key={item.path} item={item} caption={captions.get(item.path)!} href={memberUrl(item.path)} selecting={selecting}
              picked={selection.paths.has(item.path)} disabled={!!blocked} toggle={range => toggleMember(item.path, range)} preview={() => openPreview(item.path)}
              drag={locked ? undefined : { dragging: !!drag?.payload.paths.includes(item.path), start: event => startDrag(event, () => {
                const paths = draggedMemberPaths(item.path, set.items, selection.paths);
                return { payload: { set, paths, name: item.name }, count: paths.length,
                  preview: <div className="member-drag-preview"><SetThumb item={item} kind={item.kind} /><strong>{item.name}</strong></div> };
              }) }}
              onFollow={event => {
                if (!embedded || event.button || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
                event.preventDefault();
                if (!blocked) openPreview(item.path);
              }}
              open={location => openMenu(location, item.path)} />)}</MemberList>
          </section>)}
        </div>
        <SimilarMembers id={set.id} locked={locked} writable={writable} writeReason={!working ? writeReason : undefined}
          onNotice={onManageAction} beforeWrite={beforeWrite}
          onAdd={(paths, similarRevision) => patch({ add: paths }, t.assets.sets.addedCount(paths.length), similarRevision)} />
        </> : <section className="set-edit" aria-label={t.assets.sets.manageAssetSet}>
          {(set.reason || set.confidence !== null) && <div className="set-reason">
            <h3>{t.assets.sets.proposalRationale}</h3>{set.reason && <p>{set.reason}</p>}
            <small>{t.assets.sets.proposalMeta(set.by, set.confidence)}</small>
          </div>}
          <h3>{t.assets.sets.manageMembers}</h3>
          <MemberList className="set-edit-list">{set.items.map(item => <li key={item.path} data-flip={item.path}>
            <span title={item.name} data-file-path={item.path}>{item.name}</span>
            <div className="suggestion-actions">
              <select aria-label={t.assets.sets.roleOf(item.name)} value={set.roles[item.path] ?? ''} disabled={locked}
                onChange={event => patch({ roles: { [item.path]: event.target.value || null } })}>
                <option value="">{t.assets.sets.automaticRole(!set.roles[item.path], labels.get(item.role) ?? item.role)}</option>
                {set.roles[item.path] && !labels.has(set.roles[item.path]) && <option disabled value={set.roles[item.path]}>{t.assets.sets.disabledRole(set.roles[item.path])}</option>}
                {Array.from(labels, ([role, label]) => <option key={role} value={role}>{label}</option>)}
              </select>
              {!working && writeReason && <small>{writeReason}</small>}
              {item.path === set.cover_path && <span className="set-cover-label"><Check size={14} aria-hidden="true" />{t.assets.sets.setCover}</span>}
            </div>
          </li>)}</MemberList>
          {set.missing.length > 0 && <ul className="set-missing-list">{set.missing.map(path => <li key={path}>
            <code data-copy-path={path}>{path}</code>{t.assets.sets.fileMissing}<Button className="quiet" disabled={locked} onClick={() => patch({ remove: [path] })}>{t.assets.sets.remove}</Button>
            {!working && writeReason && <small>{writeReason}</small>}
          </li>)}</ul>}
        </section>}
        </div>
        {activeMenu?.path === null && <ObjectActions key={activeMenu.serial} target={{ kind: 'set', set }}
          revision={set.revision} location={activeMenu.location} writable={writable} onMenuDone={() => setMenu(null)}
          onNotice={onManageAction} onBusy={changeBusy} blocked={blocked} beforeWrite={beforeWrite} beforeChange={afterChange} detach={detach} />}
        {activeMenu && menuItem && <ObjectActions key={activeMenu.serial} target={selection.paths.has(menuItem.path)
          ? { kind: 'selection', parent: set, items: set.items.filter(item => selection.paths.has(item.path)) }
          : { kind: 'asset', item: menuItem }} revision={set.revision} location={activeMenu.location} writable={writable}
          onMenuDone={() => setMenu(null)}
          onBusy={changeBusy} blocked={blocked} onNotice={onManageAction} beforeWrite={beforeWrite}
          beforeChange={(kind, dissolves) => afterMemberChange(kind, dissolves, selection.paths.has(menuItem.path) ? selection.paths : new Set([menuItem.path]))}
          onChanged={clearSelection} onReview={embedded && activePath === menuItem.path ? undefined : () => openPreview(menuItem.path)} />}
        {section === 'members' && <div className="set-drawer-footer" ref={footer} data-pointer-zone="" data-pointer-drop={drag ? 'remove' : undefined}>
          {drag && <div className="set-member-drop" role="status"><span data-pointer-feedback><Ungroup size={16} aria-hidden="true" />{t.shared.objectActions.dropRemoveFromSet}</span></div>}
          <section className="selection-bar" aria-label={t.assets.sets.selectSetMembersInBulk} aria-hidden={!!drag || undefined}>
            <div className="selection-actions">
              <strong role="status">{selecting ? t.assets.selection.selectedCount(selection.paths.size) : t.assets.sets.noAssetsSelected}</strong>
              {selecting && <>
                <ObjectActions target={{ kind: 'selection', parent: set, items: set.items.filter(item => selection.paths.has(item.path)) }}
                  revision={set.revision} writable={writable} onBusy={changeBusy} blocked={blocked}
                  shortcuts={!moveShortcutBlocked} onNotice={onManageAction} beforeWrite={beforeWrite}
                  beforeChange={(kind, dissolves) => afterMemberChange(kind, dissolves, selection.paths)} onChanged={clearSelection} />
                <Button className="quiet" aria-keyshortcuts="Escape" disabled={working} onClick={clearSelection}>{t.assets.shared.clear}</Button>
              </>}
            </div>
          </section>
        </div>}
      </>}
      <PointerDragOverlay drag={drag} ghost={ghost} className="gallery-feature" />
    </div>;
}

function MemberList({ children, className }: { children: ReactNode; className?: string }) {
  const list = useRef<HTMLUListElement>(null);
  useReflow(list, ':scope > li');
  return <ul ref={list} className={className}>{children}</ul>;
}

function SimilarMembers({ id, locked, writable, writeReason, onAdd, onNotice, beforeWrite }: { id: string; locked: boolean; writable: boolean; writeReason?: string;
  onAdd: (paths: string[], revision: string) => void; onNotice: (notice: ManageNotice) => void; beforeWrite?: () => Promise<boolean> }) {
  const { resource, retry } = useRead('setSimilar', [id, 24]);
  const [menu, setMenu] = useState<{ item: AssetItem; location: ActionLocation; serial: number; revision: string } | null>(null);
  const serial = useRef(0);
  const latest = resource.state === 'ready' ? resource.data : null;
  const pending = !!latest && !latest.ready;
  const held = useRef<SetSimilar | null>(null);
  if (latest && (!held.current || latest.ready || latest.revision !== held.current.revision)) held.current = latest;
  useEffect(() => {
    if (!pending) return;
    const timer = window.setInterval(retry, 2000);
    return () => window.clearInterval(timer);
  }, [pending, retry]);

  const similar = held.current;
  const items = similar ? similar.items : [];
  if (!items.length && !pending && resource.state !== 'error') return null;
  return <section className="set-similar" aria-label={t.assets.sets.mayAlsoBelongInThisSet}>
    {items.length > 0 && similar && <>
      <div className="set-role-head"><h3>{t.assets.sets.mayAlsoBelongInThisSet}</h3>
        <Button disabled={locked} onClick={() => onAdd(items.map(item => item.path), similar.revision)}>{t.assets.sets.addAll}</Button>
        {writeReason && <small>{writeReason}</small>}
      </div>
      <ul>{items.map(item => <li key={item.path} tabIndex={-1} onContextMenu={event => {
        if (event.target instanceof Element && event.target.closest('button, input, select, textarea')) return;
        cardContext((x, y, trigger) => setMenu({ item, location: { x, y, trigger }, serial: ++serial.current, revision: similar.revision })).onContextMenu(event);
      }}>
        <SetThumb item={item} kind={item.kind} />
        <span className="set-similar-name" title={item.name}>{item.name}
          {item.source === 'same_folder'
            ? <small className="set-similar-folder" title={t.assets.sets.sameSubjectFolder(item.match)}>{t.assets.sets.sameFolder}</small>
            : <small title={item.match}>{t.assets.sets.similarTo(item.match.split('/').at(-1) ?? '')}</small>}
        </span>
        <div>
          <Button disabled={locked} aria-label={t.assets.sets.addNamed(item.name)} onClick={() => onAdd([item.path], similar.revision)}>{t.assets.sets.add}</Button>
          {writeReason && <small>{writeReason}</small>}
        </div>
      </li>)}</ul>
      {menu?.revision === similar.revision && items.some(item => item.path === menu.item.path) && <ObjectActions key={menu.serial}
        target={{ kind: 'asset', item: menu.item }} revision={menu.revision} location={menu.location} writable={writable}
        blocked={locked ? writeReason ?? t.assets.sets.waitForTheCurrentOperationToFinish : undefined}
        onMenuDone={() => setMenu(null)} onNotice={onNotice} beforeWrite={beforeWrite} />}
    </>}
    {resource.state === 'error' && <Failure error={resource.error} retry={retry} />}
    {pending && <p className="muted" role="status">{t.assets.sets.comparingImages}</p>}
  </section>;
}

