import { useMemo, useRef } from 'react';
import { CircleAlert, CircleCheck, LoaderCircle } from 'lucide-react';
import { t } from '../../i18n';
import type { FindingSeverity, PluginCheck } from '@contract';
import { errorMessage } from '../../api/hooks';
import { href } from '../../routes';
import { useSwitchMotion } from '../../design/motion';
import { DetailHeading, Facts, PathHeading, PathLabel, PathLinks } from './evidence';
import { DETAIL_SIZE, groupFindings, paginate } from './model';
import type { FindingSource } from './model';
import { RadarImagePreview, radarImage } from './RadarMedia';
import { Pager, RadarSection } from './RadarSection';
import type { SectionProps } from './RadarSection';
import { radarHref } from './route';
import type { RadarRoute } from './route';

const severityLabel: Record<FindingSeverity, string> = { error: t.hygiene.text.error, warning: t.hygiene.text.warning, info: t.hygiene.text.info };
const none: readonly PluginCheck[] = [];

function checkStatus(check: PluginCheck) {
  const state = check.state === 'running' ? t.hygiene.text.checking : check.state === 'error' ? check.error ?? t.hygiene.text.checkFailed : t.hygiene.dynamic.checkCompleted(check.findings.length);
  const missing = check.missing_tools.length ? t.hygiene.dynamic.missingTools(t.hygiene.dynamic.list(check.missing_tools)) : '';
  const status = check.state === 'running' ? 'running' : check.state === 'error' || missing || check.findings.some(f => f.severity === 'error') ? 'error'
    : check.findings.length ? 'findings' : 'ready';
  const Icon = status === 'running' ? LoaderCircle : status === 'ready' ? CircleCheck : CircleAlert;
  return <span className="signal-check" key={check.id} data-state={status} role="status" aria-label={t.hygiene.dynamic.checkStatus(check.name, state, missing)}>
    <Icon size={16} aria-hidden="true" className={Icon === LoaderCircle ? 'spinning' : undefined} />{check.name}
    {check.state === 'error' ? <span>{state}</span> : <b>{check.findings.length}</b>}{missing && <span>{missing}</span>}
  </span>;
}

export function PluginChecks({ checks, error, ...props }: SectionProps & { checks: readonly PluginCheck[] | null; error: unknown }) {
  const list = checks ?? none;
  const { groups, total } = useMemo(() => groupFindings(list), [list]);
  const running = error === undefined && (checks === null || list.some(check => check.state === 'running'));
  const status = error !== undefined ? errorMessage(error) : list.length ? list.map(checkStatus) : undefined;
  return <RadarSection {...props} items={groups} identify={source => source.path} title={t.hygiene.text.pluginResults}
    measures={[{ kind: 'findings', value: total, label: t.hygiene.dynamic.findings(total) },
      { kind: 'files', value: groups.length, label: t.hygiene.dynamic.files(groups.length) }]} note={status}
    columns={[t.hygiene.text.filePath, t.hygiene.text.mostSevere, t.hygiene.text.issueCount]}
    empty={running ? t.hygiene.text.pluginChecking : error !== undefined ? t.hygiene.text.pluginUnavailable : list.length ? t.hygiene.text.pluginNoIssues : t.hygiene.text.noPlugin}
    row={source => <><PathLabel path={source.path} /><span className="radar-meta">{severityLabel[source.worst]}</span>
      <strong className="radar-value">{t.hygiene.dynamic.findings(source.findings.length)}</strong></>}
    detail={(source, current) => <FindingEvidence key={source.path} source={source} route={current} />} />;
}

function FindingEvidence({ source, route }: { source: FindingSource; route: RadarRoute }) {
  const findings = paginate(source.findings, route.detailPage, DETAIL_SIZE);
  const list = useRef<HTMLOListElement>(null);
  useSwitchMotion(list, `${findings.page}`);
  return <><PathHeading label={t.hygiene.text.pluginHealth} path={source.path} />
    {radarImage(source.path) && <RadarImagePreview key={source.path} path={source.path} />}
    <Facts entries={[[t.hygiene.text.mostSevere, severityLabel[source.worst]], [t.hygiene.text.sourcePlugin, t.hygiene.dynamic.list(source.plugins)]]} />
    <DetailHeading count={t.hygiene.dynamic.findings(findings.total)}>{t.hygiene.text.goToIssue}</DetailHeading>
    <ol ref={list} className="radar-reference-list" start={findings.start + 1} data-radar-refs>
      {findings.items.map((finding, i) => <li key={findings.start + i}>
        <span className="radar-target"><span>{severityLabel[finding.severity]}</span><code>{finding.rule_id}</code></span>
        <p className="radar-finding">{finding.message}</p>
        {finding.line ? <a className="radar-file-link" href={href('tree', { path: finding.path, line: finding.line })}
          title={`${finding.path}:${finding.line}`} aria-label={t.hygiene.dynamic.open(`${finding.path}:${finding.line}`)}>{t.hygiene.dynamic.openLine(finding.line)}</a>
          : <a className="radar-file-link" href={href('tree', { path: finding.path })} aria-label={t.hygiene.dynamic.open(finding.path)}>{t.hygiene.text.openFileArrow}</a>}
      </li>)}
    </ol><Pager {...findings} label={t.hygiene.text.pluginPaging} link={detailPage => radarHref(route, { detailPage })} />
    <PathLinks path={source.path} />
  </>;
}
