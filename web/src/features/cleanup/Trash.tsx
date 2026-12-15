import { useMemo, useRef, useState } from 'react';
import { ArchiveRestore, ArrowUpLeft, Check, RotateCcw, Trash2 } from 'lucide-react';
import type { TrashBatch } from '@contract';
import { api } from '../../api';
import { useRead } from '../../api/hooks';
import { useSwitchMotion } from '../../design/motion';
import { ArrowLink, Button, Empty, Panel, PanelHeading, Skeleton } from '../../design/ui';
import { t } from '../../i18n';
import { href } from '../../routes';
import { bytes, fullDate } from '../../shared/format';
import { Failure } from '../../shared/ui';
import { SlidingSelection } from '../../shared/SlidingSelection';
import { PurgeConfirm } from './Confirm';
import { Pages, Paths, Size } from './Details';
import { displayCleanupReason, freezePurge, gitStates, newestFirst, purgeBatches, restoreInput } from './model';
import type { PurgeSheet } from './model';
import { CleanupRowAction, RoomFrame, useCleanupRead } from './RoomFrame';
import type { RoomControls } from './RoomFrame';
import { readVersion } from './session';

function BatchFiles({ batch, enabled, restore, requestPurge }: { batch: TrashBatch; enabled: boolean; restore: (path?: string) => void; requestPurge: () => void }) {
  const restored = useMemo(() => new Set(batch.restored), [batch]);
  const remaining = batch.items.length - restored.size;
  return <article className="cleanup-batch" data-cleanup-batch={batch.id}>
    <div className="kicker">{t.cleanup.trashView.movedAt}<time dateTime={batch.created_at}>{fullDate.format(new Date(batch.created_at))}</time></div>
    <h2>{displayCleanupReason(batch.reason)}</h2>
    <div className="cleanup-batch-actions"><Button className="primary" data-cleanup="restore-batch" disabled={!enabled || !remaining} onClick={() => restore()}>
      <RotateCcw size={16} aria-hidden="true" />{remaining ? t.cleanup.trashView.restoreBatch(remaining) : t.cleanup.trashView.allRestored}</Button>
      <Button className="quiet cleanup-danger" data-cleanup="open-purge" disabled={!enabled} onClick={requestPurge}><Trash2 size={16} aria-hidden="true" />{t.cleanup.trashView.purge}</Button></div>
    <div className="cleanup-files-heading"><h3>{t.cleanup.trashView.restoreSingle}</h3><span>{t.cleanup.trashView.batchCounts(remaining, batch.items.length - remaining)}</span></div>
    {batch.items.length === 0 ? <Empty title={t.cleanup.trashView.emptyBatch} /> : <Pages items={batch.items} label={t.cleanup.trashView.batchFiles}>{page =>
      <ul className="cleanup-trash-files">{page.map(item => <li key={item.path} data-cleanup-path={item.path}>
        <div className="cleanup-trash-file" data-copy-path={item.path} tabIndex={0}><div className="cleanup-trash-file-name"><strong>{item.path.slice(item.path.lastIndexOf('/') + 1)}</strong>
          <code className="cleanup-path">{item.path}</code></div>
          <Size value={item.size} />
          {restored.has(item.path) ? <span className="cleanup-restored"><Check size={14} aria-hidden="true" />{t.cleanup.trashView.restored}</span>
            : <CleanupRowAction disabled={!enabled} label={t.cleanup.rowActions(item.path.split('/').at(-1) ?? '')}>
              <Button className="quiet" data-cleanup="restore-file" aria-label={t.cleanup.trashView.restorePath(item.path)} onClick={() => restore(item.path)}>
                <ArrowUpLeft size={14} aria-hidden="true" />{t.cleanup.trashView.restore}</Button>
            </CleanupRowAction>}</div>
        {(item.git || item.sidecars.length > 0) && <details className="cleanup-trash-file-details"><summary>{t.cleanup.trashView.fileDetails}</summary>
          {item.git && <p className="cleanup-meta">{gitStates[item.git]}</p>}<Paths title={t.cleanup.sidecars} paths={item.sidecars} />
        </details>}
      </li>)}</ul>}</Pages>}
  </article>;
}

