import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent, PointerEvent, ReactNode, Ref } from 'react';
import { Check, Expand, Layers3, ShoppingBasket } from 'lucide-react';
import type { SetDetail, SetPatch, SetRole, SetSimilar } from '@contract';
import { api } from '../../api';
import { errorMessage, useMeta, useRead } from '../../api/hooks';
import { useSwitchMotion } from '../../design/motion';
import { focusInOverlay } from '../../design/outsideDismiss';
import { Button, Panel, PanelHeading, Skeleton, StatusDot } from '../../design/ui';
import { AccessNote, accessIssue } from '../../shared/AccessNote';
import { indexRoles, memberCaptions, membersByRole } from '../../shared/assetSets';
import { number } from '../../shared/format';
import { useReflow } from '../../shared/listMotion';
import { SetIdentity } from '../../shared/SetIdentity';
import { SetThumb } from '../../shared/SetThumb';
import { markSharedMediaOrigin } from '../../shared/sharedMediaTransition';
import { basketCount } from '../../shared/objectBasket';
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

const percent = new Intl.NumberFormat('zh-TW', { style: 'percent', maximumFractionDigits: 1 });

export function SetDrawer(props: SetReviewPanelProps) {
  const { id, embedded } = props;
  const { resource, retry } = useRead('set', [id]);
  const set = resource.state === 'ready' ? resource.data : null;
  const layout = useRef<HTMLDivElement>(null);
  useSwitchMotion(layout, set?.id);
  const content = <SetDrawerContent key={set?.id ?? id} {...props} set={set} layout={set ? layout : undefined}
    fallback={resource.state === 'error' ? <Failure error={resource.error} retry={retry} /> : <Skeleton variant="detail" label="讀取素材組…" />} />;
  return embedded ? <section className="gallery-feature set-drawer set-drawer-embedded" aria-label="素材組管理">{content}</section>
    : <Panel label="素材組審閱" className="asset-review set-drawer">{content}</Panel>;
}

