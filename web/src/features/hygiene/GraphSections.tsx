import type { ReactNode } from 'react';
import { t } from '../../i18n';
import { ArrowRight, ArrowUpRight, CircleAlert, LoaderCircle } from 'lucide-react';
import type { BoundaryViolation, ModuleGraph } from '@contract';
import type { Resource } from '../../api/hooks';
import { ArrowLink, Empty, Panel, Skeleton } from '../../design/ui';
import { Mark } from './Signals';
import { href } from '../../routes';
import { openAssistant } from '../../shared/assistantStore';
import { AssistantAction } from '../../shared/AssistantAction';
import { Failure } from '../../shared/ui';
import '../../shared/dependencyEvidence.css';

export function EvidenceSection({ header, title, graph, children }: { header: ReactNode; title: string; graph: ModuleGraph | null; children: ReactNode }) {
  const coverage = graph?.coverage;
  const missed = coverage ? Math.max(0, coverage.code_files - coverage.covered) : 0;
  return <><section className="work-main radar-page" aria-label={title}>{header}
    <div className="radar-section-body">{children}</div>
  </section><Panel label={t.hygiene.text.checkInfo} className="radar-panel">
    {coverage && coverage.code_files > 0 && <div className="source-context">
      <Mark kind="analysed" value={coverage.covered} label={t.hygiene.dynamic.analyzed(t.hygiene.dynamic.files(coverage.covered))} />
      <span className="signal-bar" aria-hidden="true"><i style={{ width: `${100 * coverage.covered / coverage.code_files}%` }} /></span>
      <Mark kind="skipped" value={missed} label={t.hygiene.dynamic.skipped(t.hygiene.dynamic.files(missed))} />
    </div>}
    <ArrowLink to={href('tree', { view: 'modules' })}>{t.hygiene.text.viewModuleGraph}</ArrowLink>
  </Panel></>;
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
  return <div className="radar-evidence">
    {coverage.pending && <span className="signal-check" role="status" aria-label={t.hygiene.text.analyzingCode}>
      <LoaderCircle size={20} className="spinning" aria-hidden="true" />
    </span>}
    {coverage.covered < coverage.code_files && <span className="visually-hidden">{t.hygiene.text.partialCode}</span>}
    {!violations.total ? <Empty title={coverage.pending ? t.hygiene.text.noViolationsYet : rules.some(rule => rule.enabled) ? t.hygiene.text.noBoundaryRefs : t.hygiene.text.noRulesEnabled}>
      <a href={href('tree', { view: 'modules' })}>{t.hygiene.text.manageRules}<ArrowUpRight size={14} aria-hidden="true" /></a>
    </Empty> : <>
      {violations.total > violations.items.length && <span className="signal-check" role="img" aria-label={t.hygiene.dynamic.violationCount(violations.total, violations.items.length)}>
        <CircleAlert size={20} className="alert-ink" aria-hidden="true" />{violations.items.length} / {violations.total}
      </span>}
      {[...byRule].map(([id, rows]) => {
        const rule = rules.find(rule => rule.id === id);
        const label = rule?.label ?? id;
        return <section className="radar-evidence-card" key={id}>
          <header><h3>{label}</h3>{askable && <AssistantAction onClick={() => openAssistant([], { kind: 'rule', id }, label)}>{t.hygiene.text.askAssistant}</AssistantAction>}</header>
          <ul className="phase-file-list">{rows.map((row, index) => <li key={index}>
            <a className="phase-file" href={href('tree', { path: row.from, line: row.line })}>{row.from}:{row.line}</a>
            <span className="signal-clues"><ArrowRight size={16} aria-hidden="true" /><code>{row.target}</code></span>
          </li>)}</ul>
        </section>;
      })}
    </>}
  </div>;
}
