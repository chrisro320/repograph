import type { ReactNode } from 'react';
import { t } from '../../i18n';
import { ArrowUpRight } from 'lucide-react';
import type { BoundaryViolation, DriftFinding, DriftReport, ModuleGraph } from '@contract';
import type { Resource } from '../../api/hooks';
import { Button, Empty, Panel, PanelHeading, Skeleton } from '../../design/ui';
import { href } from '../../routes';
import { openAssistant } from '../../shared/assistantStore';
import { AssistantAction } from '../../shared/AssistantAction';
import { driftKinds } from '../../shared/driftFindings';
import { number } from '../../shared/format';
import { Failure } from '../../shared/ui';
import '../../shared/dependencyEvidence.css';
import { BoundaryVisuals, DriftVisuals } from './RadarVisuals';

export function EvidenceSection({ header, title, note, children }: { header: ReactNode; title: string; note: string; children: ReactNode }) {
  return <><section className="work-main radar-page" aria-label={title}>{header}
    <div className="radar-section-body"><div className="radar-section-head"><h2>{title}</h2></div>{children}</div>
  </section><Panel label={t.hygiene.text.checkInfo} className="radar-panel"><PanelHeading kicker={t.hygiene.text.checkInfo}>{title}</PanelHeading><p className="radar-panel-note">{note}</p></Panel></>;
}

export function Boundaries({ resource, retry, askable }: { resource: Resource<ModuleGraph>; retry: () => void; askable: boolean }) {
  if (resource.state === 'loading') return <Skeleton variant="rows" label={t.hygiene.text.loadingBoundaries} />;
  if (resource.state === 'error') return <Failure error={resource.error} retry={retry} />;
  const { rules, coverage, violations } = resource.data;
  const byRule = new Map<string, BoundaryViolation[]>();
  for (const row of violations.items) {
    const rows = byRule.get(row.rule);
    if (rows) rows.push(row); else byRule.set(row.rule, [row]);
  }
  return <>{!coverage.pending && <BoundaryVisuals rules={rules} violations={violations} />}<div className="radar-evidence">
    {coverage.pending && <p className="radar-note" role="status">{t.hygiene.text.analyzingCode}</p>}
    {coverage.covered < coverage.code_files && <p className="radar-note">{t.hygiene.text.partialCode}<a href={href('tree', { view: 'modules' })}>{t.hygiene.text.viewModuleGraph}</a></p>}
    {!violations.total ? <Empty title={coverage.pending ? t.hygiene.text.noViolationsYet : rules.some(rule => rule.enabled) ? t.hygiene.text.noBoundaryRefs : t.hygiene.text.noRulesEnabled}>
      <a href={href('tree', { view: 'modules' })}>{t.hygiene.text.manageRules}<ArrowUpRight size={14} aria-hidden="true" /></a>
    </Empty> : <>
      <p className="radar-note">{t.hygiene.dynamic.violationCount(violations.total, violations.items.length)}</p>
      {[...byRule].map(([id, rows]) => {
        const rule = rules.find(rule => rule.id === id);
        const label = rule?.label ?? id;
        return <section className="radar-evidence-card" key={id}>
          <header><h3>{label}</h3>{askable && <AssistantAction onClick={() => openAssistant([], { kind: 'rule', id }, label)}>{t.hygiene.text.askAssistant}</AssistantAction>}</header>
          <ul className="phase-file-list">{rows.map((row, index) => <li key={index}>
            <a className="phase-file" href={href('tree', { path: row.from, line: row.line })}>{row.from}:{row.line}</a>
            <small>{t.hygiene.dynamic.referenceTarget(row.target)}</small>
          </li>)}</ul>
        </section>;
      })}
    </>}
  </div></>;
}

export function DriftSection({ resource, retry }: { resource: Resource<DriftReport>; retry: () => void }) {
  if (resource.state === 'loading') return <Skeleton variant="rows" label={t.hygiene.text.loadingDrift} />;
  if (resource.state === 'error') return <Failure error={resource.error} retry={retry} />;
  const report = resource.data;
  const pending = report.state === 'pending' || report.state === 'running';
  return <>{report.state === 'ready' && <DriftVisuals docs={report.docs} dismissed={report.dismissed} />}<div className="radar-evidence">
    {pending && <p className="radar-note" role="status">{t.hygiene.text.checkingDrift}</p>}
    {report.state === 'error' && <p className="radar-note" role="status">{t.hygiene.text.driftFailed}<Button className="quiet" onClick={retry}>{t.common.retry}</Button></p>}
    {!report.git && <p className="radar-note">{t.hygiene.text.noGitHistory}</p>}
    {report.state === 'ready' && !report.complete && <p className="radar-note" role="status">{t.hygiene.text.incompleteCheck}</p>}
    {!report.docs.length && report.state === 'ready' && <Empty title={report.complete ? t.hygiene.text.noPendingDocs : t.hygiene.text.checkedNoIssues} />}
    {report.dismissed > 0 && <p className="radar-note">{t.hygiene.dynamic.reviewedDocs(report.dismissed)}</p>}
    <ul className="radar-evidence-docs">{report.docs.map(doc => {
      const counts = new Map<DriftFinding['kind'], number>();
      for (const finding of doc.findings) counts.set(finding.kind, (counts.get(finding.kind) ?? 0) + 1);
      return <li key={doc.path} className="radar-evidence-card">
        <a className="radar-evidence-doc" href={href('docs', { path: doc.path })}><strong>{doc.title}</strong><ArrowUpRight size={16} aria-hidden="true" /></a>
        <small>{doc.path}</small>
        <ul className="radar-evidence-kinds">{Object.entries(driftKinds).map(([kind, label]) => {
          const count = counts.get(kind as DriftFinding['kind']);
          return !!count && <li key={kind}>{label} · {number.format(count)}</li>;
        })}</ul>
      </li>;
    })}</ul>
  </div></>;
}
