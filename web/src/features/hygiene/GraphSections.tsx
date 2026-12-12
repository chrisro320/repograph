import type { ReactNode } from 'react';
import { t } from '../../i18n';
import { ArrowUpRight } from 'lucide-react';
import type { BoundaryViolation, ModuleGraph } from '@contract';
import type { Resource } from '../../api/hooks';
import { Empty, Panel, PanelHeading, Skeleton } from '../../design/ui';
import { href } from '../../routes';
import { openAssistant } from '../../shared/assistantStore';
import { AssistantAction } from '../../shared/AssistantAction';
import { Failure } from '../../shared/ui';
import '../../shared/dependencyEvidence.css';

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
  return <div className="radar-evidence">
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
  </div>;
}
