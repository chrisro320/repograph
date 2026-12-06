import { useMemo, useRef, useState } from 'react';
import { ArrowUpLeft, Check, RotateCcw, Trash2 } from 'lucide-react';
import type { TrashBatch } from '@contract';
import { api } from '../../api';
import { useRead } from '../../api/hooks';
import { useSwitchMotion } from '../../design/motion';
import { ArrowLink, Button, Empty, Panel, PanelHeading, Skeleton } from '../../design/ui';
import { href } from '../../routes';
import { bytes, fullDate, number } from '../../shared/format';
import { Failure } from '../../shared/ui';
import { SlidingSelection } from '../../shared/SlidingSelection';
import { PurgeConfirm } from './Confirm';
import { Pages, Paths, Size } from './Details';
import { freezePurge, gitStates, newestFirst, purgeInput, restoreInput } from './model';
import type { PurgeSheet } from './model';
import { RoomFrame, useCleanupRead } from './RoomFrame';
import type { RoomControls } from './RoomFrame';
import { readVersion } from './session';

function BatchFiles({ batch, enabled, restore, requestPurge }: { batch: TrashBatch; enabled: boolean; restore: (path?: string) => void; requestPurge: () => void }) {
  const restored = useMemo(() => new Set(batch.restored), [batch]);
  const remaining = batch.items.length - restored.size;
  return <article className="cleanup-batch" data-cleanup-batch={batch.id}>
    <div className="kicker">移入時間 · <time dateTime={batch.created_at}>{fullDate.format(new Date(batch.created_at))}</time></div>
    <h2>{batch.reason || '清理籃整理'}</h2>
    <div className="cleanup-batch-actions"><Button className="primary" data-cleanup="restore-batch" disabled={!enabled || !remaining} onClick={() => restore()}>
      <RotateCcw size={16} aria-hidden="true" />{remaining ? `還原這批 ${number.format(remaining)} 件` : '這批已全部還原'}</Button>
      <Button className="quiet cleanup-danger" data-cleanup="open-purge" disabled={!enabled} onClick={requestPurge}><Trash2 size={15} aria-hidden="true" />永久清除…</Button></div>
    <p className="cleanup-fine">不會覆寫原處的新檔案；還原後可回清理籃繼續整理。</p>
    <div className="cleanup-files-heading"><h3>找回單一檔案</h3><span>{number.format(remaining)} 件仍在回收區 · {number.format(batch.items.length - remaining)} 件已還原</span></div>
    {batch.items.length === 0 ? <Empty title="批次沒有檔案" /> : <Pages items={batch.items} label="批次檔案">{page =>
      <ul className="cleanup-trash-files">{page.map(item => <li key={item.path} data-cleanup-path={item.path}>
        <div className="cleanup-trash-file"><div className="cleanup-trash-file-name"><strong>{item.path.slice(item.path.lastIndexOf('/') + 1)}</strong>
          <code className="cleanup-path">{item.path}</code></div>
          <Size value={item.size} /><Button className="quiet cleanup-row-action" data-cleanup="restore-file" disabled={!enabled || restored.has(item.path)}
            aria-label={`${restored.has(item.path) ? '已還原' : '還原'} ${item.path}`} onClick={() => restore(item.path)}>
            {restored.has(item.path) ? <><Check size={14} aria-hidden="true" />已還原</> : <><ArrowUpLeft size={14} aria-hidden="true" />還原</>}</Button></div>
        {(item.git || item.sidecars.length > 0) && <details className="cleanup-trash-file-details"><summary>檔案細節</summary>
          {item.git && <p className="cleanup-meta">{gitStates[item.git]}</p>}<Paths title="附屬檔" paths={item.sidecars} />
        </details>}
      </li>)}</ul>}</Pages>}
  </article>;
}