function SetDrawerContent({ writable, moveShortcutBlocked, blockedReason, categories, activePath, memberUrl, onClose, openPreview, findNext, noNext,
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
  const [error, setError] = useState('');
  const [draft, setDraft] = useState<(PathSelection & { revision: string }) | null>(null);
  const [memberMenu, setMemberMenu] = useState<{ path: string; location: ActionLocation; serial: number; revision: string } | null>(null);
  const serial = useRef(0);
  const [roleTab, setRoleTab] = useState<SetRole | null>(null);
  const [term, setTerm] = useState('');
  const [section, setSection] = useState<'members' | 'manage'>('members');
  const proposed = set?.state === 'proposed';
  const blocked = working ? '請等目前的操作完成。' : blockedReason;
  const locked = !writable || !!blocked;
  const writeReason = !writable ? accessIssue(meta) ?? '圖錄無法寫入' : blocked;
  const roles = useMemo(() => set ? membersByRole(set.items, labels) : [], [set?.items, labels]);
  const captions = useMemo(() => set ? memberCaptions(set.items, labels) : new Map<string, string>(), [set?.items, labels]);
  const needle = term.trim().toLocaleLowerCase();
  const matchingRoles = useMemo(() => needle ? roles.flatMap(group => {
    const members = group.members.filter(item => item.name.toLocaleLowerCase().includes(needle) ||
      captions.get(item.path)?.toLocaleLowerCase().includes(needle));
    return members.length ? [{ ...group, members }] : [];
  }) : roles, [roles, captions, needle]);
  const filteredRole = roles.some(group => group.role === roleTab) ? roleTab : null;
  useSwitchMotion(list, section, Number(section === 'manage'));
  useSwitchMotion(roleGrid, filteredRole, filteredRole === null ? 0 : roles.findIndex(group => group.role === filteredRole) + 1);
  const visibleRoles = filteredRole === null ? matchingRoles : matchingRoles.filter(group => group.role === filteredRole);
  const visibleMembers = visibleRoles.flatMap(group => group.members);
  const cover = set?.items.find(item => item.path === set.cover_path) ?? set?.items[0];
  const selection = draft && draft.revision === set?.revision ? draft : emptyPathSelection;
  const selecting = selection.paths.size > 0;
  useVisit(set && !embedded ? { kind: 'set', id: set.id, title: set.title, thumb: cover?.kind === 'image' ? cover.path : undefined, mtime: cover?.mtime } : null);
  useCommandSection(!set ? null : {
    title: '素材組',
    shortcuts: [
      ...embedded ? [] : [{ keys: ['Space'], label: '審閱聚焦的成員或封面' }],
      { keys: ['Shift+Space'], label: '連續勾選成員' },
      ...writable && !selecting ? [{ keys: ['M'], label: '把聚焦的成員移到類別' }] : [],
      ...selecting ? [{ keys: ['Esc'], label: '清除勾選' }] : embedded ? [] : [{ keys: ['Esc'], label: '關閉素材組' }],
    ],
  }, sectionLevel.panel, heading);
  const menuItem = memberMenu?.revision === set?.revision ? set?.items.find(item => item.path === memberMenu?.path) : null;
  useLayoutEffect(() => { setMemberMenu(null); }, [draft, section, set?.revision]);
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
      setDraft({ ...togglePathSelection(selection, visibleMembers, index, range), revision: set.revision });
    }
  }

  useEffect(() => {
    if (embedded) return;
    const origin = document.activeElement;
    if (!document.querySelector('dialog[open]') && !focusInOverlay()) heading.current?.focus({ preventScroll: true });
    return () => { if (origin instanceof HTMLElement && origin.isConnected && !focusInOverlay()) origin.focus({ preventScroll: true }); };
  }, [embedded]);
  const leavesQueue = (kind: ObjectChange, dissolves: boolean) => dissolves || (proposed && (kind === 'approve' || kind === 'move'));
  async function afterChange(kind: ObjectChange, dissolves: boolean) {
    if (leavesQueue(kind, dissolves)) return (await findNext?.()) ?? (dissolves ? onClose : noNext ?? onClose);
  }
  function detach(kind: ObjectChange, dissolves: boolean, write: () => Promise<ManageNotice>) {
    if (!settle || !leavesQueue(kind, dissolves)) return false;
    settle(write);
    return true;
  }
  async function afterMemberChange(kind: ObjectChange, dissolves: boolean, paths: ReadonlySet<string>) {
    if (dissolves) return (await findNext?.()) ?? onClose;
    if (kind !== 'remove' || !set || !activePath || !paths.has(activePath)) return;
    const index = set.items.findIndex(item => item.path === activePath);
    const next = [...set.items.slice(index + 1), ...set.items.slice(0, index)].find(item => !paths.has(item.path));
    return next ? () => openPreview(next.path) : onClose;
  }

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
        onManageAction({ message: result.item ? message ?? `已更新素材組「${set.title}」` : `已解散素材組「${set.title}」`, undoable: result.revision !== set.revision });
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

  return <div ref={layout} className="set-drawer-layout" tabIndex={-1} onKeyDown={handleKeys} aria-busy={working || undefined}>
      <div className="set-drawer-top">
      <div tabIndex={-1} ref={heading}>{embedded ? <h3>{set?.title ?? '素材組'}</h3>
        : <PanelHeading kicker="素材組" onClose={working ? undefined : onClose}>{set?.title ?? '素材組'}</PanelHeading>}</div>
      {!set ? fallback : <>
        <div className="set-drawer-overview">
          {cover && <button className="set-cover" type="button" disabled={!!blocked} data-shared-media={cover.path} data-shared-role="drawer" aria-label={`檢視封面：${cover.name}`}
            onPointerDown={event => { if (event.button === 0 && meta) void prepareFileDetail(cover.path, meta.repo_root, undefined, true, cover); }}
            onClick={event => { if (!embedded) markSharedMediaOrigin(event.currentTarget, cover.path, 'drawer'); openPreview(cover.path); }}>
            <SetThumb item={cover} kind={cover.kind} width={640} eager /><span><Expand size={14} aria-hidden="true" />封面</span></button>}
          <div>
            <p className="set-drawer-meta"><Layers3 size={16} aria-hidden="true" />{set.missing.length
              ? `${number.format(set.items.length)} 件 · ${number.format(set.missing.length)} 件缺檔` : `${number.format(set.members.length)} 件素材`}
              <StatusDot label={proposed ? '待核准' : '已核准'} tone={proposed ? 'warm' : 'good'} />
              {basketCount(set.items) > 0 && <span className="object-basket-count"><ShoppingBasket size={14} aria-hidden="true" />清理籃 {number.format(basketCount(set.items))} 件</span>}</p>
            <SetIdentity set={set} categories={categories} />
          </div>
        </div>
        <div className="set-group-actions"><ObjectActions target={{ kind: 'set', set }} revision={set.revision} writable={writable} onNotice={onManageAction}
          onBusy={changeBusy} blocked={blocked} shortcuts={!moveShortcutBlocked && !selecting} beforeWrite={beforeWrite} beforeChange={afterChange} detach={detach} /></div>
        <AccessNote meta={meta} className="review-access" />
        {error && <p className="review-warning" role="alert">{error}</p>}
        <SlidingSelection look="underline" className="set-drawer-tabs" role="tablist" aria-label="素材組內容">
          <button type="button" role="tab" aria-selected={section === 'members'} tabIndex={section === 'members' ? 0 : -1} onClick={() => setSection('members')}>組內素材</button>
          <button type="button" role="tab" aria-selected={section === 'manage'} tabIndex={section === 'manage' ? 0 : -1} onClick={() => { clearSelection(); setSection('manage'); }}>管理素材組</button>
        </SlidingSelection>
        {section === 'members' && <div className="set-member-tools">
          <label className="gallery-field"><span className="visually-hidden">搜尋組內素材</span>
            <input type="search" placeholder="搜尋組內素材" value={term} onChange={event => setTerm(event.target.value)} /></label>
          {roles.length > 1 && <SlidingSelection look="chip" className="set-role-tabs" role="tablist" aria-label="按角色檢視成員">
            <button type="button" role="tab" aria-selected={filteredRole === null} tabIndex={filteredRole === null ? 0 : -1} onClick={() => setRoleTab(null)}>全部 {set.items.length}</button>
            {roles.map(group => <button key={group.role} type="button" role="tab" aria-selected={filteredRole === group.role} tabIndex={filteredRole === group.role ? 0 : -1}
              onClick={() => setRoleTab(group.role)}>{labels.get(group.role) ?? group.role} {group.members.length}</button>)}
          </SlidingSelection>}
        </div>}
      </>}
      </div>
      {set && <>
        <div className="set-members-scroll" ref={list}>
        {section === 'members' ? <>
        <div className="set-roles" ref={roleGrid} aria-label="組內素材" data-selecting={selecting || undefined}
          onPointerDownCapture={(event: PointerEvent<HTMLDivElement>) => {
            if (event.button !== 0 || selecting || !meta || !set) return;
            const row = (event.target as Element).closest<HTMLElement>('.set-member');
            const link = (event.target as Element).closest<HTMLAnchorElement>('a[href]');
            if (!row || !link) return;
            const member = set.items.find(item => item.path === row.dataset.flip);
            if (member) void prepareFileDetail(member.path, meta.repo_root, undefined, false, member);
          }}>
          {visibleMembers.length ? <div className="set-role-head">
            <h3>{number.format(visibleMembers.length)} 件可選</h3><Button className="quiet set-quick-select" disabled={working}
              onClick={() => selectMembers(visibleMembers)}>全選目前結果</Button>
          </div> : <p className="muted">找不到符合的組內素材。</p>}
          {visibleRoles.map(({ role, members }) => <section key={role} className="set-role">
            <div className="set-role-head">
              <h3>{labels.get(role) ?? role} <small>{number.format(members.length)}</small></h3>
              <Button className="quiet set-quick-select" disabled={working}
                aria-label={`選這類：${labels.get(role) ?? role}`} onClick={() => selectMembers(members)}>選這類</Button>
            </div>
            <MemberList>{members.map(item => <SetMemberCard key={item.path} item={item} caption={captions.get(item.path)!} href={memberUrl(item.path)} selecting={selecting}
              picked={selection.paths.has(item.path)} disabled={!!blocked} toggle={range => toggleMember(item.path, range)} preview={() => openPreview(item.path)}
              onFollow={event => {
                if (!embedded || event.button || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
                event.preventDefault();
                if (!blocked && item.path !== activePath) openPreview(item.path);
              }}
              open={location => setMemberMenu({ path: item.path, location, serial: ++serial.current, revision: set.revision })} />)}</MemberList>
          </section>)}
        </div>
        <SimilarMembers id={set.id} locked={locked} writeReason={!working ? writeReason : undefined}
          onAdd={(paths, similarRevision) => patch({ add: paths }, `已加入 ${number.format(paths.length)} 件素材`, similarRevision)} />
        </> : <section className="set-edit" aria-label="管理素材組">
          {(set.reason || set.confidence !== null) && <div className="set-reason">
            <h3>提案依據</h3>{set.reason && <p>{set.reason}</p>}
            <small>{set.by}{set.confidence !== null ? ` · 信心 ${percent.format(set.confidence)}` : ''}</small>
          </div>}
          <h3>管理成員</h3>
          <MemberList className="set-edit-list">{set.items.map(item => <li key={item.path} data-flip={item.path}>
            <span title={item.path}>{item.name}</span>
            <div className="suggestion-actions">
              <select aria-label={`${item.name} 的角色`} value={set.roles[item.path] ?? ''} disabled={locked}
                onChange={event => patch({ roles: { [item.path]: event.target.value || null } })}>
                <option value="">自動判斷{set.roles[item.path] ? '' : ` · ${labels.get(item.role) ?? item.role}`}</option>
                {set.roles[item.path] && !labels.has(set.roles[item.path]) && <option disabled value={set.roles[item.path]}>未啟用：{set.roles[item.path]}</option>}
                {Array.from(labels, ([role, label]) => <option key={role} value={role}>{label}</option>)}
              </select>
              {!working && writeReason && <small>{writeReason}</small>}
              {item.path === set.cover_path && <span className="set-cover-label"><Check size={14} aria-hidden="true" />組封面</span>}
            </div>
          </li>)}</MemberList>
          {set.missing.length > 0 && <ul className="set-missing-list">{set.missing.map(path => <li key={path}>
            <code>{path}</code> · 檔案不存在 <Button className="quiet" disabled={locked} onClick={() => patch({ remove: [path] })}>移出</Button>
            {!working && writeReason && <small>{writeReason}</small>}
          </li>)}</ul>}
        </section>}
        </div>
        {memberMenu && menuItem && <ObjectActions key={memberMenu.serial} target={selection.paths.has(menuItem.path)
          ? { kind: 'selection', parent: set, items: set.items.filter(item => selection.paths.has(item.path)) }
          : { kind: 'asset', item: menuItem }} revision={set.revision} location={memberMenu.location} writable={writable}
          onMenuDone={() => setMemberMenu(null)}
          onBusy={changeBusy} blocked={blocked} onNotice={onManageAction} beforeWrite={beforeWrite}
          beforeChange={(kind, dissolves) => afterMemberChange(kind, dissolves, selection.paths.has(menuItem.path) ? selection.paths : new Set([menuItem.path]))}
          onChanged={clearSelection} onReview={() => openPreview(menuItem.path)} />}
        {section === 'members' && <div className="set-drawer-footer" ref={footer}>
          <section className="selection-bar" aria-label="批次選取組內素材">
            <div className="selection-actions">
              <strong role="status">{selecting ? `已選 ${number.format(selection.paths.size)} 件` : '尚未選取素材'}</strong>
              {selecting && <>
                <ObjectActions target={{ kind: 'selection', parent: set, items: set.items.filter(item => selection.paths.has(item.path)) }}
                  revision={set.revision} writable={writable} onBusy={changeBusy} blocked={blocked}
                  shortcuts={!moveShortcutBlocked} onNotice={onManageAction} beforeWrite={beforeWrite}
                  beforeChange={(kind, dissolves) => afterMemberChange(kind, dissolves, selection.paths)} onChanged={clearSelection} />
                <Button className="quiet" aria-keyshortcuts="Escape" disabled={working} onClick={clearSelection}>清除</Button>
              </>}
            </div>
          </section>
        </div>}
      </>}
    </div>;
}

