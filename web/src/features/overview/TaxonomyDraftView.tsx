import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, GripVertical, Plus, Trash2 } from 'lucide-react';
import type { ClassifyScope, DraftNode, JudgePlanInput, Meta, TaxNode, TaxonomyDraft } from '@contract';
import { api, RequestError } from '../../api';
import { errorMessage, useCatalogRevision, useHeld, useRead } from '../../api/hooks';
import { Button, Empty, PageHeading, PanelHeading, Skeleton } from '../../design/ui';
import { useBackgroundRead } from '../../shared/backgroundRead';
import { number } from '../../shared/format';
import { JudgeThumbnail } from '../../shared/JudgeThumbnail';
import type { ManageNotice } from '../../shared/manageNotice';
import { PendingStatus, useDelayedPending } from '../../shared/PendingStatus';
import { PointerDragOverlay, pointerDropLabel, usePointerDrag, usePointerDrop } from '../../shared/pointerDrag';
import { TreePicker } from '../../shared/TreePicker';
import { Failure } from '../../shared/ui';
import { UndoBar } from '../../shared/UndoBar';
import { judgeKinds, judgeMoney, JudgePlanDialog } from './JudgePlanDialog';
import '../../shared/judge.css';

const rootDrop = '@draft-root';
interface DraftRow { node: DraftNode; depth: number }
function treeRows(nodes: DraftNode[]) {
  const byParent = new Map<string | null, DraftNode[]>();
  for (const node of nodes) {
    const siblings = byParent.get(node.parent);
    if (siblings) siblings.push(node);
    else byParent.set(node.parent, [node]);
  }
  const rows: DraftRow[] = [];
  function walk(parent: string | null, depth: number) {
    for (const node of byParent.get(parent) ?? []) {
      rows.push({ node, depth });
      walk(node.key, depth + 1);
    }
  }
  walk(null, 0);
  return rows;
}

function branch(rows: DraftRow[], index: number) {
  const depth = rows[index].depth;
  const keys = new Set<string>([rows[index].node.key]);
  for (let i = index + 1; i < rows.length && rows[i].depth > depth; i++) keys.add(rows[i].node.key);
  return keys;
}

function moveDestinations(rows: DraftRow[], excluded: ReadonlySet<string>) {
  const roots: TaxNode[] = [];
  const byKey = new Map<string, TaxNode>();
  for (const { node } of rows) {
    if (excluded.has(node.key)) continue;
    const option: TaxNode = { id: node.key, label: node.label || '未命名類別', note: node.note, children: [], count: 0, suggested: 0, oversized: false, cover: null, previews: [] };
    byKey.set(node.key, option);
    (node.parent ? byKey.get(node.parent)!.children : roots).push(option);
  }
  return roots;
}

