import { useState } from 'react';
import type { TaxNode } from '@contract';
import { api } from '../../api';
import { categoryPath, indexCategories } from '../../shared/taxonomy';
import { TreePicker } from '../../shared/TreePicker';

type NewCategory = { label: string; parent: string | null };
export type ResolveCategory = (revision: string) => Promise<{ category: string | null; revision: string }>;
type CategoryChoice = string | NewCategory | null;
interface CategoryDraftState {
  choice: CategoryChoice;
  choose: (choice: CategoryChoice) => void;
  resolve: ResolveCategory;
}

export function useCategoryDraft(initial: string | null): CategoryDraftState {
  const [choice, choose] = useState<CategoryChoice>(initial);
  const resolve: ResolveCategory = async revision => {
    if (choice === null || typeof choice === 'string') return { category: choice, revision };
    const created = await api.createAssetCategory(choice, revision);
    choose(created.item.id);
    return { category: created.item.id, revision: created.revision };
  };
  return { choice, choose, resolve };
}

export function CategoryDraft({ label, nodes, maxLeaf, editable, disabled, draft }: {
  label: string; nodes: TaxNode[]; maxLeaf: number | null; editable: boolean; disabled: boolean;
  draft: CategoryDraftState;
}) {
  const pending = draft.choice !== null && typeof draft.choice !== 'string' ? draft.choice : null;
  const description = pending ? `${pending.parent ? `${categoryPath(indexCategories(nodes), pending.parent)} › ` : ''}${pending.label}（新增）` : '選擇類別（選填）';
  return <div className="plan-category"><span>{label}</span>
    <TreePicker label={label} nodes={nodes} maxLeaf={maxLeaf} value={typeof draft.choice === 'string' ? draft.choice : null}
      placeholder={description} clearLabel="不指定類別" disabled={disabled}
      onChange={draft.choose} createForDraft onCreate={editable ? (name, parent) => draft.choose({ label: name, parent }) : undefined} />
    {pending && <small>送出後才會建立類別。</small>}
  </div>;
}
