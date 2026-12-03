import { useMemo, useState } from 'react';
import { ArrowUpLeft, Check, RotateCcw, Trash2 } from 'lucide-react';
import type { TrashBatch } from '@contract';
import { api } from '../../api';
import { useRead } from '../../api/hooks';
import { ArrowLink, Button, Empty, Loading, Panel, PanelHeading } from '../../design/ui';
import { href } from '../../routes';
import { bytes, fullDate, number } from '../../shared/format';
import { Failure } from '../../shared/ui';
import { PurgeConfirm } from './Confirm';
import { Digest, Pages, Paths, Size } from './Details';
import { freezePurge, gitStates, newestFirst, purgeInput, restoreInput } from './model';
import type { PurgeSheet } from './model';
import { RoomFrame } from './RoomFrame';
import type { RoomControls } from './RoomFrame';
import { readVersion } from './session';

function BatchFiles({ batch, enabled, restore, requestPurge }: { batch: TrashBatch; enabled: boolean; restore: (path?: string) => void; requestPurge: () => void }) {
  const restored = useMemo(() => new Set(batch.restored), [batch]);
  const remaining = batch.items.length - restored.size;
  return <article className="cleanup-batch" data-cleanup-batch={batch.id}>
    <div className="kicker">批次明細 / <time dateTime={batch.created_at}>{fullDate.format(new Date(batch.created_at))} UTC</time></div>
    <h2>{batch.reason || '未填寫批次備註'}</h2><code className="cleanup-batch-id">{batch.id}</code>
    <div className="cleanup-batch-actions"><Button className="primary" data-cleanup="restore-batch" disabled={!enabled || !remaining} onClick={() => restore()}>
      <RotateCcw size={16} aria-hidden="true" />整批還原</Button>
      <Button className="quiet cleanup-danger" data-cleanup="open-purge" disabled={!enabled} onClick={requestPurge}><Trash2 size={15} aria-hidden="true" />永久清除…</Button></div>
    <p className="cleanup-fine">還原會將素材與 Godot 附屬檔放回原路徑，保留清理籃標記；不會覆寫現有檔案。</p>
    <div className="cleanup-files-heading"><h3>批次檔案</h3><span>{number.format(remaining)} 件待還原 · {number.format(batch.items.length - remaining)} 件已還原 · 尚存 {bytes(batch.bytes)}</span></div>
    {batch.items.length === 0 ? <Empty title="批次沒有檔案" /> : <Pages items={batch.items} label="批次檔案">{page =>
      <ul className="cleanup-trash-files">{page.map(item => <li key={item.path} data-cleanup-path={item.path}>
        <div className="cleanup-trash-file"><div><strong><code>{item.path}</code></strong>
          <p className="cleanup-meta"><span className="cleanup-file-state" data-restored={restored.has(item.path)}>{restored.has(item.path) ? <><Check size={13} aria-hidden="true" />已還原</> : '待還原'}</span>
            {' · '}{item.git ? gitStates[item.git] : '無 Git 紀錄'}</p></div>
          <Size value={item.size} />{!restored.has(item.path) && <Button className="quiet cleanup-row-action" data-cleanup="restore-file" disabled={!enabled}
            aria-label={`還原 ${item.path}`} onClick={() => restore(item.path)}><ArrowUpLeft size={14} aria-hidden="true" />還原</Button>}</div>
        <Digest hash={item.sha256} /><Paths title="Godot 附屬檔" paths={item.sidecars} />
      </li>)}</ul>}</Pages>}
  </article>;
}

export function Trash({ session, state, lock, generation, batchId }: RoomControls & { batchId: string | null }) {
  const { resource, retry } = useRead('trash', []);
  const list = resource.state === 'ready' ? resource.data : null;
  const batches = useMemo(() => list ? newestFirst(list.batches) : [], [list]);
  const batch = batchId ? batches.find(entry => entry.id === batchId) : batches[0];
  const version = list ? readVersion(list, generation) : null;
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
  const panel = <Panel label="回收批次索引" className="cleanup-panel"><PanelHeading kicker="回收紀錄 / 07">批次索引</PanelHeading>
    {list ? <><div className="cleanup-total"><span>回收區目前占用</span><strong>{bytes(list.bytes)}</strong>
      {list.bytes >= 1024 && <small>{number.format(list.bytes)} B</small>}
      <small>{number.format(batches.length)} 個批次 · 最新在前</small></div>
      {batches.length > 0 && <nav aria-label="選擇回收批次"><Pages items={batches} label="回收批次">{page => <ol className="cleanup-batch-index">
        {page.map(entry => <li key={entry.id}><a data-cleanup-select={entry.id} aria-current={entry.id === batch?.id ? 'page' : undefined}
          href={href('cleanup', { tab: 'trash', batch: entry.id })}><time dateTime={entry.created_at}>{fullDate.format(new Date(entry.created_at))} UTC</time>
          <b>{entry.reason || '未填寫批次備註'}</b><code>{entry.id}</code><span>共 {number.format(entry.items.length)} 件 · 尚存 {bytes(entry.bytes)}</span></a></li>)}
      </ol>}</Pages></nav>}
      <p className="cleanup-fine">回收區保留原路徑與檔案指紋。永久清除前必須輸入完整批次編號。</p></> :
      <p className="cleanup-fine">讀取回收區後，這裡會依時間列出批次。</p>}
    </Panel>;
  return <RoomFrame tab="trash" lock={lock} state={state} retry={retry} panel={panel}>
    {!list ? resource.state === 'error' ? <Failure error={resource.error} retry={retry} /> : <Loading>讀取回收區…</Loading> :
      batch ? <BatchFiles key={batch.id} batch={batch} enabled={enabled} restore={restore} requestPurge={() => {
        if (enabled && version) confirm({ version, sheet: freezePurge(batch) });
      }} /> : batches.length ? <Empty title="找不到這個回收批次">它可能已被永久清除。<br /><ArrowLink to={href('cleanup', { tab: 'trash' })}>查看最新批次</ArrowLink></Empty> :
      <Empty title="回收區是空的">從清理籃確認移入後，這裡會保留可還原的批次。<br /><ArrowLink to={href('cleanup')}>查看清理籃</ArrowLink></Empty>}
    {confirmation && <PurgeConfirm sheet={confirmation.sheet} blocked={blocked} close={() => confirm(null)} submit={purge} refresh={() => { confirm(null); retry(); }} />}
  </RoomFrame>;
}
