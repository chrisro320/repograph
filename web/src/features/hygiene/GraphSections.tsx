import type { ReactNode } from 'react';
import { ArrowUpRight, Sparkles } from 'lucide-react';
import type { BoundaryViolation, DriftFinding, DriftReport, ModuleGraph } from '@contract';
import type { Resource } from '../../api/hooks';
import { Button, Empty, Panel, PanelHeading, Skeleton } from '../../design/ui';
import { href } from '../../routes';
import { openAssistant } from '../../shared/assistantStore';
import { driftKinds } from '../../shared/driftFindings';
import { number } from '../../shared/format';
import { Failure } from '../../shared/ui';
import '../../shared/dependencyEvidence.css';
import { BoundaryVisuals, DriftVisuals } from './RadarVisuals';

export function EvidenceSection({ header, title, note, children }: { header: ReactNode; title: string; note: string; children: ReactNode }) {
  return <><section className="work-main radar-page" aria-label={title}>{header}
    <div className="radar-section-body"><div className="radar-section-head"><h2>{title}</h2></div>{children}</div>
  </section><Panel label="檢查說明" className="radar-panel"><PanelHeading kicker="檢查說明">{title}</PanelHeading><p className="radar-panel-note">{note}</p></Panel></>;
}

export function Boundaries({ resource, retry, askable }: { resource: Resource<ModuleGraph>; retry: () => void; askable: boolean }) {
  if (resource.state === 'loading') return <Skeleton variant="rows" label="讀取模組邊界…" />;
  if (resource.state === 'error') return <Failure error={resource.error} retry={retry} />;
  const { rules, coverage, violations } = resource.data;
  const byRule = new Map<string, BoundaryViolation[]>();
  for (const row of violations.items) {
    const rows = byRule.get(row.rule);
    if (rows) rows.push(row); else byRule.set(row.rule, [row]);
  }
  return <>{!coverage.pending && <BoundaryVisuals rules={rules} violations={violations} />}<div className="radar-evidence">
    {coverage.pending && <p className="radar-note" role="status">正在分析程式引用…</p>}
    {coverage.covered < coverage.code_files && <p className="radar-note">有些程式檔還沒分析引用，可能漏列違規。<a href={href('tree', { view: 'modules' })}>查看模組圖</a></p>}
    {!violations.total ? <Empty title={coverage.pending ? '目前沒有找到違規' : rules.some(rule => rule.enabled) ? '未發現違反模組邊界的引用' : '還沒有啟用的邊界規則'}>
      <a href={href('tree', { view: 'modules' })}>到模組圖管理規則<ArrowUpRight size={14} aria-hidden="true" /></a>
    </Empty> : <>
      <p className="radar-note">{number.format(violations.total)} 處違規{violations.items.length < violations.total && '，只列出前 ' + number.format(violations.items.length) + ' 處'}</p>
      {[...byRule].map(([id, rows]) => {
        const rule = rules.find(rule => rule.id === id);
        const label = rule?.label ?? id;
        return <section className="radar-evidence-card" key={id}>
          <header><h3>{label}</h3>{askable && <Button className="quiet" onClick={() => openAssistant([], { kind: 'rule', id }, label)}><Sparkles size={16} aria-hidden="true" />交給助理</Button>}</header>
          <ul className="phase-file-list">{rows.map((row, index) => <li key={index}>
            <a className="phase-file" href={href('tree', { path: row.from, line: row.line })}>{row.from}:{row.line}</a>
            <small>引用 → {row.target}</small>
          </li>)}</ul>
        </section>;
      })}
    </>}
  </div></>;
}

export function DriftSection({ resource, retry }: { resource: Resource<DriftReport>; retry: () => void }) {
  if (resource.state === 'loading') return <Skeleton variant="rows" label="讀取文件過期報告…" />;
  if (resource.state === 'error') return <Failure error={resource.error} retry={retry} />;
  const report = resource.data;
  const pending = report.state === 'pending' || report.state === 'running';
  return <>{report.state === 'ready' && <DriftVisuals docs={report.docs} dismissed={report.dismissed} />}<div className="radar-evidence">
    {pending && <p className="radar-note" role="status">正在比對文件與程式變動…</p>}
    {report.state === 'error' && <p className="radar-note" role="status">文件過期檢查失敗。<Button className="quiet" onClick={retry}>重試</Button></p>}
    {!report.git && <p className="radar-note">沒有 Git 紀錄，只能檢查找不到的路徑。</p>}
    {report.state === 'ready' && !report.complete && <p className="radar-note" role="status">檢查不完整，只列出已找到的項目。</p>}
    {!report.docs.length && report.state === 'ready' && <Empty title={report.complete ? '沒有待確認的文件提醒' : '已檢查的部分沒有找到問題'} />}
    {report.dismissed > 0 && <p className="radar-note">已確認 {number.format(report.dismissed)} 份文件，相關內容變動時會再次提醒。</p>}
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
