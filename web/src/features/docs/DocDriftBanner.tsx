import { t } from '../../i18n';
import { useLayoutEffect, useState } from 'react';
import { ArrowUpRight, CircleAlert } from 'lucide-react';
import type { DriftFinding } from '@contract';
import { api } from '../../api';
import { errorMessage, useHeld, useRead } from '../../api/hooks';
import { Button } from '../../design/ui';
import { href } from '../../routes';
import { openAssistant } from '../../shared/assistantStore';
import { AssistantAction } from '../../shared/AssistantAction';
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
        onNotice({ message: t.docs.pathUpdated, undoable: true, batch: result.batch_id });
      } else {
        await api.dismissDrift({ path, basis: doc.basis, dismissed: true });
        onNotice({ message: t.docs.driftAcknowledged, undoable: true });
      }
    } catch (failure) {
      onNotice({ message: errorMessage(failure), undoable: false, tone: 'error' });
      retry();
    } finally { setSaving(null); }
  }

  return <>
    {failed ? <div className="pending-status doc-drift-error" role="status">{t.docs.driftFailed}<button className="plain-link" type="button" onClick={retry}>{t.common.retry}</button></div>
      : <PendingStatus show={showPending} label={undoing ? t.docs.undoing : saving === true ? t.docs.confirming : saving ? t.docs.updatingPath : t.docs.checkingDrift} />}
    <div className="doc-drift-frame" data-open={!!doc || undefined} inert={!doc}>
      <div>{shown && <aside className="doc-relation doc-drift" aria-label={t.docs.driftLabel}>
    <header><CircleAlert size={16} aria-hidden="true" /><h2>{t.docs.driftTitle}</h2></header>
    {settled && !settled.complete && <p>{t.docs.incompleteCheck}</p>}
    {settled && !settled.git && <p>{t.docs.noGitHistory}</p>}
    <ul className="doc-drift-list">{shown.findings.map((finding, index) => {
      const { label, subject, detail, commit } = driftCopy(finding);
      return <li key={index}>
        <div className="doc-drift-finding"><strong>{label}</strong><a href={href('tree', { path, line: finding.line })} title={t.docs.viewSource}>{t.docs.line(finding.line)}<ArrowUpRight size={14} aria-hidden="true" /></a></div>
        <code>{subject}</code>{detail && <span>{finding.kind === 'renamed' ? ' → ' : ' · '}{detail}</span>}
        {finding.kind === 'removed_name' && <p className="doc-drift-proof"><code>{finding.evidence.text}</code>{!commit && <small>{t.docs.uncommittedChanges}</small>}</p>}
        {commit && <p className="doc-drift-proof"><a href={href('git', { sha: commit.sha })} title={commit.date}><code>{commit.short}</code> {commit.subject}<ArrowUpRight size={14} aria-hidden="true" /></a></p>}
        {writable && finding.kind === 'renamed' && shown.sha256 && <Button className="quiet" disabled={busy || pending || failed} onClick={() => void write(finding)}>{t.docs.changeTo(finding.new_path)}</Button>}
      </li>;
    })}</ul>
    <div className="phase-actions">{canDismiss && <Button disabled={busy || pending || failed} onClick={() => void write()}>{t.docs.acknowledged}</Button>}
      {askable && <AssistantAction onClick={() => openAssistant([], { kind: 'drift', path }, shown.title)}>{t.docs.askAssistant}</AssistantAction>}</div>
      </aside>}</div>
    </div>
  </>;
}