export function TaxonomyDraftView({ id, meta, back, backHref, forget, remember }: {
  id: string; meta: Meta; back: () => void; backHref: string; forget: () => void; remember: () => void;
}) {
  const read = useRead('taxonomyDraft', [id]);
  const held = useHeld(read.resource);
  const draft = held.state === 'ready' ? held.data : null;
  const [discardState, setDiscardState] = useState<'pending' | 'committing' | 'failed' | 'done' | null>(null);
  const discarding = discardState !== null;
  const [discardError, setDiscardError] = useState('');
  const [notice, setNotice] = useState<ManageNotice | null>(null);
  const [adopted, setAdopted] = useState<{ kind: ClassifyScope; created: number; revision: string | null } | null>(null);
  const [cleaned, setCleaned] = useState(false);
  const closing = useRef(false);
  const [plan, setPlan] = useState<JudgePlanInput | null>(null);
  const [undoing, setUndoing] = useState(false);
  const revision = useCatalogRevision();
  const canUndoAdopt = adopted?.revision != null && revision === adopted.revision;
  const pending = useDelayedPending(draft?.state === 'running');
  useBackgroundRead(draft?.state === 'running' && !adopted && !discarding, read.retry);

  function discard() {
    forget();
    setDiscardState('pending'); setDiscardError('');
    setNotice({ message: '已捨棄分類草稿。', undoable: true });
  }

  async function finishDraft() {
    if (closing.current || cleaned) return;
    closing.current = true;
    setDiscardError('');
    if (discarding) setDiscardState('committing');
    if (adopted?.revision) setAdopted({ ...adopted, revision: null });
    try {
      await api.discardTaxonomyDraft(id);
    } catch (failure) {
      if (!(failure instanceof RequestError && failure.status === 404)) {
        closing.current = false;
        if (discarding) { setDiscardState('failed'); remember(); }
        setDiscardError(errorMessage(failure)); read.retry();
        return;
      }
    }
    forget(); setCleaned(true);
    if (discarding) setDiscardState('done');
  }

  function dismissNotice() {
    setNotice(null);
    if (discardState === 'pending' || (adopted && !cleaned)) void finishDraft();
  }

  const pendingCleanup = useRef(false);
  useEffect(() => {
    pendingCleanup.current = (discardState === 'pending' || adopted !== null) && !cleaned;
  }, [discardState, adopted, cleaned]);
  useEffect(() => () => {
    if (pendingCleanup.current && !closing.current) void api.discardTaxonomyDraft(id).catch(() => {});
  }, [id]);

  async function undo() {
    if (discardState === 'pending') {
      remember(); setDiscardState(null); setNotice(null); read.retry();
    } else if (adopted?.revision && canUndoAdopt && !undoing) {
      setUndoing(true);
      try {
        await api.undo(adopted.revision);
        pendingCleanup.current = false;
        remember(); setAdopted(null);
        setNotice({ message: '已復原分類草稿的採用，原本的修改已保留。', undoable: false });
      } catch (failure) {
        const expired = failure instanceof RequestError && failure.status === 409;
        if (expired) setAdopted({ ...adopted, revision: null });
        setNotice({ tone: 'error', message: errorMessage(failure), undoable: !expired });
      } finally { setUndoing(false); }
    }
  }

  const title = draft ? `${judgeKinds[draft.kind]}分類草稿` : '分類草稿';
  const missing = read.resource.state === 'error' && read.resource.error instanceof RequestError && read.resource.error.status === 404;
  useEffect(() => { if (missing) forget(); }, [missing, forget]);
  return <section className="work-main judge-draft">
    <PageHeading title={title} name="專案總覽" tools={
      <a className="button quiet" href={backHref}><ArrowLeft size={16} aria-hidden="true" />返回總覽</a>} />
    {discardError && <div role="alert" className="judge-warning">{discardError}
      {adopted && !cleaned && <Button className="quiet" onClick={() => void finishDraft()}>重試清除草稿</Button>}</div>}
    {adopted ? <div className="judge-draft-status">
      <h2>已建立 {number.format(adopted.created)} 個類別</h2>
      <p>分類樹已建立，檔案尚未移動。</p>
      {meta.judging.classify && <Button className="primary" onClick={() => setPlan({ work: 'classify', kinds: [adopted.kind] })}>送去判讀</Button>}
    </div> : discarding ? <div className="judge-draft-status" aria-live="polite"><h2>已捨棄分類草稿</h2>
      <a className="button" href={backHref}><ArrowLeft size={16} aria-hidden="true" />返回總覽</a>
      {discardState === 'failed' && <Button className="quiet" onClick={() => void finishDraft()}>重試捨棄草稿</Button>}
    </div>
      : missing ? <Empty title="找不到這份草稿">草稿可能已過期、已採用，或已由另一份草稿取代。請返回總覽重新產生。</Empty>
      : held.state === 'error' ? <Failure error={held.error} retry={read.retry} />
      : !draft ? <Skeleton variant="panel" label="正在讀取分類草稿…" />
      : draft.state === 'running' ? <div className="judge-draft-status" aria-busy="true"><h2>正在產生草稿</h2><p>已送出 {number.format(draft.samples)} 個樣本，你可以先回總覽，稍後再檢視。</p>
        <PendingStatus show={pending} label="正在等候模型回覆…" /><Button className="quiet" onClick={discard}>捨棄</Button></div>
      : draft.state === 'error' ? <div className="judge-draft-status"><p className="judge-warning" role="alert">{draft.error ?? '無法產生分類草稿。'}</p><Button onClick={discard}>捨棄</Button></div>
      : null}
    {!cleaned && draft?.state === 'ready' && <DraftEditor draft={draft} hidden={discarding || !!adopted} revision={revision} discard={discard} adopted={(created, revision) => {
      forget(); setAdopted({ kind: draft.kind, created, revision: created ? revision : null });
      setNotice({ message: `已建立 ${number.format(created)} 個類別。`, undoable: created > 0 });
    }} />}
    <UndoBar notice={notice} canUndo={discardState === 'pending' || canUndoAdopt} canJudge={false}
      undoing={undoing} onUndo={() => void undo()} onDismiss={dismissNotice} />
    {plan && meta.judging.classify && <JudgePlanDialog input={plan} close={() => setPlan(null)} done={back} />}
  </section>;
}

