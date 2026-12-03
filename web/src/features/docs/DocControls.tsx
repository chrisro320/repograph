import { useMemo, useState } from 'react';
import { CircleAlert, Lock } from 'lucide-react';
import type { DocDetail, Taxonomy } from '@contract';
import { api, RequestError } from '../../api';
import { errorMessage } from '../../api/hooks';
import type { Resource } from '../../api/hooks';
import { Button, Loading } from '../../design/ui';
import { TreePicker } from '../../shared/TreePicker';
import { maturityKeys, maturityLabels } from '../../shared/documentMaturity';
import type { MaturityKey } from '../../shared/documentMaturity';
import { number } from '../../shared/format';
import { categoryPath, indexCategories } from '../../shared/taxonomy';
import { Failure } from '../../shared/ui';

export function MaturityChoices({ label, selected, counts, disabled, onSelect }: {
  label: string; selected: MaturityKey | null; counts?: Record<MaturityKey, number>; disabled?: boolean; onSelect: (value: MaturityKey) => void;
}) {
  return <div role="group" aria-label={label} className="doc-maturity-options">{maturityKeys.map(key =>
    <button type="button" key={key} data-maturity={key} aria-pressed={selected === key} disabled={disabled} onClick={() => onSelect(key)}>
      <i aria-hidden="true" />{maturityLabels[key]}{counts && <small>{number.format(counts[key])}</small>}
    </button>)}</div>;
}

export interface DocControlsProps {
  doc: DocDetail;
  categories: { resource: Resource<Taxonomy>; retry: () => void };
  accessIssue: string | null;
}

export function DocControls({ doc, categories, accessIssue }: DocControlsProps) {
  const [saving, setSaving] = useState(false);
  const [awaiting, setAwaiting] = useState<DocDetail | null>(null);
  const [notice, setNotice] = useState<{ text: string; error: boolean } | null>(null);
  const refreshing = awaiting === doc;
  const disabled = !!accessIssue || saving || refreshing;
  const taxonomy = categories.resource.state === 'ready' ? categories.resource.data : null;
  const suggestion = doc.suggestion;
  const proposedId = suggestion?.category;
  const proposed = useMemo(() => {
    if (!taxonomy || !proposedId) return null;
    const index = indexCategories(taxonomy.docs);
    return index.has(proposedId) ? categoryPath(index, proposedId) : null;
  }, [taxonomy, proposedId]);
  async function write(action: (revision: string) => Promise<unknown>, confirmation: string) {
    if (disabled) return;
    setSaving(true); setAwaiting(doc); setNotice(null);
    try { await action(doc.revision); setNotice({ text: confirmation, error: false }); }
    catch (error) {
      if (error instanceof RequestError && error.status === 409) {
        setNotice({ text: '圖錄已變更，請核對重新讀取的文件與建議，再決定是否操作。', error: true });
      } else {
        setAwaiting(null);
        setNotice({ text: errorMessage(error), error: true });
      }
    } finally { setSaving(false); }
  }
  function resolveSuggestion(accept: boolean) {
    void write(async revision => {
      const { item } = accept ? await api.acceptSuggestions([doc.path], revision) : await api.dismissSuggestions([doc.path], revision);
      const skip = item.skipped[0];
      if (skip) throw new Error({ no_suggestion: '這筆建議已不存在。', unknown_category: '建議的類別已移除，請忽略建議或手動選擇類別。', not_found: '這份文件已不在索引中。' }[skip.reason]);
    }, accept ? '已接受建議。' : '已忽略建議。');
  }
  return <div className="doc-classification" aria-busy={saving || refreshing}>
    <div className="doc-field"><span className="doc-field-label">類別</span><div>
      {taxonomy ? <TreePicker label="文件類別" nodes={taxonomy.docs} value={doc.category} maxLeaf={taxonomy.max_leaf} disabled={disabled}
        onChange={category => void write(revision => api.patchDoc(doc.path, { category }, revision), '已更新文件類別。')} />
        : categories.resource.state === 'error' ? <Failure error={categories.resource.error} retry={categories.retry} /> : <Loading>讀取文件類別…</Loading>}
      {doc.category_unknown ? <p className="doc-warning"><CircleAlert size={14} aria-hidden="true" />類別已移除：<code>{doc.category}</code></p>
        : doc.category_source === 'rule' && <small className="doc-source">依專案規則歸類</small>}
    </div></div>
    <div className="doc-field"><span className="doc-field-label">成熟度</span><MaturityChoices label="設定文件成熟度" selected={doc.maturity ?? 'none'} disabled={disabled} onSelect={key => {
      const maturity = key === 'none' ? null : key;
      if (doc.maturity !== maturity || (maturity && doc.maturity_source !== 'human')) void write(revision => api.patchDoc(doc.path, { maturity }, revision), '已更新文件成熟度。');
    }} /></div>
    {suggestion && <section className="doc-suggestion" aria-label="待確認建議"><div className="doc-suggestion-title"><b>待確認建議</b>
      {suggestion.needs_vision && <span>需看圖</span>}</div>
      {suggestion.category && <p>建議類別：<strong>{proposed ?? suggestion.category}</strong>{taxonomy && !proposed && <span className="doc-warning">（類別已移除）</span>}</p>}
      {suggestion.maturity && <p>建議成熟度：<strong>{maturityLabels[suggestion.maturity]}</strong></p>}
      {suggestion.reason && <p>{suggestion.reason}</p>}
      <div className="doc-suggestion-footer"><small>來自 {suggestion.by} · <span title={`信心：${suggestion.confidence}`}>信心：{suggestion.confidence >= .8 ? '高' : suggestion.confidence >= .5 ? '中' : '低'}</span></small>
        <div><Button className="primary" disabled={disabled} onClick={() => resolveSuggestion(true)}>接受</Button><Button disabled={disabled} onClick={() => resolveSuggestion(false)}>忽略</Button></div></div>
    </section>}
    {accessIssue && <small className="doc-source"><Lock size={12} aria-hidden="true" />{accessIssue}，僅能檢視分類。</small>}
    {notice && <p className={notice.error ? 'doc-warning' : 'doc-saved'} role={notice.error ? 'alert' : 'status'}>{notice.text}</p>}
  </div>;
}
