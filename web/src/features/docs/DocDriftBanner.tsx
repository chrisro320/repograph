import { useLayoutEffect, useState } from 'react';
import { ArrowUpRight, CircleAlert, Sparkles } from 'lucide-react';
import type { DriftFinding } from '@contract';
import { api } from '../../api';
import { errorMessage, useHeld, useRead } from '../../api/hooks';
import { Button } from '../../design/ui';
import { href } from '../../routes';
import { openAssistant } from '../../shared/assistantStore';
import { useBackgroundRead } from '../../shared/backgroundRead';
import { driftCopy } from '../../shared/driftFindings';
import type { ManageNotice } from '../../shared/manageNotice';
import { PendingStatus, useDelayedPending } from '../../shared/PendingStatus';
import '../../shared/dependencyEvidence.css';

export type DriftNotice = ManageNotice & { batch?: string };

type Rename = Extract<DriftFinding, { kind: 'renamed' }>;

export function DocDriftBanner({ path, writable, canDismiss, askable, undoing, onNotice }: {
  path: string; writable: boolean; canDismiss: boolean; askable: boolean; undoing: boolean; onNotice: (notice: DriftNotice) => void;
}) {
  const { resource, retry, fetching } = useRead('drift', [path]);
  const [saving, setSaving] = useState<Rename | true | null>(null);
  const report = resource.state === 'ready' ? resource.data : null;
  const pending = fetching || resource.state === 'loading' || report?.state === 'pending' || report?.state === 'running';
  const failed = resource.state === 'error' || report?.state === 'error';
  useBackgroundRead(report?.state === 'pending' || report?.state === 'running', retry);
  const held = useHeld(report?.state === 'ready' ? { state: 'ready', data: report } : { state: 'loading' });
  const settled = held.state === 'ready' ? held.data : null;
  const doc = settled?.docs.find(item => item.path === path && item.findings.length > 0);
  const [leaving, setLeaving] = useState(doc);
  useLayoutEffect(() => { if (doc) setLeaving(doc); }, [doc]);
  const shown = doc ?? leaving;
  const busy = saving !== null || undoing;
  const showPending = useDelayedPending(pending || busy);

  async function write(rename?: Rename) {
    if (!doc || busy || pending || failed) return;
    setSaving(rename ?? true);
    try {
      if (rename) {
        if (!doc.sha256) return;
        const result = await api.rewriteDrift({ path, sha256: doc.sha256, old_path: rename.old_path, new_path: rename.new_path });
        onNotice({ message: '已更新文件中的路徑。', undoable: true, batch: result.batch_id });
      } else {
        await api.dismissDrift({ path, basis: doc.basis, dismissed: true });
        onNotice({ message: '已確認這份文件的提醒。相關內容變動時會再次提醒。', undoable: true });
      }
    } catch (failure) {
      onNotice({ message: errorMessage(failure), undoable: false, tone: 'error' });
      retry();
    } finally { setSaving(null); }
  }

  return <>
    {failed ? <div className="pending-status doc-drift-error" role="status">目前無法檢查文件。<button className="plain-link" type="button" onClick={retry}>重試</button></div>
      : <PendingStatus show={showPending} label={undoing ? '正在復原變更…' : saving === true ? '正在確認…' : saving ? '正在更新路徑…' : '正在檢查文件是否需要更新…'} />}
    <div className="doc-drift-frame" data-open={!!doc || undefined} inert={!doc}>
      <div>{shown && <aside className="doc-relation doc-drift" aria-label="文件過期">
    <header><CircleAlert size={16} aria-hidden="true" /><h2>文件可能需要更新</h2></header>
    {settled && !settled.complete && <p>檢查不完整，只列出已找到的項目。</p>}
    {settled && !settled.git && <p>沒有 Git 紀錄，只能檢查找不到的路徑。</p>}
    <ul className="doc-drift-list">{shown.findings.map((finding, index) => {
      const { label, subject, detail, commit } = driftCopy(finding);
      return <li key={index}>
        <div className="doc-drift-finding"><strong>{label}</strong><a href={href('tree', { path, line: finding.line })} title="在原文中查看">第 {finding.line} 行<ArrowUpRight size={14} aria-hidden="true" /></a></div>
        <code>{subject}</code>{detail && <span>{finding.kind === 'renamed' ? ' → ' : ' · '}{detail}</span>}
        {finding.kind === 'removed_name' && <p className="doc-drift-proof"><code>{finding.evidence.text}</code>{!commit && <small>尚未提交的變動</small>}</p>}
        {commit && <p className="doc-drift-proof"><a href={href('git', { sha: commit.sha })} title={commit.date}><code>{commit.short}</code> {commit.subject}<ArrowUpRight size={14} aria-hidden="true" /></a></p>}
        {writable && finding.kind === 'renamed' && shown.sha256 && <Button className="quiet" disabled={busy || pending || failed} onClick={() => void write(finding)}>改成 {finding.new_path}</Button>}
      </li>;
    })}</ul>
    <div className="phase-actions">{canDismiss && <Button disabled={busy || pending || failed} onClick={() => void write()}>已確認</Button>}
      {askable && <Button className="quiet" onClick={() => openAssistant([], { kind: 'drift', path }, shown.title)}><Sparkles size={16} aria-hidden="true" />交給助理</Button>}</div>
      </aside>}</div>
    </div>
  </>;
}