export function Trash({ session, state, lock, generation, batchId }: RoomControls & { batchId: string | null }) {
  const { resource, retry } = useRead('trash', []);
  const list = useCleanupRead(resource);
  const batches = useMemo(() => list ? newestFirst(list.batches) : [], [list]);
  const index = batchId ? batches.findIndex(entry => entry.id === batchId) : 0;
  const batch = batches[index];
  const content = useRef<HTMLDivElement>(null);
  useSwitchMotion(content, batch?.id ?? (list ? batches.length ? `missing:${batchId}` : 'empty' : undefined), batch ? index : undefined);
  const version = resource.state === 'ready' ? readVersion(resource.data, generation) : null;
  const [confirmation, confirm] = useState<{ version: string; sheet: PurgeSheet } | null>(null);
  const enabled = !lock && session.canStart(version);
  const blocked = lock ?? (!enabled || confirmation?.version !== version || batch?.id !== confirmation?.sheet.id ?
    '批次或回收清單已更新，請重新核對剩餘檔案。先前輸入的確認不會送出。' : null);
  function restore(path?: string) {
    if (!enabled || !version || !batch) return;
    const input = restoreInput(batch, path);
    if (input) void session.run('restore', version, async () => ({ kind: 'restore', batch: input.batch_id, result: await api.restoreTrash(input) }));
  }
  function purge(typed: string) {
    if (!confirmation || blocked || !session.canStart(confirmation.version)) return;
    const input = purgeInput(confirmation.sheet, typed);
    if (!input) return;
    confirm(null);
    void session.run('purge', confirmation.version, async () => ({ kind: 'purge', batch: (await api.purgeTrash(input)).purged }));
  }
  const panel = <Panel label="回收紀錄" className="cleanup-panel"><PanelHeading kicker="回收區">依時間找檔案</PanelHeading>
    {list ? <><div className="cleanup-total"><span>目前占用</span><strong>{bytes(list.bytes)}</strong>
      <small>{number.format(batches.length)} 批 · 最新在前</small></div>
      {batches.length > 0 && <SlidingSelection as="nav" aria-label="選擇回收批次" options=".select-row"><Pages items={batches} label="回收批次">{page => <ol className="cleanup-batch-index">
        {page.map(entry => <li key={entry.id}><a className="select-row" data-cleanup-select={entry.id} aria-current={entry.id === batch?.id ? 'page' : undefined}
          href={href('cleanup', { tab: 'trash', batch: entry.id })}><time dateTime={entry.created_at}>{fullDate.format(new Date(entry.created_at))}</time>
          <b>{entry.reason || '清理籃整理'}</b><span>{number.format(entry.items.length - entry.restored.length)} 件仍在回收區 · {bytes(entry.bytes)}</span></a></li>)}
      </ol>}</Pages></SlidingSelection>}
      <p className="cleanup-fine">可還原單一檔案，不必把同批的檔案全部放回去。</p></> :
      <p className="cleanup-fine">讀取回收區後，這裡會依時間列出批次。</p>}
    </Panel>;
  return <RoomFrame tab="trash" lock={lock} state={state} retry={retry} panel={panel}>
    <div ref={list ? content : undefined}>{!list ? resource.state === 'error' ? <Failure error={resource.error} retry={retry} /> : <Skeleton variant="rows" thumb count={5} label="讀取回收區…" /> :
      batch ? <BatchFiles key={batch.id} batch={batch} enabled={enabled} restore={restore} requestPurge={() => {
        if (enabled && version) confirm({ version, sheet: freezePurge(batch) });
      }} /> : batches.length ? <Empty title="找不到這個回收批次">它可能已被永久清除。<br /><ArrowLink to={href('cleanup', { tab: 'trash' })}>查看最新批次</ArrowLink></Empty> :
      <Empty title="回收區是空的">從清理籃移過來的檔案會留在這裡，直到你還原或永久清除。<br /><ArrowLink to={href('cleanup')}>查看清理籃</ArrowLink></Empty>}</div>
    {confirmation && <PurgeConfirm sheet={confirmation.sheet} blocked={blocked} close={() => confirm(null)} submit={purge} refresh={() => { confirm(null); retry(); }} />}
  </RoomFrame>;
}
