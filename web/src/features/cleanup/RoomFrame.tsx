import type { ReactNode } from 'react';
import type { CleanupSkip, ReviewField } from '@contract';
import { ArchiveRestore, ArrowRight, ListChecks, LockKeyhole, RefreshCw } from 'lucide-react';
import { errorMessage, useMeta } from '../../api/hooks';
import { Button, Loading, PageHeading } from '../../design/ui';
import { href } from '../../routes';
import { number } from '../../shared/format';
import { protectionText } from '../../shared/protection';
import { skipReasons } from './model';
import type { Action, CleanupSession, OperationState, Receipt } from './session';

export interface RoomControls { lock: string | null; generation: number; session: CleanupSession; state: OperationState }
const actions = { apply: '移入回收區', remove: '移出清理籃', restore: '還原檔案', purge: '永久清除批次' } satisfies Record<Action, string>;

function Skips({ items }: { items: CleanupSkip[] }) {
  return items.length > 0 && <><h4>已跳過 · {number.format(items.length)} 件</h4><ul>{items.map(item =>
    <li key={item.path}><code>{item.path}</code><span>{skipReasons[item.reason]}</span></li>)}</ul></>;
}

export function ReceiptView({ receipt, retry, reviewFields }: { receipt: Receipt; retry: () => void; reviewFields: ReviewField[] }) {
  if (receipt.kind === 'failure') return <section className="cleanup-receipt failure" data-cleanup="receipt" role="alert">
    <h3>無法確認「{actions[receipt.action]}」的結果</h3><p>{errorMessage(receipt.error)}</p>
    <p>請重新讀取清單，再核對要操作的檔案。不會自動重送。</p>
    <Button onClick={retry}><RefreshCw size={15} aria-hidden="true" />重新讀取清單</Button>
  </section>;
  let title: string, body: ReactNode;
  switch (receipt.kind) {
    case 'apply': {
      const { batch, skipped } = receipt.result;
      title = batch ? `已移入回收區 · ${number.format(batch.items.length)} 件` : '沒有檔案移入回收區';
      body = <>{batch && <><a className="cleanup-batch-link" href={href('cleanup', { tab: 'trash', batch: batch.id })}>
        查看批次 <code>{batch.id}</code><ArrowRight size={14} aria-hidden="true" /></a>
        <ul>{batch.items.map(item => <li key={item.path}><code>{item.path}</code></li>)}</ul></>}
        <Skips items={skipped} /></>;
      break;
    }
    case 'restore': {
      const { restored, skipped } = receipt.result;
      title = restored.length ? `已還原 · ${number.format(restored.length)} 件` : '沒有檔案還原';
      body = <><p>批次 <code>{receipt.batch}</code></p>
        {restored.length > 0 && <ul>{restored.map(path => <li key={path}><code>{path}</code></li>)}</ul>}
        <Skips items={skipped} /></>;
      break;
    }
    case 'remove': {
      const { updated, rejected } = receipt.result;
      title = updated.length ? `已移出清理籃 · ${number.format(updated.length)} 件` : '清理籃未變更';
      body = <>{updated.length > 0 && <><p>只取消清理標記，檔案仍在原處。</p>
        <ul>{updated.map(path => <li key={path}><code>{path}</code></li>)}</ul></>}
        {rejected.length > 0 && <><h4>未變更 · {number.format(rejected.length)} 件</h4><ul>{rejected.map(item =>
          <li key={item.path}><code>{item.path}</code><span>{protectionText(item.reasons, reviewFields)}</span></li>)}</ul></>}</>;
      break;
    }
    case 'purge': title = '已永久清除批次'; body = <code>{receipt.batch}</code>; break;
  }
  return <section className="cleanup-receipt" data-cleanup="receipt" role="status"><div className="kicker">最近操作</div>
    <h3>{title}</h3><div className="cleanup-receipt-lines" tabIndex={0} aria-label="操作結果明細">{body}</div></section>;
}

export function RoomFrame({ tab, lock, state, retry, children, panel }: {
  tab: 'basket' | 'trash'; lock: string | null; state: OperationState; retry: () => void; children: ReactNode; panel: ReactNode;
}) {
  const { meta } = useMeta();
  return <div className="cleanup-room" data-cleanup={tab}>
    <section className="work-main cleanup-page" aria-label="清理與回收">
      <PageHeading index="07" name="素材整理" title="清理與回收" tools={<Button className="quiet" onClick={retry} disabled={!!state.pending}>
        <RefreshCw size={15} aria-hidden="true" />重新讀取</Button>} />
      <nav className="cleanup-tabs" aria-label="清理工作區">
        <a href={href('cleanup')} aria-current={tab === 'basket' ? 'page' : undefined}><ListChecks size={16} aria-hidden="true" />清理籃</a>
        <a href={href('cleanup', { tab: 'trash' })} aria-current={tab === 'trash' ? 'page' : undefined}><ArchiveRestore size={16} aria-hidden="true" />回收區</a>
      </nav>
      {lock && <p className="cleanup-lock" data-cleanup="read-only"><LockKeyhole size={16} aria-hidden="true" />{lock}</p>}
      {state.pending ? <Loading>正在{actions[state.pending]}，請稍候…</Loading> : state.receipt && <ReceiptView receipt={state.receipt} retry={retry} reviewFields={meta?.review_fields ?? []} />}
      {children}
    </section>{panel}
  </div>;
}
