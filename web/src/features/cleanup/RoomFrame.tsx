import { useId, useLayoutEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { CleanupSkip, ReviewField } from '@contract';
import { ArchiveRestore, ArrowRight, Ellipsis, ListChecks, LockKeyhole, RefreshCw, RotateCcw } from 'lucide-react';
import { errorMessage, useMeta } from '../../api/hooks';
import type { Resource } from '../../api/hooks';
import { switchIn } from '../../design/motion';
import { Button, PageHeading } from '../../design/ui';
import { t } from '../../i18n';
import { href } from '../../routes';
import { protectionText } from '../../shared/protection';
import { SlidingSelection } from '../../shared/SlidingSelection';
import { sectionLevel, useCommandSection } from '../../shared/commandRegistry';
import { shortcutLabel } from '../../shared/shortcuts';
import { usePageUndo } from '../../shared/pageUndo';
import { skipReasons } from './model';
import type { Action, CleanupSession, OperationState, Receipt } from './session';

export interface RoomControls { lock: string | null; generation: number; session: CleanupSession; state: OperationState }
const actions = t.cleanup.receipt.actions satisfies Record<Action, string>;

export function useCleanupRead<T>(resource: Resource<T>) {
  const [last, setLast] = useState<T | null>(null);
  if (resource.state === 'ready') {
    if (last !== resource.data) setLast(resource.data);
    return resource.data;
  }
  return resource.state === 'loading' ? last : null;
}

function Skips({ items }: { items: CleanupSkip[] }) {
  return items.length > 0 && <><h4>{t.cleanup.receipt.skipped(items.length)}</h4><ul>{items.map(item =>
    <li key={item.path}><code data-copy-path={item.path} tabIndex={0}>{item.path}</code><span>{skipReasons[item.reason]}</span></li>)}</ul></>;
}

export function ReceiptView({ receipt, retry, reviewFields, onUndo }: { receipt: Receipt; retry: () => void; reviewFields: ReviewField[]; onUndo?: () => void }) {
  if (receipt.kind === 'failure') return <section className="cleanup-receipt failure" data-cleanup="receipt" role="alert">
    <h3>{t.cleanup.receipt.failed(actions[receipt.action])}</h3><p>{errorMessage(receipt.error)}</p>
    <p>{t.cleanup.receipt.changedList}</p>
    <Button onClick={retry}><RefreshCw size={16} aria-hidden="true" />{t.cleanup.receipt.refreshList}</Button>
  </section>;
  let title: string, body: ReactNode, link: string | null = null;
  switch (receipt.kind) {
    case 'apply': {
      const { batch, skipped } = receipt.result;
      title = batch ? t.cleanup.receipt.moved(batch.items.length) : t.cleanup.receipt.noneMoved;
      if (batch) link = href('cleanup', { tab: 'trash', batch: batch.id });
      body = <>{batch && <ul>{batch.items.map(item => <li key={item.path}><code data-copy-path={item.path} tabIndex={0}>{item.path}</code></li>)}</ul>}
        <Skips items={skipped} /></>;
      break;
    }
    case 'restore': {
      const { restored, skipped } = receipt.result;
      title = restored.length ? t.cleanup.receipt.restored(restored.length) : t.cleanup.receipt.noneRestored;
      body = <>
        {restored.length > 0 && <ul>{restored.map(path => <li key={path}><code data-copy-path={path} tabIndex={0}>{path}</code></li>)}</ul>}
        <Skips items={skipped} /></>;
      break;
    }
    case 'remove': {
      const { updated, rejected } = receipt.result;
      title = updated.length ? t.cleanup.receipt.unmarked(updated.length) : t.cleanup.receipt.unchangedBasket;
      body = <>{updated.length > 0 && <><p>{t.cleanup.receipt.removed}</p>
        <ul>{updated.map(path => <li key={path}><code data-copy-path={path} tabIndex={0}>{path}</code></li>)}</ul></>}
        {rejected.length > 0 && <><h4>{t.cleanup.receipt.unchanged(rejected.length)}</h4><ul>{rejected.map(item =>
          <li key={item.path}><code data-copy-path={item.path} tabIndex={0}>{item.path}</code><span>{protectionText(item.reasons, reviewFields)}</span></li>)}</ul></>}</>;
      break;
    }
    case 'relabel': {
      const { updated, rejected } = receipt.result;
      title = updated.length ? t.cleanup.receipt.relabeled(updated.length) : t.cleanup.receipt.noneRelabeled;
      body = <>{updated.length > 0 && <ul>{updated.map(path => <li key={path}><code data-copy-path={path} tabIndex={0}>{path}</code></li>)}</ul>}
        {rejected.length > 0 && <ul>{rejected.map(item => <li key={item.path}><code data-copy-path={item.path} tabIndex={0}>{item.path}</code><span>{protectionText(item.reasons, reviewFields)}</span></li>)}</ul>}</>;
      break;
    }
    case 'purge': title = t.cleanup.receipt.purged; body = null; break;
  }
  const canUndo = receipt.kind === 'apply' && !!receipt.result.batch || receipt.kind === 'remove' && receipt.result.updated.length > 0;
  return <section className="cleanup-receipt" data-cleanup="receipt">
    <strong role="status">{title}</strong>
    {canUndo && onUndo && <Button className="quiet" data-cleanup="undo" aria-keyshortcuts="Control+Z Meta+Z" onClick={onUndo}><RotateCcw size={14} aria-hidden="true" />{t.common.undo}</Button>}
    {link && <a className="cleanup-batch-link" href={link}>{t.cleanup.receipt.viewTrash}<ArrowRight size={14} aria-hidden="true" /></a>}
    {body && <details className="cleanup-receipt-detail"><summary>{t.cleanup.receipt.details}</summary><div className="cleanup-receipt-lines" tabIndex={0} aria-label={t.cleanup.receipt.resultDetails}>{body}</div></details>}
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
    previous.current = order;
    for (const element of root.current?.querySelectorAll<HTMLElement>(':scope > .cleanup-page > .cleanup-content, :scope > .cleanup-panel > .panel-content') ?? []) switchIn(element);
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
  useCommandSection(owner.active ? { title: t.cleanup.basket, shortcuts: [{ keys: [shortcutLabel('Z')], label: t.cleanup.receipt.undoCleanup }] } : null, sectionLevel.page);
  return <>
    <section className="work-main cleanup-page" aria-label={t.cleanup.title}>
      <PageHeading name={status} title={t.cleanup.title} tools={<Button className="quiet" onClick={retry} disabled={!!state.pending}>
        <RefreshCw size={16} aria-hidden="true" />{t.cleanup.receipt.refresh}</Button>} />
      <SlidingSelection className="cleanup-tabs" role="tablist" aria-label={t.cleanup.receipt.workspace}>
        <a className="select-row" role="tab" href={href('cleanup')} aria-selected={tab === 'basket'} tabIndex={tab === 'basket' ? 0 : -1}><ListChecks size={16} aria-hidden="true" />{t.cleanup.basket}</a>
        <a className="select-row" role="tab" href={href('cleanup', { tab: 'trash' })} aria-selected={tab === 'trash'} tabIndex={tab === 'trash' ? 0 : -1}><ArchiveRestore size={16} aria-hidden="true" />{t.cleanup.trash}</a>
      </SlidingSelection>
      {lock && <p className="cleanup-lock" data-cleanup="read-only"><LockKeyhole size={16} aria-hidden="true" />{lock}</p>}
      <div className={action ? 'cleanup-toolbox' : undefined}>
        <div className="cleanup-feedback">
          {state.pending ? <p role="status">{t.cleanup.receipt.pending(actions[state.pending])}</p> : state.receipt ? <ReceiptView receipt={state.receipt} retry={retry}
            reviewFields={meta?.review_fields ?? []} onUndo={owner.active ? owner.undo : undefined} /> :
            null}
        </div>
        {action}
      </div>
      <div className="cleanup-content">{children}</div>
    </section>{panel}
  </>;
}
