import { useMemo, useRef, useState } from 'react';
import { FileCheck2, LoaderCircle, LockKeyhole } from 'lucide-react';
import type { ReactNode } from 'react';
import type { DocDrift, DriftFinding, DriftReport, Meta } from '@contract';
import { api } from '../../api';
import { errorMessage, useCatalogRevision } from '../../api/hooks';
import type { Resource } from '../../api/hooks';
import { ArrowLink, Button, Skeleton } from '../../design/ui';
import { t } from '../../i18n';
import { href } from '../../routes';
import { driftCopy } from '../../shared/driftFindings';
import { number } from '../../shared/format';
import type { ManageNotice } from '../../shared/manageNotice';
import { SlidingSelection } from '../../shared/SlidingSelection';
import { Failure } from '../../shared/ui';
import { UndoBar } from '../../shared/UndoBar';
import { DetailHeading, PathHeading, PathLabel } from './evidence';
import { DETAIL_SIZE, paginate } from './model';
import { Pager, RadarSection } from './RadarSection';
import { radarHref } from './route';
import type { RadarRoute } from './route';

type Rename = Extract<DriftFinding, { kind: 'renamed' }>;
type Receipt = ManageNotice & { batch?: string; revision?: string };
interface DriftProps {
  header: ReactNode;
  route: RadarRoute;
  meta: Meta;
  rescanning: boolean;
  resource: Resource<DriftReport>;
  retry: () => void;
  fetching: boolean;
}

const labels = { all: t.common.all, confirmed: t.hygiene.text.definitelyOutdated, possible: t.hygiene.text.possiblyOutdated };

