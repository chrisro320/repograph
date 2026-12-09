import type { DriftFinding } from '@contract';

export const driftKinds = {
  renamed: '路徑已搬移', gone: '路徑已不存在', removed_name: '名稱已移除', changed_after: '程式有變動（可能）',
} satisfies Record<DriftFinding['kind'], string>;

export function driftCopy(finding: DriftFinding) {
  const label = driftKinds[finding.kind];
  switch (finding.kind) {
    case 'renamed': return { label, subject: finding.raw, detail: finding.new_path, commit: finding.commit };
    case 'gone': return { label, subject: finding.raw, detail: null, commit: finding.commit };
    case 'removed_name': return { label, subject: finding.name, detail: finding.evidence.path, commit: finding.evidence.commit };
    case 'changed_after': return { label, subject: finding.target, detail: `${finding.commits} 筆提交，增刪 ${finding.lines} 行`, commit: finding.last };
  }
}
