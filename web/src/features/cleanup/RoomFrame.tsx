import { useId, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { CleanupSkip } from '@contract';
import { Ellipsis, RefreshCw } from 'lucide-react';
import { errorMessage, useMeta } from '../../api/hooks';
import type { Resource } from '../../api/hooks';
import { Button, PageHeading } from '../../design/ui';
import { t } from '../../i18n';
import { AccessNote } from '../../shared/AccessNote';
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

export function ReceiptView({ receipt, retry }: { receipt: Receipt; retry: () => void }) {
  if (receipt.kind === 'failure') return <section className="cleanup-receipt failure" data-cleanup="receipt" role="alert">
    <h3>{t.cleanup.receipt.failed(actions[receipt.action])}</h3><p>{errorMessage(receipt.error)}</p>
    <Button onClick={retry}><RefreshCw size={16} aria-hidden="true" />{t.cleanup.receipt.refreshList}</Button>
  </section>;
  const title = receipt.kind === 'restore'
    ? receipt.result.restored.length ? t.cleanup.receipt.restored(receipt.result.restored.length) : t.cleanup.receipt.noneRestored
    : receipt.all ? t.cleanup.receipt.purgedAll : t.cleanup.receipt.purged;
  const body = receipt.kind === 'restore' && (receipt.result.restored.length > 0 || receipt.result.skipped.length > 0)
    ? <>{receipt.result.restored.length > 0 && <ul>{receipt.result.restored.map(path => <li key={path}><code data-copy-path={path} tabIndex={0}>{path}</code></li>)}</ul>}
      <Skips items={receipt.result.skipped} /></> : null;
  return <section className="cleanup-receipt" data-cleanup="receipt">
    <strong role="status">{title}</strong>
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

export function CleanupRoom({ children }: { children: ReactNode }) {
  return <div className="cleanup-room" data-cleanup="trash">{children}</div>;
}

export function RoomFrame({ status, lock, state, retry, children, panel }: {
  status: string; lock: string | null; state: OperationState; retry: () => void; children: ReactNode; panel: ReactNode;
}) {
  const { meta } = useMeta();
  return <>
    <section className="work-main cleanup-page" aria-label={t.cleanup.title}>
      <PageHeading name={status} title={t.cleanup.title} tools={<Button className="quiet" onClick={retry} disabled={!!state.pending}>
        <RefreshCw size={16} aria-hidden="true" />{t.cleanup.receipt.refresh}</Button>} />
      {lock && <AccessNote meta={meta} data-cleanup="read-only" />}
      <div className="cleanup-feedback">
        {state.pending ? <p role="status">{t.cleanup.receipt.pending(actions[state.pending])}</p> : state.receipt ? <ReceiptView receipt={state.receipt} retry={retry} /> : null}
      </div>
      <div className="cleanup-content">{children}</div>
    </section>{panel}
  </>;
}