export function Trash({ session, state, lock, generation, batchId }: RoomControls & { batchId: string | null }) {
  const { resource, retry } = useRead('trash', []);
  const list = useCleanupRead(resource);
  const batches = useMemo(() => list ? newestFirst(list.batches) : [], [list]);
  const batch = batches.find(entry => entry.id === batchId) ?? batches[0];
  const content = useRef<HTMLDivElement>(null);
  useSwitchMotion(content, batch?.id ?? (list ? 'empty' : undefined));
  const version = resource.state === 'ready' ? readVersion(resource.data, generation) : null;
  const [confirmation, confirm] = useState<{ version: string; sheet: PurgeSheet } | null>(null);
  const enabled = !lock && session.canStart(version);
  const blocked = lock ?? (!enabled || confirmation?.version !== version || (!confirmation?.sheet.all && batch?.id !== confirmation?.sheet.ids[0]) ?
    t.cleanup.trashView.stale : null);
  function restore(path?: string) {
    if (!enabled || !version || !batch) return;
    const input = restoreInput(batch, path);
    if (input) void session.run('restore', version, async () => ({ kind: 'restore', batch: input.batch_id, result: await api.restoreTrash(input) }));
  }
  function purge() {
    if (!confirmation || blocked || !session.canStart(confirmation.version)) return;
    const { sheet, version: confirmedVersion } = confirmation;
    confirm(null);
    void session.run('purge', confirmedVersion, async () => {
      try {
        await purgeBatches(sheet, input => api.purgeTrash(input));
        return { kind: 'purge', all: sheet.all };
      } catch (error) {
        retry();
        throw error;
      }
    });
  }
  const panel = <Panel label={t.cleanup.trashView.history} className="cleanup-panel"><PanelHeading kicker={t.cleanup.trash}>{t.cleanup.trashView.findByTime}</PanelHeading>
    {list && <><div className="cleanup-total"><span>{t.cleanup.trashView.occupied}</span><strong>{bytes(list.bytes)}</strong>
      <small>{t.cleanup.trashView.batchesNewest(batches.length)}</small></div>
      {batches.length > 0 && <Button className="quiet cleanup-danger cleanup-empty-trash" data-cleanup="open-purge-all" disabled={!enabled}
        onClick={() => { if (enabled && version) confirm({ version, sheet: freezePurge(batches, true) }); }}><Trash2 size={16} aria-hidden="true" />{t.cleanup.trashView.emptyTrash}</Button>}
      {batches.length > 0 && <SlidingSelection as="nav" aria-label={t.cleanup.trashView.selectBatch} options=".select-row"><Pages items={batches} label={t.cleanup.trashView.batches}>{page => <ol className="cleanup-batch-index">
        {page.map(entry => <li key={entry.id}><a className="select-row" data-cleanup-select={entry.id} aria-current={entry.id === batch?.id ? 'page' : undefined}
          href={href('cleanup', { batch: entry.id })}><time dateTime={entry.created_at}>{fullDate.format(new Date(entry.created_at))}</time>
          <b>{displayCleanupReason(entry.reason)}</b><span>{t.cleanup.trashView.remainingSize(entry.items.length - entry.restored.length, bytes(entry.bytes))}</span></a></li>)}
      </ol>}</Pages></SlidingSelection>}
      </>}
    </Panel>;
  return <RoomFrame status={list ? t.cleanup.trashView.status(batches.length) : t.cleanup.trash} lock={lock} state={state} retry={retry} panel={panel}>
    <div ref={list ? content : undefined}>{!list ? resource.state === 'error' ? <Failure error={resource.error} retry={retry} /> : <Skeleton variant="rows" thumb count={5} label={t.cleanup.trashView.loading} /> :
      batch ? <BatchFiles key={batch.id} batch={batch} enabled={enabled} restore={restore} requestPurge={() => {
        if (enabled && version) confirm({ version, sheet: freezePurge([batch], false) });
      }} /> : <Empty page icon={ArchiveRestore} title={t.cleanup.trashView.empty} action={<ArrowLink to={href('assets')}>{t.cleanup.trashView.gallery}</ArrowLink>} />}</div>
    {confirmation && <PurgeConfirm sheet={confirmation.sheet} blocked={blocked} close={() => confirm(null)} submit={purge} refresh={() => { confirm(null); retry(); }} />}
  </RoomFrame>;
}
