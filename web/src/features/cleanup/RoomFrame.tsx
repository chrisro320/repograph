import { useId, useLayoutEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { CleanupSkip, ReviewField } from '@contract';
import { ArchiveRestore, ArrowRight, Ellipsis, ListChecks, LockKeyhole, RefreshCw, RotateCcw } from 'lucide-react';
import { errorMessage, useMeta } from '../../api/hooks';
import type { Resource } from '../../api/hooks';
import { switchIn } from '../../design/motion';
import { Button, PageHeading } from '../../design/ui';
import { href } from '../../routes';
import { number } from '../../shared/format';
import { protectionText } from '../../shared/protection';
import { SlidingSelection } from '../../shared/SlidingSelection';
import { sectionLevel, useCommandSection } from '../../shared/commandRegistry';
import { shortcutLabel } from '../../shared/shortcuts';
import { usePageUndo } from '../../shared/pageUndo';
import { skipReasons } from './model';
import type { Action, CleanupSession, OperationState, Receipt } from './session';

export interface RoomControls { lock: string | null; generation: number; session: CleanupSession; state: OperationState }
const actions = { apply: '移到回收區', remove: '取消清理標記', relabel: '加回清理籃', restore: '還原檔案', purge: '永久清除批次' } satisfies Record<Action, string>;

export function useCleanupRead<T>(resource: Resource<T>) {
  const [last, setLast] = useState<T | null>(null);
  if (resource.state === 'ready') {
    if (last !== resource.data) setLast(resource.data);
    return resource.data;
  }
  return resource.state === 'loading' ? last : null;
}

function Skips({ items }: { items: CleanupSkip[] }) {
  return items.length > 0 && <><h4>已跳過 · {number.format(items.length)} 件</h4><ul>{items.map(item =>
    <li key={item.path}><code>{item.path}</code><span>{skipReasons[item.reason]}</span></li>)}</ul></>;
}

export function ReceiptView({ receipt, retry, reviewFields, onUndo }: { receipt: Receipt; retry: () => void; reviewFields: ReviewField[]; onUndo?: () => void }) {
  if (receipt.kind === 'failure') return <section className="cleanup-receipt failure" data-cleanup="receipt" role="alert">
    <h3>無法確認「{actions[receipt.action]}」的結果</h3><p>{errorMessage(receipt.error)}</p>
    <p>清單已變更，請重新讀取後再核對。</p>
    <Button onClick={retry}><RefreshCw size={16} aria-hidden="true" />重新讀取清單</Button>
  </section>;
  let title: string, body: ReactNode, link: string | null = null;
  switch (receipt.kind) {
    case 'apply': {
      const { batch, skipped } = receipt.result;
      title = batch ? `已移入回收區 · ${number.format(batch.items.length)} 件` : '沒有檔案移入回收區';
      if (batch) link = href('cleanup', { tab: 'trash', batch: batch.id });
      body = <>{batch && <ul>{batch.items.map(item => <li key={item.path}><code>{item.path}</code></li>)}</ul>}
        <Skips items={skipped} /></>;
      break;
    }
    case 'restore': {
      const { restored, skipped } = receipt.result;
      title = restored.length ? `已還原 · ${number.format(restored.length)} 件` : '沒有檔案還原';
      body = <>
        {restored.length > 0 && <ul>{restored.map(path => <li key={path}><code>{path}</code></li>)}</ul>}
        <Skips items={skipped} /></>;
      break;
    }
    case 'remove': {
      const { updated, rejected } = receipt.result;
      title = updated.length ? `已取消清理標記 · ${number.format(updated.length)} 件` : '清理籃未變更';
      body = <>{updated.length > 0 && <><p>已移出清理籃。</p>
        <ul>{updated.map(path => <li key={path}><code>{path}</code></li>)}</ul></>}
        {rejected.length > 0 && <><h4>未變更 · {number.format(rejected.length)} 件</h4><ul>{rejected.map(item =>
          <li key={item.path}><code>{item.path}</code><span>{protectionText(item.reasons, reviewFields)}</span></li>)}</ul></>}</>;
      break;
    }
    case 'relabel': {
      const { updated, rejected } = receipt.result;
      title = updated.length ? `已加回清理籃 · ${number.format(updated.length)} 件` : '沒有檔案加回清理籃';
      body = <>{updated.length > 0 && <ul>{updated.map(path => <li key={path}><code>{path}</code></li>)}</ul>}
        {rejected.length > 0 && <ul>{rejected.map(item => <li key={item.path}><code>{item.path}</code><span>{protectionText(item.reasons, reviewFields)}</span></li>)}</ul>}</>;
      break;
    }
    case 'purge': title = '已永久清除批次'; body = null; break;
  }
  const canUndo = receipt.kind === 'apply' && !!receipt.result.batch || receipt.kind === 'remove' && receipt.result.updated.length > 0;
  return <section className="cleanup-receipt" data-cleanup="receipt">
    <strong role="status">{title}</strong>
    {canUndo && onUndo && <Button className="quiet" data-cleanup="undo" aria-keyshortcuts="Control+Z Meta+Z" onClick={onUndo}><RotateCcw size={14} aria-hidden="true" />復原</Button>}
    {link && <a className="cleanup-batch-link" href={link}>到回收區查看<ArrowRight size={14} aria-hidden="true" /></a>}
    {body && <details className="cleanup-receipt-detail"><summary>操作明細</summary><div className="cleanup-receipt-lines" tabIndex={0} aria-label="操作結果明細">{body}</div></details>}
  </section>;
}

export function CleanupRowAction({ label, disabled, children }: { label: string; disabled: boolean; children: ReactNode }) {
  const id = useId();
  const menu = useRef<HTMLDivElement>(null);
  return <div className="cleanup-row-action">
    <Button className="quiet cleanup-more" popoverTarget={id} aria-label={label} title={label} disabled={disabled}>
      <Ellipsis size={16} aria-hidden="true" />
    </Button>
    <div id={id} ref={menu} className="cleanup-row-menu" popover="auto" aria-label={label} onClick={event => {
      if (event.target instanceof Element && event.target.closest('button')) menu.current?.hidePopover();
    }}>{children}</div>
  </div>;
}

export function CleanupRoom({ tab, children }: { tab: 'basket' | 'trash'; children: ReactNode }) {
  const root = useRef<HTMLDivElement>(null);
  const order = tab === 'basket' ? 0 : 1;
  const previous = useRef(order);
  useLayoutEffect(() => {
    if (previous.current === order) return;
    const direction = Math.sign(order - previous.current);
    previous.current = order;
    for (const element of root.current?.querySelectorAll<HTMLElement>(':scope > .cleanup-page > .cleanup-content, :scope > .cleanup-panel > .panel-content') ?? []) switchIn(element, direction);
  }, [order]);
  return <div ref={root} className="cleanup-room" data-cleanup={tab}>{children}</div>;
}

export function RoomFrame({ tab, status, lock, state, retry, children, panel, onUndo, action }: {
  tab: 'basket' | 'trash'; status: string; lock: string | null; state: OperationState; retry: () => void; children: ReactNode; panel: ReactNode; onUndo?: () => void; action?: ReactNode;
}) {
  const { meta } = useMeta();
  const undoLabel = state.receipt?.kind === 'apply' && state.receipt.result.batch ? actions.apply :
    state.receipt?.kind === 'remove' && state.receipt.result.updated.length ? actions.remove : null;
  const available = !!onUndo && !!undoLabel && tab === 'basket' && !lock && !state.pending;
  const owner = usePageUndo(available ? state.receipt : null, available, () => onUndo?.(), undoLabel);
  useCommandSection(owner.active ? { title: '清理籃', shortcuts: [{ keys: [shortcutLabel('Z')], label: '復原上一步清理' }] } : null, sectionLevel.page);
  return <>
    <section className="work-main cleanup-page" aria-label="清理與回收">
      <PageHeading name={status} title="清理與回收" tools={<Button className="quiet" onClick={retry} disabled={!!state.pending}>
        <RefreshCw size={16} aria-hidden="true" />重新讀取</Button>} />
      <SlidingSelection className="cleanup-tabs" role="tablist" aria-label="清理工作區">
        <a className="select-row" role="tab" href={href('cleanup')} aria-selected={tab === 'basket'} tabIndex={tab === 'basket' ? 0 : -1}><ListChecks size={16} aria-hidden="true" />清理籃</a>
        <a className="select-row" role="tab" href={href('cleanup', { tab: 'trash' })} aria-selected={tab === 'trash'} tabIndex={tab === 'trash' ? 0 : -1}><ArchiveRestore size={16} aria-hidden="true" />回收區</a>
      </SlidingSelection>
      {lock && <p className="cleanup-lock" data-cleanup="read-only"><LockKeyhole size={16} aria-hidden="true" />{lock}</p>}
      <div className={action ? 'cleanup-toolbox' : undefined}>
        <div className="cleanup-feedback">
          {state.pending ? <p role="status">正在{actions[state.pending]}…</p> : state.receipt ? <ReceiptView receipt={state.receipt} retry={retry}
            reviewFields={meta?.review_fields ?? []} onUndo={owner.active ? owner.undo : undefined} /> :
            null}
        </div>
        {action}
      </div>
      <div className="cleanup-content">{children}</div>
    </section>{panel}
  </>;
}