function DraftEditor({ draft, hidden, revision, discard, adopted }: { draft: TaxonomyDraft; hidden: boolean; revision: string | null; discard: () => void; adopted: (created: number, revision: string) => void }) {
  const [nodes, setNodes] = useState(draft.nodes);
  const [key, setKey] = useState(draft.nodes[0]?.key ?? '');
  const [focusKey, setFocusKey] = useState('');
  const [notice, setNotice] = useState<ManageNotice | null>(null);
  const [removed, setRemoved] = useState<{ nodes: { node: DraftNode; index: number }[]; key: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const tree = useRef<HTMLDivElement>(null);
  const pointer = usePointerDrag<string>();
  const rows = useMemo(() => treeRows(nodes), [nodes]);
  const index = rows.findIndex(({ node }) => node.key === key);
  const selected = rows[index]?.node;
  const draggedIndex = pointer.drag ? rows.findIndex(({ node }) => node.key === pointer.drag?.payload) : -1;
  const dragBranch = draggedIndex < 0 ? null : branch(rows, draggedIndex);
  const dragParent = rows[draggedIndex]?.node.parent;
  const disabled = saving || !revision;
  const pending = useDelayedPending(saving);
  const newCount = nodes.filter(node => node.existing === null).length;

  function change(key: string, patch: Partial<DraftNode>) {
    setNodes(nodes.map(node => node.key === key ? { ...node, ...patch } : node));
  }

  function add(parent: string | null) {
    const key = `new-${crypto.randomUUID()}`;
    setNodes([...nodes, { key, parent, label: '', note: '', existing: null, examples: [] }]);
    setKey(key); setFocusKey(key);
  }

  function remove() {
    if (!selected || selected.existing !== null) return;
    const keys = branch(rows, index);
    setRemoved({ nodes: nodes.flatMap((node, index) => keys.has(node.key) ? [{ node, index }] : []), key: selected.key });
    const remaining = nodes.filter(node => !keys.has(node.key));
    setNodes(remaining); setKey(selected.parent ?? remaining[0]?.key ?? '');
    setNotice({ undoable: true, message: keys.size === 1 ? `已刪除「${selected.label || '未命名類別'}」。` : `已刪除 ${number.format(keys.size)} 個草稿類別。` });
  }

  function undoRemove() {
    if (!removed) return;
    const restored = [...nodes];
    for (const { node, index } of removed.nodes) restored.splice(index, 0, node);
    setNodes(restored); setKey(removed.key); setRemoved(null); setNotice(null);
  }

  usePointerDrop(tree, target => {
    if (!pointer.drag || disabled || dragBranch?.has(target)) return;
    change(pointer.drag.payload, { parent: target === rootDrop ? null : target });
  });

  async function save() {
    if (disabled || !revision) return;
    setError('');
    if (rows.some(({ node }) => !node.label.trim())) { setError('請先填寫每個類別的名稱。'); return; }
    setSaving(true);
    try {
      const result = await api.adoptTaxonomyDraft(draft.id, { nodes: rows.map(({ node: { key, parent, label, note, existing } }) => ({ key, parent, label, note, existing })) }, revision);
      adopted(result.item.created, result.revision);
    } catch (failure) { setError(errorMessage(failure)); }
    finally { setSaving(false); }
  }

  const selectedNames = selected && !disabled && selected.existing === null ? moveDestinations(rows, branch(rows, index)) : [];
  return <div className="judge-draft-editor" hidden={hidden}>
    <section className="judge-rationale" aria-label="草稿理由"><strong>為什麼這樣分類</strong><p>{draft.reason || '模型沒有附上整體理由。'}</p>
      <small>{draft.model ?? '未提供模型名稱'} · {number.format(draft.samples)} 個樣本 · 已花 {judgeMoney(draft.cost_usd)}</small></section>
    <div className="judge-draft-grid">
      <section aria-label="草稿分類樹" className="judge-draft-tree" ref={tree} data-pointer-zone="" data-pointer-scroll="">
        <div className="judge-tree-head" data-pointer-drop={pointer.drag ? rootDrop : undefined}>
          <h2>分類樹</h2><Button disabled={disabled} onClick={() => add(null)}><Plus size={16} aria-hidden="true" />新增頂層類別</Button>
          {pointer.drag && <small data-pointer-feedback>{pointerDropLabel({ action: 'top' })}</small>}
        </div>
        {rows.length ? <ul aria-label="草稿類別">{rows.map(({ node, depth }) => {
          const name = node.label || '未命名類別';
          const drop = pointer.drag && !dragBranch?.has(node.key) && node.key !== dragParent;
          return <li key={node.key} className="judge-draft-node" data-pointer-drop={drop ? node.key : undefined} data-dragging={node.key === pointer.drag?.payload || undefined}
            style={{ paddingInlineStart: `calc(${depth} * 1.1rem)` }}>
            <Button className="quiet judge-node-name" aria-current={node.key === key ? 'true' : undefined} onClick={() => { setKey(node.key); setFocusKey(''); }}
              onPointerDown={node.existing !== null || disabled ? undefined : event => pointer.start(event, () => ({ payload: node.key, preview: <strong className="judge-drag-name">{name}</strong> }))}>
              {node.existing === null && <GripVertical size={16} aria-hidden="true" />}<span>{name}</span>{node.existing !== null && <small>既有類別</small>}
            </Button>
            {drop && <small data-pointer-feedback>{pointerDropLabel({ action: 'nest', target: name })}</small>}
          </li>;
        })}</ul> : <Empty title="草稿沒有類別">新增頂層類別，或復原上一次刪除。</Empty>}
      </section>
      <section className="judge-node-detail" aria-label="選取的類別"><PanelHeading kicker={selected?.existing ? '既有類別・唯讀' : '草稿類別'}>{selected?.label || (selected ? '未命名類別' : '未選取類別')}</PanelHeading>
        {selected && <>
          <div className="judge-node-fields" key={selected.key}>
            <label>類別名稱<input ref={element => { if (element && focusKey === selected.key) { element.focus(); setFocusKey(''); } }} value={selected.label} readOnly={selected.existing !== null} disabled={disabled} onChange={event => change(selected.key, { label: event.currentTarget.value })} /></label>
            <label>分類說明<textarea rows={3} value={selected.note} readOnly={selected.existing !== null} disabled={disabled} onChange={event => change(selected.key, { note: event.currentTarget.value })} /></label>
          </div>
          <div className="judge-actions">
            <Button disabled={disabled} onClick={() => add(selected.key)}><Plus size={16} aria-hidden="true" />新增子類別</Button>
            {selected.existing === null && <>
              <TreePicker label="移到其他上層類別" placeholder="移到…" triggerClassName="button" nodes={selectedNames} value={null} maxLeaf={null} clearLabel="移到頂層" disabled={disabled}
                onChange={parent => change(selected.key, { parent })} />
              <Button className="quiet" disabled={disabled} onClick={remove}><Trash2 size={16} aria-hidden="true" />刪除類別</Button>
            </>}
          </div>
          <section className="judge-examples" aria-label="此類別的樣本"><h3>樣本</h3>
            {selected.examples.length ? <ul data-kind={draft.kind}>{selected.examples.map(({ path, title }) => <li key={path} title={path}>{draft.kind === 'assets' && <JudgeThumbnail path={path} />}<span>{title}</span></li>)}</ul> : <p>此類別沒有樣本。</p>}
          </section>
        </>}
      </section>
    </div>
    <PendingStatus show={pending} label="正在建立分類…" />
    <div className="judge-feedback" aria-live="polite">{error && <p className="judge-warning">{error}</p>}</div>
    <div className="judge-actions judge-draft-footer"><Button className="quiet" onClick={discard} disabled={saving}>捨棄</Button>
      <Button className="primary" onClick={() => void save()} disabled={disabled || newCount === 0}>採用（{number.format(newCount)} 個新類別）</Button></div>
    {!hidden && <UndoBar notice={notice} canUndo={!!removed && !saving} canJudge={false} undoing={false} onUndo={undoRemove} onDismiss={() => setNotice(null)} />}
    <PointerDragOverlay drag={pointer.drag} ghost={pointer.ghost} />
  </div>;
}
