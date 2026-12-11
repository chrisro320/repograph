import { t } from '../i18n';
import type { DriftFinding } from '@contract';

export const driftKinds = {
  renamed: t.shared.driftFindings.pathMoved, gone: t.shared.driftFindings.pathGone, removed_name: t.shared.driftFindings.nameRemoved, changed_after: t.shared.driftFindings.codePossiblyChanged,
} satisfies Record<DriftFinding['kind'], string>;

export function driftCopy(finding: DriftFinding) {
  const label = driftKinds[finding.kind];
  switch (finding.kind) {
    case 'renamed': return { label, subject: finding.raw, detail: finding.new_path, commit: finding.commit };
    case 'gone': return { label, subject: finding.raw, detail: null, commit: finding.commit };
    case 'removed_name': return { label, subject: finding.name, detail: finding.evidence.path, commit: finding.evidence.commit };
    case 'changed_after': return { label, subject: finding.target, detail: t.shared.driftFindings.driftChanges(finding.commits, finding.lines), commit: finding.last };
  }
}