function MemberList({ children, className }: { children: ReactNode; className?: string }) {
  const list = useRef<HTMLUListElement>(null);
  useReflow(list, ':scope > li');
  return <ul ref={list} className={className}>{children}</ul>;
}

function SimilarMembers({ id, locked, writeReason, onAdd }: { id: string; locked: boolean; writeReason?: string; onAdd: (paths: string[], revision: string) => void }) {
  const { resource, retry } = useRead('setSimilar', [id, 24]);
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
  if (!items.length && !pending) return null;
  return <section className="set-similar" aria-label={items.length ? '可能也屬於這一組' : undefined}>
    {items.length > 0 && similar && <>
      <div className="set-role-head"><h3>可能也屬於這一組</h3>
        <Button disabled={locked} onClick={() => onAdd(items.map(item => item.path), similar.revision)}>全部加入</Button>
        {writeReason && <small>{writeReason}</small>}
      </div>
      <ul>{items.map(item => <li key={item.path}>
        <SetThumb item={item} kind={item.kind} />
        <span className="set-similar-name" title={item.path}>{item.name}
          {item.source === 'same_folder'
            ? <small className="set-similar-folder" title={`與組內成員位於同一主題資料夾：${item.match}`}>同資料夾</small>
            : <small title={item.match}>像：{item.match.split('/').at(-1)}</small>}
        </span>
        <div>
          <Button disabled={locked} aria-label={`加入 ${item.name}`} onClick={() => onAdd([item.path], similar.revision)}>加入</Button>
          {writeReason && <small>{writeReason}</small>}
        </div>
      </li>)}</ul>
    </>}
    {pending && <p className="muted" role="status">正在比對圖片…</p>}
  </section>;
}

