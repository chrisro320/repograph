import { useEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { Check, ChevronDown, Expand, Layers3, ShoppingBasket } from 'lucide-react';
import type { AssetMetaPatch, BulkAssetResult, ReviewField, SetDetail, SetPatch, SetRole, TaxNode } from '@contract';
import { api } from '../../api';
import { errorMessage, useRead } from '../../api/hooks';
import { Button, Dialog, Loading, Panel, PanelHeading, StatusDot } from '../../design/ui';
import { memberCaptions, membersByRole, roleLabels, roleOrder } from '../../shared/assetSets';
import { number } from '../../shared/format';
import { SetIdentity } from '../../shared/SetIdentity';
import { SetThumb } from '../../shared/SetThumb';
import { categoryPath } from '../../shared/taxonomy';
import { UNCATEGORIZED } from '../../shared/taxonomy';
import type { ManageNotice } from '../../shared/manageNotice';
import { isMoveShortcut } from '../../shared/shortcuts';
import type { CategoryIndex } from '../../shared/taxonomy';
import { TreePicker } from '../../shared/TreePicker';
import { Failure } from '../../shared/ui';
import { emptyPathSelection, extendPathSelection, togglePathSelection } from './gallerySelection';
import type { PathSelection } from './gallerySelection';
import { SelectionOutcome } from './SelectionBar';
import { SetMemberCard } from './SetPlate';

const percent = new Intl.NumberFormat('zh-TW', { style: 'percent', maximumFractionDigits: 1 });

type Props = {
  id: string; writable: boolean; taxonomyEditable?: boolean; moveShortcutBlocked?: boolean;
  nodes: TaxNode[]; categories: CategoryIndex; maxLeaf: number | null; taxonomyReady: boolean;
  openPreview: (path: string) => void;
  reviewFields: ReviewField[]; memberUrl: (path: string) => string; onClose: () => void; findNext?: () => Promise<(() => void) | null>;
  onManageAction?: (notice: ManageNotice) => void;
};

export function SetDrawer({ id, writable, taxonomyEditable, moveShortcutBlocked, nodes, categories, maxLeaf, taxonomyReady, reviewFields, memberUrl, onClose, openPreview, findNext, onManageAction }: Props) {
  const { resource, retry } = useRead('set', [id]);
  const set = resource.state === 'ready' ? resource.data : null;
  const [working, setWorking] = useState(false);
  const busy = useRef(false);
  const heading = useRef<HTMLDivElement>(null);
  const footer = useRef<HTMLDivElement>(null);
  const [error, setError] = useState<{ message: string; batch: boolean } | null>(null);
  const [decision, setDecision] = useState<{ remove: string[]; batch: boolean } | 'dissolve' | null>(null);
  const [draft, setDraft] = useState<(PathSelection & { revision: string }) | null>(null);
  const [receipt, setReceipt] = useState<BulkAssetResult | string | null>(null);
  const [moveOpenSignal, setMoveOpenSignal] = useState(0);
  const [memberMoveSignal, setMemberMoveSignal] = useState(0);
  const [roleTab, setRoleTab] = useState<SetRole | 'all'>('all');
  const proposed = set?.state === 'proposed';
  const locked = !writable || working;
  const roles = set ? membersByRole(set.items) : [];
  const captions = useMemo(() => memberCaptions(set?.items ?? []), [set?.items]);
  const ordered = roles.flatMap(group => group.members);
  const visibleRoles = roleTab === 'all' || !roles.some(group => group.role === roleTab) ? roles : roles.filter(group => group.role === roleTab);
  const cover = set?.items.find(item => item.path === set.cover_path) ?? set?.items[0];
  const selection = draft && draft.revision === set?.revision ? draft : emptyPathSelection;
  const selecting = selection.paths.size > 0;

  function clearSelection() {
    if (document.activeElement === document.body || footer.current?.contains(document.activeElement)) {
      heading.current?.focus({ preventScroll: true });
    }
    setDraft(null);
  }

  function selectMembers(members: readonly Pick<SetDetail['items'][number], 'path'>[]) {
    if (set && !busy.current) {
      if (!selecting) setReceipt(null);
      setDraft({ ...extendPathSelection(selection, members), revision: set.revision });
    }
  }

  function toggleMember(path: string, range: boolean) {
    if (set && !busy.current) {
      if (!selecting) setReceipt(null);
      const visible = visibleRoles.flatMap(group => group.members);
      const index = visible.findIndex(item => item.path === path);
      setDraft({ ...togglePathSelection(selection, visible, index, range), revision: set.revision });
    }
  }

  useEffect(() => {
    const origin = document.activeElement;
    if (!document.querySelector('dialog[open]')) heading.current?.focus({ preventScroll: true });
    return () => { if (origin instanceof HTMLElement && origin.isConnected) origin.focus({ preventScroll: true }); };
  }, [id]);
  useEffect(() => {
    if (moveShortcutBlocked || locked || !taxonomyReady || !set) return;
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (!isMoveShortcut(event)) return;
      event.preventDefault();
      if (selecting) setMemberMoveSignal(count => count + 1);
      else setMoveOpenSignal(count => count + 1);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [moveShortcutBlocked, locked, taxonomyReady, set, selecting]);

  function run(operation: (current: SetDetail, snapshot: string) => Promise<void>, batch = false) {
    if (!set || !writable || busy.current) return;
    busy.current = true;
    setWorking(true);
    setError(null);
    setReceipt(null);
    const snapshot = window.location.hash;
    void operation(set, snapshot).catch(reason => setError({ message: errorMessage(reason), batch })).finally(() => {
      busy.current = false;
      setWorking(false);
    });
  }

  function confirm(category?: string | null, onDone?: () => void) {
    run(async (current, snapshot) => {
      // A confirmation changes queue offsets; capture the next card while the current one still exists.
      const next = await findNext?.();
      if (window.location.hash !== snapshot) return;
      await api.confirmSet(id, category === undefined ? {} : { category }, current.revision);
      if (!onDone) onManageAction?.({ message: `已核准整套「${current.title}」`, undoable: true });
      onDone?.();
      if (findNext && window.location.hash === snapshot) (next ?? onClose)();
    });
  }

  function patch(changes: SetPatch, batch = false, onDone?: () => void, revisionOverride?: string) {
    run(async (current, snapshot) => {
      const result = await api.patchSet(id, changes, revisionOverride ?? current.revision);
      setDecision(null);
      if (batch) clearSelection();
      onDone?.();
      if (!result.item && snapshot === window.location.hash) onClose();
    }, batch);
  }

  function remove(paths: string[], batch = false) {
    if (!set) return;
    if (set.members.length - paths.length < 2) {
      setError(null);
      setDecision({ remove: paths, batch });
    } else patch({ remove: paths }, batch);
  }

  function patchMembers(changes: AssetMetaPatch) {
    const paths = [...selection.paths];
    run(async current => {
      const { item } = await api.patchAssets({ paths, patch: changes }, current.revision);
      clearSelection();
      setReceipt(changes.cleanup === 'to_clean' ? item : `已更新 ${number.format(item.updated.length)} 件素材的類別。`);
    }, true);
  }

  function dissolve() {
    run(async (current, snapshot) => {
      await api.deleteSet(id, current.revision);
      if (snapshot === window.location.hash) onClose();
    });
  }
  function createForSet(label: string) {
    run(async current => {
      const { item } = await api.createAssetCategory({ parent: null, label, sets: [id] }, current.revision);
      onManageAction?.({
        message: `已建立「${label}」並移入素材組「${current.title}」`,
        undoable: true,
        rehomeTarget: { id: item.id, label, sources: [current.category ?? UNCATEGORIZED] },
      });
    });
  }

  function createForMembers(label: string) {
    const paths = [...selection.paths];
    if (!paths.length) return;
    run(async current => {
      const { item } = await api.createAssetCategory({ parent: null, label, paths }, current.revision);
      clearSelection();
      onManageAction?.({
        message: `已建立「${label}」並移入 ${number.format(paths.length)} 件`,
        undoable: true,
        rehomeTarget: { id: item.id, label, sources: [current.category ?? UNCATEGORIZED] },
      });
    }, true);
  }

  function handleKeys(event: KeyboardEvent<HTMLDivElement>) {
    if (event.defaultPrevented || event.nativeEvent.isComposing || (event.target as HTMLElement).closest('dialog')) return;
    if (event.key === ' ' && !event.repeat && !event.altKey && !event.ctrlKey && !event.metaKey && cover && !working &&
        !(event.target as HTMLElement).closest('button, a, input, textarea, select, summary, [contenteditable]')) {
      event.preventDefault(); openPreview(cover.path);
    }
    if (event.key === 'Escape' && !working) {
      event.preventDefault();
      if (selecting) clearSelection(); else onClose();
    }
    if (event.key === 'Enter' && !event.repeat && !locked && proposed && !decision &&
        !(event.target as HTMLElement).closest('a, button, input, select, textarea, summary, [contenteditable]')) {
      event.preventDefault();
      confirm();
    }
  }

  return <Panel label="素材組審閱" className="asset-review set-drawer">
    <div tabIndex={-1} onKeyDown={handleKeys}>
      <div tabIndex={-1} ref={heading}><PanelHeading kicker="館藏檔案 / 素材組" onClose={working ? undefined : onClose}>{set?.title ?? '素材組'}</PanelHeading></div>
      {!set ? resource.state === 'error' ? <Failure error={resource.error} retry={retry} /> : <Loading>讀取素材組…</Loading> : <>
        <p className="set-drawer-meta"><Layers3 size={15} aria-hidden="true" />{set.missing.length
          ? `${number.format(set.items.length)} 件可瀏覽 · ${number.format(set.missing.length)} 件缺檔` : `${number.format(set.members.length)} 件素材`}
          <StatusDot label={proposed ? '待核准' : '已核准'} tone={proposed ? 'warm' : 'good'} /></p>
        {cover && <button className="set-cover" type="button" aria-label={`開啟中央審閱台：${set.title}`} aria-keyshortcuts="Space" onClick={() => openPreview(cover.path)}>
          <SetThumb item={cover} kind={cover.kind} width={640} /><span><Expand size={15} />進入審閱台 <kbd>空白鍵</kbd></span></button>}
        {!writable && <p className="review-access">圖錄無法寫入，仍可瀏覽組內素材。</p>}
        <section className="review-classification" aria-label="組類別">
          <SetIdentity set={set} categories={categories} />
          <div className="suggestion-actions">
            {proposed && <Button className="primary" disabled={locked} onClick={() => confirm()} aria-keyshortcuts="Enter">整套核准 <kbd>Enter</kbd></Button>}
            <TreePicker label="改組類別" placeholder="移到類別…" shortcut="M" nodes={nodes} maxLeaf={maxLeaf} value={null} disabled={locked || !taxonomyReady}
              clearable={set.category !== null} clearLabel="不設定組類別" openSignal={moveOpenSignal}
              onChange={category => {
                const targetLabel = category ? categoryPath(categories, category) : '未分類';
                const notify = () => onManageAction?.({ message: `已將素材組「${set.title}」移至「${targetLabel}」`, undoable: true });
                if (proposed) confirm(category, notify);
                else patch({ category }, false, notify);
              }}
              onCreate={taxonomyEditable ? createForSet : undefined} />
            {proposed && <Button className="quiet" disabled={locked} onClick={() => setDecision('dissolve')}>不是同一組（解散）</Button>}
          </div>
          {working && <small role="status">正在更新圖錄…</small>}
          {error && !error.batch && <p className="review-warning" role="alert">{error.message}</p>}
        </section>
        <div className="set-roles" aria-label="組內素材" data-selecting={selecting || undefined}>
          {roles.length > 0 && <div className="set-role-head">
            <h3>組內素材</h3><Button className="quiet set-quick-select" disabled={working}
              onClick={() => selectMembers(ordered)}>全選</Button>
          </div>}
          {roles.length > 1 && <div className="set-role-tabs" role="group" aria-label="按角色檢視成員">
            <button type="button" aria-pressed={visibleRoles === roles} onClick={() => setRoleTab('all')}>全部 {ordered.length}</button>
            {roles.map(group => <button key={group.role} type="button" aria-pressed={roleTab === group.role}
              onClick={() => setRoleTab(group.role)}>{roleLabels[group.role]} {group.members.length}</button>)}
          </div>}
          {visibleRoles.map(({ role, members }) => <section key={role} className="set-role">
            <div className="set-role-head">
              <h3>{roleLabels[role]} <small>{number.format(members.length)}</small></h3>
              <Button className="quiet set-quick-select" disabled={working}
                aria-label={`選這類：${roleLabels[role]}`} onClick={() => selectMembers(members)}>選這類</Button>
            </div>
            <ul>{members.map(item => <SetMemberCard key={item.path} item={item} caption={captions.get(item.path)!} href={memberUrl(item.path)} selecting={selecting}
              picked={selection.paths.has(item.path)} disabled={working} toggle={range => toggleMember(item.path, range)} preview={() => openPreview(item.path)} />)}</ul>
          </section>)}
        </div>
        <SimilarMembers id={id} locked={locked} onAdd={(paths, similarRevision) => patch({ add: paths }, false, undefined, similarRevision)} />
        <details className="review-more set-edit"><summary>更多 <ChevronDown size={15} aria-hidden="true" /></summary>
          <SetName key={set.title} title={set.title} disabled={locked} save={title => patch({ title })} />
          {(set.reason || set.confidence !== null) && <div className="set-reason">
            <h3>提案依據</h3>{set.reason && <p>{set.reason}</p>}
            <small>{set.by}{set.confidence !== null ? ` · 信心 ${percent.format(set.confidence)}` : ''}</small>
          </div>}
          <h3>管理成員</h3>
          <p className="set-join-hint">加入檔案：在畫廊多選後選擇「加入素材組…」。</p>
          <ul className="set-edit-list">{set.items.map(item => <li key={item.path}>
            <span title={item.path}>{item.name}</span>
            <div className="suggestion-actions">
              <select aria-label={`${item.name} 的角色`} value={set.roles[item.path] ?? ''} disabled={locked}
                onChange={event => patch({ roles: { [item.path]: event.target.value as SetRole || null } })}>
                <option value="">自動判斷{set.roles[item.path] ? '' : ` · ${roleLabels[item.role]}`}</option>
                {roleOrder.map(role => <option key={role} value={role}>{roleLabels[role]}</option>)}
              </select>
              {item.path === set.cover_path ? <span className="set-cover-label"><Check size={13} aria-hidden="true" />封面</span>
                : <Button disabled={locked} aria-label={`設為封面：${item.name}`} onClick={() => patch({ cover: item.path })}>設為封面</Button>}
            </div>
          </li>)}</ul>
          {set.missing.length > 0 && <ul className="set-missing-list">{set.missing.map(path => <li key={path}>
            <code>{path}</code> · 檔案不存在 <Button className="quiet" disabled={locked} onClick={() => remove([path])}>移出</Button>
          </li>)}</ul>}
          <Button className="quiet" disabled={locked} onClick={() => setDecision('dissolve')}>解散素材組</Button>
        </details>
        {(selecting || error?.batch || receipt) && <div className="set-drawer-footer" ref={footer}>
          {selecting && <section className="selection-bar" aria-label="批次選取組內素材">
            <div className="selection-actions"><strong role="status">已選 {number.format(selection.paths.size)} 件</strong>
              <Button className="quiet" aria-keyshortcuts="Escape" disabled={working} onClick={clearSelection}>清除選取</Button>
              <Button className="primary" disabled={locked} onClick={() => patchMembers({ cleanup: 'to_clean' })}>
                <ShoppingBasket size={15} aria-hidden="true" />加入清理籃</Button>
              <Button disabled={locked} onClick={() => remove([...selection.paths], true)}>移出組</Button>
              <TreePicker label="另外歸類" placeholder="另外歸類…" nodes={nodes} maxLeaf={maxLeaf}
                value={null} clearable={false} disabled={locked || !taxonomyReady} openSignal={memberMoveSignal}
                onChange={category => patchMembers({ category })}
                onCreate={taxonomyEditable ? createForMembers : undefined} />
            </div>
          </section>}
          {error?.batch && !decision && <p className="review-warning" role="alert">{error.message}</p>}
          {typeof receipt === 'string' ? <p className="selection-outcome" role="status">{receipt}</p> :
            receipt && <SelectionOutcome result={receipt} dismiss={() => setReceipt(null)} reviewFields={reviewFields} />}
        </div>}
        {decision && <Dialog open title="解散素材組？" onClose={() => { if (!working) setDecision(null); }}>
          <p>{decision === 'dissolve' ? '不會刪除任何檔案。' : '移出後剩不到兩件，這一組會解散，但不會刪除檔案。'}</p>
          {error && <p className="review-warning" role="alert">{error.message}</p>}
          <div className="plan-actions"><Button disabled={working} onClick={() => setDecision(null)}>取消</Button>
            <Button className="primary" disabled={locked} onClick={() => decision === 'dissolve' ? dissolve() : patch({ remove: decision.remove }, decision.batch)}>解散素材組</Button></div>
        </Dialog>}
      </>}
    </div>
  </Panel>;
}

function SimilarMembers({ id, locked, onAdd }: { id: string; locked: boolean; onAdd: (paths: string[], revision: string) => void }) {
  const { resource, retry } = useRead('setSimilar', [id, 24]);
  const retried = useRef(false);
  const pending = resource.state === 'ready' && !resource.data.ready;
  useEffect(() => {
    if (!pending || retried.current) return;
    const timer = window.setTimeout(() => {
      retried.current = true;
      retry();
    }, 1500);
    return () => window.clearTimeout(timer);
  }, [pending, retry]);

  const similar = resource.state === 'ready' ? resource.data : null;
  const items = similar ? similar.items : [];
  if (!items.length && !pending) return null;
  return <section className="set-similar" aria-label={items.length ? '可能也屬於這一組' : undefined}>
    {items.length > 0 && similar && <>
      <div className="set-role-head"><h3>可能也屬於這一組</h3>
        <Button disabled={locked} onClick={() => onAdd(items.map(item => item.path), similar.revision)}>全部加入</Button>
      </div>
      <ul>{items.map(item => <li key={item.path}>
        <SetThumb item={item} kind={item.kind} />
        <span className="set-similar-name" title={item.path}>{item.name}
          {item.source === 'same_folder'
            ? <small className="set-similar-folder" title={`與組內成員位於同一主題資料夾：${item.match}`}>同資料夾</small>
            : <small title={item.match}>像：{item.match.split('/').at(-1)}</small>}
        </span>
        <Button disabled={locked} aria-label={`加入 ${item.name}`} onClick={() => onAdd([item.path], similar.revision)}>加入</Button>
      </li>)}</ul>
    </>}
    {pending && <p className="muted" role="status">正在比對圖片…</p>}
  </section>;
}

function SetName({ title, disabled, save }: { title: string; disabled: boolean; save: (title: string) => void }) {
  const [name, setName] = useState(title);
  return <form className="set-rename" onSubmit={event => { event.preventDefault(); if (!disabled && name.trim() && name.trim() !== title) save(name.trim()); }}>
    <label className="gallery-field">組名<input value={name} disabled={disabled} onChange={event => setName(event.target.value)} /></label>
    <Button type="submit" disabled={disabled || !name.trim() || name.trim() === title}>儲存組名</Button>
  </form>;
}
