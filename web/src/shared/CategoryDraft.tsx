import { t } from '../i18n';
import type { TaxNode } from '@contract';
import { TreePicker } from './TreePicker';

export function CategoryDraft({ label, nodes, maxLeaf, disabled, value, onChange, onCreate }: {
  label: string; nodes: TaxNode[]; maxLeaf: number | null; disabled: boolean;
  value: string | null;
  onChange: (value: string | null) => void;
  onCreate?: (label: string, parent: string | null) => Promise<string>;
}) {
  return <div className="plan-category"><span>{label}</span>
    <TreePicker label={label} nodes={nodes} maxLeaf={maxLeaf} value={value}
      placeholder={t.shared.categoryDraft.chooseCategoryOptional} clearLabel={t.shared.categoryDraft.noCategorySpecified} disabled={disabled}
      onChange={onChange} onCreate={onCreate} />
  </div>;
}
