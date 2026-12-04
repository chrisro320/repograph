import { useEffect, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { Check, ChevronDown, Layers3 } from 'lucide-react';
import type { SetDetail, SetPatch, SetRole, TaxNode } from '@contract';
import { api } from '../../api';
import { errorMessage, useRead } from '../../api/hooks';
import { Button, Dialog, Loading, Panel, PanelHeading } from '../../design/ui';
import { exceptionsByCategory, membersByRole, roleLabels, roleOrder, setExceptions } from '../../shared/assetSets';
import type { SetException } from '../../shared/assetSets';
import { number } from '../../shared/format';
import { categoryPath } from '../../shared/taxonomy';
import type { CategoryIndex } from '../../shared/taxonomy';
import { TreePicker } from '../../shared/TreePicker';
import { Failure } from '../../shared/ui';
import { SetThumb } from './SetPlate';

const percent = new Intl.NumberFormat('zh-TW', { style: 'percent', maximumFractionDigits: 1 });

type Props = {
  id: string; writable: boolean; nodes: TaxNode[]; categories: CategoryIndex; maxLeaf: number | null; taxonomyReady: boolean;
  memberUrl: (path: string) => string; onClose: () => void; findNext?: () => Promise<(() => void) | null>;
};

export function SetDrawer({ id, writable, nodes, categories, maxLeaf, taxonomyReady, memberUrl, onClose, findNext }: Props) {
  const { resource, retry } = useRead('set', [id]);
  const set = resource.state === 'ready' ? resource.data : null;
  const [working, setWorking] = useState(false);
  const busy = useRef(false);
  const heading = useRef<HTMLDivElement>(null);
  const [error, setError] = useState('');
  const [decision, setDecision] = useState<{ remove: string } | 'dissolve' | null>(null);
  const proposed = set?.state === 'proposed';
  const locked = !writable || working;
  const exceptions = set?.state === 'confirmed' ? setExceptions(set) : [];

  useEffect(() => {
    const origin = document.activeElement;
    heading.current?.focus();
    return () => { if (origin instanceof HTMLElement && origin.isConnected) origin.focus({ preventScroll: true }); };
  }, [id]);

  function run(operation: (current: SetDetail, snapshot: string) => Promise<void>) {
    if (!set || !writable || busy.current) return;
    busy.current = true;
    setWorking(true);
    setError('');
    const snapshot = window.location.hash;
    void operation(set, snapshot).catch(reason => setError(errorMessage(reason))).finally(() => {
      busy.current = false;
      setWorking(false);
    });
  }

  function confirm(category?: string | null) {
    run(async (current, snapshot) => {
      // A confirmation changes queue offsets; capture the next card while the current one still exists.
      const next = await findNext?.();
      if (window.location.hash !== snapshot) return;
      await api.confirmSet(id, category === undefined ? {} : { category }, current.revision);
      next?.();
    });
  }

  function patch(changes: SetPatch) {
    run(async (current, snapshot) => {
      const result = await api.patchSet(id, changes, current.revision);
      setDecision(null);
      if (!result.item && snapshot === window.location.hash) onClose();
    });
  }

  function dissolve() {
    run(async (current, snapshot) => {
      await api.deleteSet(id, current.revision);
      if (snapshot === window.location.hash) onClose();
    });
  }

  function resolveExceptions(action: 'accept' | 'dismiss', targets: SetException[]) {
    run(async (current, snapshot) => {
      const mayFinishQueueItem = !!findNext && targets.length === exceptions.length;
      // The final batch can remove this card and reset the paged queue.
      const next = mayFinishQueueItem ? await findNext() : null;
      if (window.location.hash !== snapshot) return;
      const paths = targets.map(item => item.path);
      const { item } = await (action === 'accept' ? api.acceptSuggestions : api.dismissSuggestions)(paths, current.revision);
      const unresolved = item.skipped.filter(entry => entry.reason === 'unknown_category').length;
      if (unresolved) setError(`有 ${number.format(unresolved)} 件例外的建議類別已不在類別樹中，可改類別或忽略。`);
      else if (mayFinishQueueItem && window.location.hash === snapshot) (next ?? onClose)();
    });
  }

  function handleKeys(event: KeyboardEvent<HTMLDivElement>) {
    if (event.defaultPrevented || event.nativeEvent.isComposing || (event.target as HTMLElement).closest('dialog, .taxonomy-picker')) return;
    if (event.key === 'Escape' && !working) {
      event.preventDefault();
      onClose();
    }
    if (event.key === 'Enter' && !event.repeat && !locked && proposed && !decision &&
        !(event.target as HTMLElement).closest('a, button, input, select, textarea, summary, [contenteditable]')) {
      event.preventDefault();
      confirm();
    }
  }

  return <Panel label="素材組審閱" className="asset-review set-drawer">
    <div onKeyDown={handleKeys}>
      <div tabIndex={-1} ref={heading}><PanelHeading kicker="工作台 / 素材組" onClose={working ? undefined : onClose}>{set?.title ?? '素材組'}</PanelHeading></div>
      {!set ? resource.state === 'error' ? <Failure error={resource.error} retry={retry} /> : <Loading>讀取素材組…</Loading> : <>
        <p className="set-drawer-meta"><Layers3 size={15} aria-hidden="true" /> {number.format(set.members.length)} 件{proposed && <span>建議成組</span>}</p>
        {!writable && <p className="review-access">圖錄無法寫入，仍可瀏覽組內素材。</p>}
        <section className="review-classification" aria-label="組類別">
          <p><strong>這一組的類別</strong> · {categoryPath(categories, set.category)}</p>
          <div className="suggestion-actions">
            {proposed && <Button className="primary" disabled={locked} onClick={() => confirm()} aria-keyshortcuts="Enter">核准整組 <kbd>Enter</kbd></Button>}
            <TreePicker label="改組類別" placeholder="改…" nodes={nodes} maxLeaf={maxLeaf} value={null} disabled={locked || !taxonomyReady}
              clearable={set.category !== null} clearLabel="不設定組類別" onChange={category => proposed ? confirm(category) : patch({ category })} />
            {proposed && <Button className="quiet" disabled={locked} onClick={() => setDecision('dissolve')}>不是同一組（解散）</Button>}
          </div>
          {working && <small role="status">正在更新圖錄…</small>}
          {error && <p className="review-warning" role="alert">{error}</p>}
        </section>
        {exceptions.length > 0 && <section className="set-exceptions" aria-label="成員的例外建議">
          <div className="set-exceptions-head">
            <h3>例外建議 <small>{number.format(exceptions.length)} 件</small></h3>
            <div className="suggestion-actions"><Button disabled={locked} onClick={() => resolveExceptions('accept', exceptions)}>全部接受</Button>
              <Button className="quiet" disabled={locked} onClick={() => resolveExceptions('dismiss', exceptions)}>全部忽略</Button></div>
          </div>
          {exceptionsByCategory(exceptions).map(([category, members]) => {
            const fullPath = category ? categoryPath(categories, category) : '未提出類別變更';
            const label = category ? categories.get(category)?.at(-1)?.label ?? fullPath : fullPath;
            return <div className="set-exception-category" key={category ?? ''}>
              <details>
                <summary title={fullPath}>{label} <small>{number.format(members.length)} 件</small></summary>
                <ul>{members.map(({ path, name }) => <li key={path}><a href={memberUrl(path)} title={path}>{name}</a></li>)}</ul>
              </details>
              <div className="suggestion-actions" role="group" aria-label={`${label}的例外建議`}>
                <Button disabled={locked} onClick={() => resolveExceptions('accept', members)}>接受</Button>
                <Button className="quiet" disabled={locked} onClick={() => resolveExceptions('dismiss', members)}>忽略</Button>
              </div>
            </div>;
          })}
        </section>}
        <div className="set-roles" aria-label="組內素材">
          {membersByRole(set.items).map(({ role, members }) => <section key={role} className="set-role">
            <h3>{roleLabels[role]} <small>{number.format(members.length)}</small></h3>
            <ul>{members.map(item => <li key={item.path}>
              <a href={memberUrl(item.path)} title={item.path} aria-label={`審閱 ${item.name}`}><SetThumb item={item} kind={item.kind} /><span>{item.name}</span></a>
            </li>)}</ul>
          </section>)}
        </div>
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
              <Button className="quiet" disabled={locked} aria-label={`移出成員：${item.name}`} onClick={() => {
                if (set.members.length <= 2) setDecision({ remove: item.path });
                else patch({ remove: [item.path] });
              }}>移出</Button>
            </div>
          </li>)}</ul>
          {set.missing.length > 0 && <ul className="set-missing-list">{set.missing.map(path => <li key={path}>
            <code>{path}</code> · 檔案不存在 <Button className="quiet" disabled={locked} onClick={() => {
              if (set.members.length <= 2) setDecision({ remove: path }); else patch({ remove: [path] });
            }}>移出</Button>
          </li>)}</ul>}
          <Button className="quiet" disabled={locked} onClick={() => setDecision('dissolve')}>解散素材組</Button>
        </details>
        {decision && <Dialog open title="解散素材組？" onClose={() => { if (!working) setDecision(null); }}>
          <p>{decision === 'dissolve' ? '解散後，成員各自保留原有的檔案資料。' : '移出後剩不到兩件素材，因此會一併解散這一組。'}不會刪除任何檔案。</p>
          {error && <p className="review-warning" role="alert">{error}</p>}
          <div className="plan-actions"><Button disabled={working} onClick={() => setDecision(null)}>取消</Button>
            <Button className="primary" disabled={locked} onClick={() => decision === 'dissolve' ? dissolve() : patch({ remove: [decision.remove] })}>解散素材組</Button></div>
        </Dialog>}
      </>}
    </div>
  </Panel>;
}

function SetName({ title, disabled, save }: { title: string; disabled: boolean; save: (title: string) => void }) {
  const [name, setName] = useState(title);
  return <form className="set-rename" onSubmit={event => { event.preventDefault(); if (!disabled && name.trim() && name.trim() !== title) save(name.trim()); }}>
    <label className="gallery-field">組名<input value={name} disabled={disabled} onChange={event => setName(event.target.value)} /></label>
    <Button type="submit" disabled={disabled || !name.trim() || name.trim() === title}>儲存組名</Button>
  </form>;
}
