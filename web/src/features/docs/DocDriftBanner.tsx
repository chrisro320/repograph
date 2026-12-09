import { useState } from 'react';
import { ArrowUpRight, CircleAlert, Sparkles } from 'lucide-react';
import type { DriftFinding } from '@contract';
import { api } from '../../api';
import { errorMessage, useRead } from '../../api/hooks';
import { Button } from '../../design/ui';
import { href } from '../../routes';
import { openAssistant } from '../../shared/assistantStore';
import { useBackgroundRead } from '../../shared/backgroundRead';
import { driftCopy } from '../../shared/driftFindings';
import type { ManageNotice } from '../../shared/manageNotice';
import '../../shared/dependencyEvidence.css';

export type DriftNotice = ManageNotice & { batch?: string };

type Rename = Extract<DriftFinding, { kind: 'renamed' }>;

export function DocDriftBanner({ path, writable, canDismiss, askable, undoing, onNotice }: {
  path: string; writable: boolean; canDismiss: boolean; askable: boolean; undoing: boolean; onNotice: (notice: DriftNotice) => void;
}) {
  const { resource, retry } = useRead('drift', [path]);
  const [saving, setSaving] = useState<Rename | true | null>(null);
  const report = resource.state === 'ready' ? resource.data : null;
  const pending = report?.state === 'pending' || report?.state === 'running';
  useBackgroundRead(pending, retry);
  const doc = report?.docs.find(item => item.path === path);
  const busy = saving !== null || undoing;

  async function write(rename?: Rename) {
    if (!doc || busy) return;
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

  if (resource.state === 'error' || report?.state === 'error') return <aside className="doc-relation doc-drift" aria-label="文件過期">
    <p role="status">目前無法檢查這份文件。</p><Button className="quiet" onClick={retry}>重試</Button>
  </aside>;
  if (!doc?.findings.length) return pending ? <p className="doc-drift-status" role="status">正在比對文件與程式變動…</p> : null;
  return <aside className="doc-relation doc-drift" aria-label="文件過期">
    <header><CircleAlert size={16} aria-hidden="true" /><h2>文件可能需要更新</h2></header>
    {pending && <p role="status">正在比對最新變動…</p>}
    {!pending && report && !report.complete && <p role="status">檢查不完整，只列出已找到的項目。</p>}
    {report && !report.git && <p>沒有 Git 紀錄，只能檢查找不到的路徑。</p>}
    <ul className="doc-drift-list">{doc.findings.map((finding, index) => {
      const { label, subject, detail, commit } = driftCopy(finding);
      return <li key={index}>
        <div className="doc-drift-finding"><strong>{label}</strong><a href={href('tree', { path, line: finding.line })} title="在原文中查看">第 {finding.line} 行<ArrowUpRight size={14} aria-hidden="true" /></a></div>
        <code>{subject}</code>{detail && <span>{finding.kind === 'renamed' ? ' → ' : ' · '}{detail}</span>}
        {finding.kind === 'removed_name' && <p className="doc-drift-proof"><code>{finding.evidence.text}</code>{!commit && <small>尚未提交的變動</small>}</p>}
        {commit && <p className="doc-drift-proof"><a href={href('git', { sha: commit.sha })} title={commit.date}><code>{commit.short}</code> {commit.subject}<ArrowUpRight size={14} aria-hidden="true" /></a></p>}
        {writable && finding.kind === 'renamed' && doc.sha256 && <Button className="quiet" aria-busy={saving === finding} disabled={busy || pending} onClick={() => void write(finding)}>
          {saving === finding ? '正在更新路徑…' : '改成 ' + finding.new_path}
        </Button>}
      </li>;
    })}</ul>
    <div className="phase-actions">{canDismiss && <Button aria-busy={saving === true} disabled={busy || pending} onClick={() => void write()}>{saving === true ? '正在確認…' : '已確認'}</Button>}
      {askable && <Button className="quiet" onClick={() => openAssistant([], { kind: 'drift', path }, doc.title)}><Sparkles size={16} aria-hidden="true" />交給助理</Button>}</div>
  </aside>;
}
