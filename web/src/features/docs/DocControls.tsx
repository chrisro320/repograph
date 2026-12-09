import { useMemo, useState } from 'react';
import { ArrowRightLeft, CircleAlert, Pin, PinOff } from 'lucide-react';
import type { DocDetail, DocSummary, Taxonomy } from '@contract';
import { api, loadRead, RequestError } from '../../api';
import { errorMessage, useMeta, useRead } from '../../api/hooks';
import type { Resource } from '../../api/hooks';
import { Button, Skeleton } from '../../design/ui';
import { AccessNote } from '../../shared/AccessNote';
import { TreePicker } from '../../shared/TreePicker';
import { maturityKeys, maturityLabels } from '../../shared/documentMaturity';
import { categoryPath, indexCategories } from '../../shared/taxonomy';
import { Failure } from '../../shared/ui';
import { requireProjectConfig } from '../../shared/projectConfig';
import { DocPicker } from '../../shared/DocPicker';

export interface DocControlsProps {
  doc: DocDetail;
  categories: { resource: Resource<Taxonomy>; retry: () => void };
  accessIssue: string | null;
  onSaved: (text: string) => void;
}

export function DocControls({ doc, categories, accessIssue, onSaved }: DocControlsProps) {
  const { meta } = useMeta();
  const overview = useRead('overview', []);
  const keyDocs = overview.resource.state === 'ready' ? overview.resource.data.project.key_docs.map(item => item.path) : null;
  const pinned = !!keyDocs?.includes(doc.path);
  const [saving, setSaving] = useState(false);
  const [awaiting, setAwaiting] = useState<DocDetail | null>(null);
  const [notice, setNotice] = useState('');
  const [choices, setChoices] = useState<DocSummary[] | null>(null);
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
    setSaving(true); setAwaiting(doc); setNotice('');
    try { await action(doc.revision); onSaved(confirmation); }
    catch (error) {
      if (error instanceof RequestError && error.status === 409) {
        setNotice('文件資料已變更，請查看更新後的類別與建議再試一次。');
      } else {
        setAwaiting(null);
        setNotice(errorMessage(error));
      }
    } finally { setSaving(false); }
  }
  async function chooseReplacement() {
    if (saving || refreshing) return;
    setSaving(true); setNotice('');
    try { setChoices((await loadRead('docs', [])).docs); }
    catch (error) { setNotice(errorMessage(error)); }
    finally { setSaving(false); }
  }
  function setReplacement(path: string | null) {
    setChoices(null);
    if (path === doc.replaced_by?.path) return;
    if (accessIssue) { setNotice(accessIssue); return; }
    void write(revision => api.patchDoc(doc.path, { replaced_by: path }, revision), path ? '已連到新版文件。' : '已取消取代關係。');
  }
  function togglePinned() {
    if (!keyDocs) return;
    const paths = pinned ? keyDocs.filter(path => path !== doc.path) : [...keyDocs, doc.path];
    void write(async revision => {
      await requireProjectConfig(meta, '列為核心文件');
      await api.setKeyDocs({ paths }, revision);
    }, pinned ? '已從核心文件移除。' : '已列為核心文件。');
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
        placeholder="選擇類別" clearLabel="未分類"
        onCreate={async (label, parent) => {
          await requireProjectConfig(meta, '新增文件類別');
          const { item } = await api.createDocCategory({ label, parent }, doc.revision);
          categories.retry();
          return item.id;
        }}
        onChange={category => {
          if (category !== doc.category) void write(revision => api.patchDoc(doc.path, { category }, revision), '已更新文件類別。');
        }} />
        : categories.resource.state === 'error' ? <Failure error={categories.resource.error} retry={categories.retry} /> : <Skeleton variant="inline" count={1} label="讀取文件類別…" />}
      {doc.category_unknown && <p className="doc-warning"><CircleAlert size={14} aria-hidden="true" />原類別已移除，請選擇新的類別。</p>}
    </div></div>
    <label className="doc-field"><span className="doc-field-label">成熟度</span><select value={doc.maturity ?? 'none'} disabled={disabled} onChange={event => {
      const key = maturityKeys.find(item => item === event.target.value);
      if (key) void write(revision => api.patchDoc(doc.path, { maturity: key === 'none' ? null : key }, revision), '已更新文件成熟度。');
    }}>{maturityKeys.map(key => <option key={key} value={key}>{maturityLabels[key]}</option>)}</select></label>
    {doc.pending_replaced_by ? <aside className="doc-suggestion" aria-label="新版位置待確認">
      <strong>新版位置待確認</strong>
      <p>在原來的位置找不到新版：<code>{doc.pending_replaced_by}</code></p>
      <div className="doc-suggestion-footer"><div>
        <Button disabled={saving || refreshing} onClick={() => void chooseReplacement()}>選擇新版位置</Button>
        <Button disabled={disabled} title={accessIssue ?? undefined} onClick={() => setReplacement(null)}>不再指向新版</Button>
      </div></div>
    </aside> : <Button disabled={saving || refreshing} onClick={() => void chooseReplacement()}><ArrowRightLeft size={16} aria-hidden="true" />改以這份為準</Button>}
    {keyDocs && <Button disabled={disabled} title={accessIssue ?? undefined} aria-pressed={pinned} onClick={togglePinned}>
      {pinned ? <><PinOff size={16} aria-hidden="true" />不再列為核心文件</> : <><Pin size={16} aria-hidden="true" />列為核心文件</>}</Button>}
    {choices && <DocPicker title="改以這份為準" caption={`選擇取代「${doc.title}」的文件。`} searchLabel="搜尋新版文件"
      docs={choices.filter(item => item.path !== doc.path && (item.path === doc.replaced_by?.path || !item.replaced_by && !item.pending_replaced_by))
        .map(item => item.path === doc.replaced_by?.path ? { ...item, title: `${item.title}（目前採用）` } : item)}
      close={() => setChoices(null)} select={setReplacement}
      footer={doc.replaced_by && <button className="button quiet" type="button" onClick={() => setReplacement(null)}>取消取代關係</button>} />}
    {suggestion && <section className="doc-suggestion" aria-label="待確認建議"><div className="doc-suggestion-title"><b>待確認建議</b>
      {suggestion.needs_vision && <span>需看圖</span>}</div>
      {suggestion.category && <p>建議類別：<strong>{proposed ?? suggestion.category}</strong>{taxonomy && !proposed && <span className="doc-warning">（類別已移除）</span>}</p>}
      {suggestion.maturity && <p>建議成熟度：<strong>{maturityLabels[suggestion.maturity]}</strong></p>}
      {suggestion.reason && <p>{suggestion.reason}</p>}
      <div className="doc-suggestion-footer"><small>來自 {suggestion.by} · <span title={`信心：${suggestion.confidence}`}>信心：{suggestion.confidence >= .8 ? '高' : suggestion.confidence >= .5 ? '中' : '低'}</span></small>
        <div><Button className="primary" disabled={disabled} onClick={() => resolveSuggestion(true)}>接受</Button><Button disabled={disabled} onClick={() => resolveSuggestion(false)}>忽略</Button></div></div>
    </section>}
    <AccessNote meta={meta} className="doc-source" />
    {notice && <p className="doc-warning" role="alert">{notice}</p>}
  </div>;
}
