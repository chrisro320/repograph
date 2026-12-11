import { t } from '../i18n';
import type { EvidenceRef, ProtectReason, RefEvidence as Evidence, RefSource } from '@contract';
import { href } from '../routes';
import './refEvidence.css';

const softSources = { official: t.shared.refEvidence.documentMentions, informal: t.shared.refEvidence.informalSources, ephemeral: t.shared.refEvidence.workingFile } satisfies Record<RefSource, string>;

function Lines({ refs, total, label }: { refs: readonly EvidenceRef[]; total: number; label?: (ref: EvidenceRef) => string }) {
  return <ul>{refs.map(ref => <li key={`${ref.from}:${ref.line}`}>
    <a href={href('tree', { path: ref.from, line: ref.line })} title={`${ref.from}:${ref.line}`}><code>{ref.from}:{ref.line}</code></a>
    {label && <span>{label(ref)}</span>}</li>)}
    {total > refs.length && <li className="ref-evidence-more">{t.shared.refEvidence.moreReferences(total - refs.length)}</li>}</ul>;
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
    {hard_total > 0 && <section data-evidence="hard"><h4>{t.shared.refEvidence.formalReferences(hard_total)}</h4>
      <Lines refs={hard} total={hard_total} /></section>}
    {onlyZone && <p data-evidence="zone-only">{t.shared.refEvidence.formalZoneOnly}</p>}
    {soft_total > 0 && <section data-evidence="soft"><h4>{t.shared.refEvidence.informalReferences(soft_total)}</h4>
      <Lines refs={soft} total={soft_total} label={ref => softSources[ref.source]} /></section>}
    {via_dir > 0 && <p data-evidence="via-dir">{t.shared.refEvidence.folderReferences(via_dir)}</p>}
  </div>;
}
