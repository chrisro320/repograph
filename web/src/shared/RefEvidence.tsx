import type { EvidenceRef, ProtectReason, RefEvidence as Evidence, RefSource } from '@contract';
import { href } from '../routes';
import { number } from './format';
import './refEvidence.css';

const softSources = { official: '文件中的文字提及', informal: '實驗、工具或封存區', ephemeral: '過程檔' } satisfies Record<RefSource, string>;

function Lines({ refs, total, label }: { refs: readonly EvidenceRef[]; total: number; label?: (ref: EvidenceRef) => string }) {
  return <ul>{refs.map(ref => <li key={`${ref.from}:${ref.line}`}>
    <a href={href('tree', { path: ref.from, line: ref.line })} title={`${ref.from}:${ref.line}`}><code>{ref.from}:{ref.line}</code></a>
    {label && <span>{label(ref)}</span>}</li>)}
    {total > refs.length && <li className="ref-evidence-more">另有 {number.format(total - refs.length)} 處</li>}</ul>;
}

export function zoneOnly(evidence: Evidence, reasons: readonly ProtectReason[]) {
  return evidence.hard_total === 0 && reasons.includes('protected_zone');
}

export function evidenceShown(evidence: Evidence, reasons: readonly ProtectReason[]) {
  return evidence.hard_total > 0 || evidence.soft_total > 0 || evidence.via_dir > 0 || zoneOnly(evidence, reasons);
}

export function RefEvidence({ evidence, reasons }: { evidence: Evidence; reasons: readonly ProtectReason[] }) {
  const { hard, hard_total, soft, soft_total, via_dir } = evidence;
  if (!evidenceShown(evidence, reasons)) return null;
  const onlyZone = zoneOnly(evidence, reasons);
  return <div className="ref-evidence" data-ref-evidence="">
    {hard_total > 0 && <section data-evidence="hard"><h4>正式引用 {number.format(hard_total)} 處 · 移走會斷鏈</h4>
      <Lines refs={hard} total={hard_total} /></section>}
    {onlyZone && <p data-evidence="zone-only">無正式引用 · 僅分區保護</p>}
    {soft_total > 0 && <section data-evidence="soft"><h4>非正式提及 {number.format(soft_total)} 處 · 不算使用</h4>
      <Lines refs={soft} total={soft_total} label={ref => softSources[ref.source]} /></section>}
    {via_dir > 0 && <p data-evidence="via-dir">資料夾引用 {number.format(via_dir)} 處</p>}
  </div>;
}
