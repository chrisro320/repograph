import { useMemo, useRef } from 'react';
import type { FindingSeverity, PluginCheck } from '@contract';
import { errorMessage } from '../../api/hooks';
import { href } from '../../routes';
import { useSwitchMotion } from '../../design/motion';
import { number } from '../../shared/format';
import { DetailHeading, Facts, PathHeading, PathLabel, PathLinks } from './evidence';
import { DETAIL_SIZE, groupFindings, paginate } from './model';
import type { FindingSource } from './model';
import { Pager, RadarSection } from './RadarSection';
import type { SectionProps } from './RadarSection';
import { radarHref } from './route';
import type { RadarRoute } from './route';

const severityLabel: Record<FindingSeverity, string> = { error: '錯誤', warning: '警告', info: '提示' };
const none: readonly PluginCheck[] = [];

function checkStatus(check: PluginCheck) {
  const state = check.state === 'running' ? '檢查中…' : check.state === 'error' ? check.error ?? '檢查失敗。' : `完成，${number.format(check.findings.length)} 筆。`;
  const missing = check.missing_tools.length ? `找不到 ${check.missing_tools.join('、')}，相關檢查已略過；安裝後按「重新掃描」。` : '';
  return `${check.name}：${state}${missing}`;
}

export function PluginChecks({ checks, error, ...props }: SectionProps & { checks: readonly PluginCheck[] | null; error: unknown }) {
  const list = checks ?? none;
  const { groups, total } = useMemo(() => groupFindings(list), [list]);
  const running = error === undefined && (checks === null || list.some(check => check.state === 'running'));
  const status = error !== undefined ? errorMessage(error) : list.length ? `${list.map(checkStatus).join(' ')} 選一個檔案，就能直接打開出問題的行。` : undefined;
  return <RadarSection {...props} items={groups} identify={source => source.path} title="外掛檢查結果"
    count={`${number.format(total)} 筆 · ${number.format(groups.length)} 個檔案`} note={status}
    columns={['檔案路徑', '最嚴重', '問題數']}
    empty={running ? '外掛仍在檢查，完成後結果會自動出現' : error !== undefined ? '沒有取得外掛檢查結果' : list.length ? '外掛沒有發現問題' : '這個專案沒有啟用檢查外掛'}
    row={source => <><PathLabel path={source.path} /><span className="radar-meta">{severityLabel[source.worst]}</span>
      <strong className="radar-value">{number.format(source.findings.length)} 筆</strong></>}
    detail={(source, current) => <FindingEvidence key={source.path} source={source} route={current} />} />;
}

function FindingEvidence({ source, route }: { source: FindingSource; route: RadarRoute }) {
  const findings = paginate(source.findings, route.detailPage, DETAIL_SIZE);
  const list = useRef<HTMLOListElement>(null);
  useSwitchMotion(list, `${findings.page}`, findings.page);
  return <><PathHeading label="外掛健檢" path={source.path} />
    <p className="radar-next-step">打開出問題的那一行，照說明修改後按「重新掃描」確認。</p>
    <Facts entries={[['最嚴重', severityLabel[source.worst]], ['來源外掛', source.plugins.join('、')]]} />
    <DetailHeading count={`${number.format(findings.total)} 筆`}>前往出問題的位置</DetailHeading>
    <ol ref={list} className="radar-reference-list" start={findings.start + 1} data-radar-refs>
      {findings.items.map((finding, i) => <li key={findings.start + i}>
        <span className="radar-target"><span>{severityLabel[finding.severity]}</span><code>{finding.rule_id}</code></span>
        <p className="radar-finding">{finding.message}</p>
        {finding.line ? <a className="radar-file-link" href={href('tree', { path: finding.path, line: finding.line })}
          title={`${finding.path}:${finding.line}`} aria-label={`打開 ${finding.path}:${finding.line}`}>打開第 {number.format(finding.line)} 行 →</a>
          : <a className="radar-file-link" href={href('tree', { path: finding.path })} aria-label={`打開 ${finding.path}`}>打開檔案 →</a>}
      </li>)}
    </ol><Pager {...findings} label="外掛檢查位置分頁" link={detailPage => radarHref(route, { detailPage })} />
    <PathLinks path={source.path} />
  </>;
}