export function DriftSection({ header, route, meta, rescanning, resource, retry, fetching }: DriftProps) {
  const report = resource.state === 'ready' ? resource.data : null;
  const groups = useMemo(() => {
    const confirmed: DocDrift[] = [], possible: DocDrift[] = [];
    for (const doc of report?.docs ?? []) (doc.findings.some(f => f.kind !== 'changed_after') ? confirmed : possible).push(doc);
    return { confirmed, possible, all: [...confirmed, ...possible] };
  }, [report]);
  const revision = useCatalogRevision();
  const [notice, setNotice] = useState<Receipt | null>(null);
  const [pending, setPending] = useState<'rewrite' | 'ack' | 'undo' | null>(null);
  const locked = useRef(false);
  const writable = !meta.read_only && meta.scan.state === 'ready' && !rescanning;
  const blocked = !writable || pending !== null || fetching || report?.state !== 'ready';
  const canUndo = writable && !!notice?.undoable && (!!notice.batch || meta.catalog_writable && !!notice.revision);

  async function change(doc?: DocDrift, rename?: Rename) {
    if (locked.current || (doc ? blocked : !canUndo)) return;
    const origin = window.location.hash;
    locked.current = true;
    setPending(!doc ? 'undo' : rename ? 'rewrite' : 'ack');
    try {
      if (!doc) {
        if (notice?.batch) await api.undoChange(notice.batch);
        else if (notice?.revision) await api.undo(notice.revision);
        setNotice(null);
        return;
      }
      if (rename) {
        if (!doc.sha256) return;
        const result = await api.rewriteDrift({ path: doc.path, sha256: doc.sha256, old_path: rename.old_path, new_path: rename.new_path });
        setNotice({ message: t.docs.pathUpdated, undoable: true, batch: result.batch_id });
      } else {
        if (!revision || !meta.catalog_writable || !doc.basis) return;
        const result = await api.dismissDrift({ path: doc.path, basis: doc.basis, dismissed: true }, revision);
        setNotice({ message: t.docs.driftAcknowledged, undoable: true, revision: result.revision });
      }
      if (origin === window.location.hash) window.location.replace(radarHref(route, { selected: null }));
    } catch (failure) {
      setNotice({ message: errorMessage(failure), tone: 'error', undoable: false });
      retry();
    } finally {
      locked.current = false;
      setPending(null);
    }
  }

  const status = resource.state === 'loading' ? <Skeleton variant="rows" label={t.hygiene.text.loadingDrift} />
    : resource.state === 'error' ? <Failure error={resource.error} retry={retry} />
    : report?.state === 'error' ? <p role="alert">{t.hygiene.text.driftFailed} <Button className="quiet" onClick={retry}>{t.common.retry}</Button></p>
    : report?.state !== 'ready' ? <span className="signal-check" role="status" aria-label={t.hygiene.text.checkingDrift}>
      <LoaderCircle size={20} className="spinning" aria-hidden="true" />
    </span> : null;
  return <><RadarSection header={header} route={route} report={{ state: report?.state ?? 'pending' }} items={groups[route.drift]} identify={doc => doc.path}
    title={t.hygiene.text.documentDrift} placeholder={status}
    filters={report?.state === 'ready' && <SlidingSelection as="nav" className="radar-partition" aria-label={t.hygiene.text.documentDrift}>
      {(['all', 'confirmed', 'possible'] as const).map(key => <a key={key} className="select-row" href={radarHref(route, { drift: key })} aria-current={route.drift === key ? 'true' : undefined}>
        {labels[key]} <b>{number.format(groups[key].length)}</b></a>)}
    </SlidingSelection>}
    note={report?.state === 'ready' && <>{!report.git && <p>{t.hygiene.text.noGitHistory}</p>}{!report.complete && <p>{t.hygiene.text.incompleteCheck}</p>}
      {report.dismissed > 0 && <span className="signal-check" data-state="ready" role="img" aria-label={t.hygiene.dynamic.reviewedDocs(report.dismissed)}>
        <FileCheck2 size={16} aria-hidden="true" />{number.format(report.dismissed)}</span>}</>}
    columns={[t.app.sections.docs, t.hygiene.text.documentDrift, t.hygiene.text.issueCount]}
    empty={groups.all.length ? t.hygiene.text.noDriftInFilter : report?.complete ? t.hygiene.text.noPendingDocs : t.hygiene.text.checkedNoIssues}
    row={doc => <><PathLabel path={doc.path} kind="doc" name={doc.title} />
      <span className="radar-meta">{doc.findings.some(f => f.kind !== 'changed_after') ? labels.confirmed : labels.possible}</span>
      <strong className="radar-value">{t.hygiene.dynamic.findings(doc.findings.length)}</strong></>}
    detail={(doc, current) => {
      const page = paginate(doc.findings, current.detailPage, DETAIL_SIZE);
      const renames = doc.findings.filter(f => f.kind === 'renamed');
      const rename = renames[0];
      const unique = rename && renames.every(f => f.old_path === rename.old_path && f.new_path === rename.new_path);
      return <><PathHeading path={doc.path} label={t.hygiene.text.documentDrift} />
        <div className="radar-drift-actions"><ArrowLink to={href('docs', { path: doc.path })}>{t.hygiene.text.openDocument}</ArrowLink>
          {meta.read_only ? <LockKeyhole size={16} role="img" aria-label={t.shared.general.readOnly} /> : <>
            {meta.catalog_writable && <Button className="quiet" disabled={blocked || !revision || !doc.basis} onClick={() => void change(doc)}>{pending === 'ack' ? t.docs.confirming : t.docs.acknowledged}</Button>}
            {unique && doc.sha256 && <div className="radar-rename"><code>{rename.old_path}</code>
              <Button disabled={blocked} onClick={() => void change(doc, rename)}>{pending === 'rewrite' ? t.docs.updatingPath : t.docs.changeTo(rename.new_path)}</Button></div>}
          </>}
        </div>
        <DetailHeading count={t.hygiene.dynamic.findings(doc.findings.length)}>{t.docs.driftLabel}</DetailHeading>
        <ol className="radar-reference-list" start={page.start + 1}>{page.items.map((finding, i) => {
          const { label, subject, detail, commit } = driftCopy(finding);
          return <li key={page.start + i}><a className="radar-file-link" href={href('tree', { path: doc.path, line: finding.line })}>{label} · {t.docs.line(finding.line)}</a>
            <p className="radar-finding"><code>{subject}</code>{detail && <span>{finding.kind === 'renamed' ? ' → ' : ' · '}{detail}</span>}</p>
            {finding.kind === 'removed_name' && <code className="radar-finding">{finding.evidence.text}</code>}
            {commit && <a className="radar-file-link" href={href('git', { sha: commit.sha })}><code>{commit.short}</code> {commit.subject}</a>}</li>;
        })}</ol>
        <Pager {...page} label={t.hygiene.text.documentDrift} link={detailPage => radarHref(current, { detailPage })} />
      </>;
    }} />
    <UndoBar notice={notice} canUndo={canUndo} canJudge={false} undoing={pending === 'undo'} onUndo={() => void change()} onDismiss={() => setNotice(null)} />
  </>;
}
