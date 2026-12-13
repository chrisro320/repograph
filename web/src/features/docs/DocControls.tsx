import { t } from '../../i18n';
import { useMemo, useState } from 'react';
import { ArrowRightLeft, ArrowUpRight, CircleAlert, Pin, PinOff } from 'lucide-react';
import type { DocDetail, DocSummary, Taxonomy } from '@contract';
import { api, loadRead, RequestError, UserFacingError } from '../../api';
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
import { href } from '../../routes';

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
        setNotice(t.docs.docChanged);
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
    void write(revision => api.patchDoc(doc.path, { replaced_by: path }, revision), path ? t.docs.linkedVersion : t.docs.removedReplacement);
  }
  function togglePinned() {
    if (!keyDocs) return;
    const paths = pinned ? keyDocs.filter(path => path !== doc.path) : [...keyDocs, doc.path];
    void write(async revision => {
      await requireProjectConfig(meta, pinned ? t.docs.unpinCore : t.docs.pinCore);
      await api.setKeyDocs({ paths }, revision);
    }, pinned ? t.docs.unpinned : t.docs.pinned);
  }
  function resolveSuggestion(accept: boolean) {
    void write(async revision => {
      const { item } = accept ? await api.acceptSuggestions([doc.path], revision) : await api.dismissSuggestions([doc.path], revision);
      const skip = item.skipped[0];
      if (skip) throw new UserFacingError({ no_suggestion: t.docs.noSuggestion, unknown_category: t.docs.unknownCategory, not_found: t.docs.docNotIndexed }[skip.reason]);
    }, accept ? t.docs.accepted : t.docs.ignored);
  }
  return <div className="doc-classification" aria-busy={saving || refreshing}>
    <div className="doc-field"><span className="doc-field-label">{t.docs.category}</span><div>
      {taxonomy ? <TreePicker label={t.docs.docCategory} nodes={taxonomy.docs} value={doc.category} maxLeaf={taxonomy.max_leaf} disabled={disabled}
        placeholder={t.docs.selectCategory} clearLabel={t.docs.uncategorized}
        onCreate={async (label, parent) => {
          await requireProjectConfig(meta, t.docs.createCategory);
          const { item } = await api.createDocCategory({ label, parent }, doc.revision);
          categories.retry();
          return item.id;
        }}
        onChange={category => {
          if (category !== doc.category) void write(revision => api.patchDoc(doc.path, { category }, revision), t.docs.categoryUpdated);
        }} />
        : categories.resource.state === 'error' ? <Failure error={categories.resource.error} retry={categories.retry} /> : <Skeleton variant="inline" count={1} label={t.docs.loadingCategory} />}
      {doc.category_unknown && <p className="doc-warning"><CircleAlert size={14} aria-hidden="true" />{t.docs.categoryRemoved}</p>}
    </div></div>
    <label className="doc-field"><span className="doc-field-label">{t.docs.maturity}</span><select value={doc.maturity ?? 'none'} disabled={disabled} onChange={event => {
      const key = maturityKeys.find(item => item === event.target.value);
      if (key) void write(revision => api.patchDoc(doc.path, { maturity: key === 'none' ? null : key }, revision), t.docs.maturityUpdated);
    }}>{maturityKeys.map(key => <option key={key} value={key}>{maturityLabels[key]}</option>)}</select></label>
    {doc.pending_replaced_by ? <aside className="doc-suggestion" aria-label={t.docs.versionUnconfirmed}>
      <strong>{t.docs.versionUnconfirmed}</strong>
      <p>{t.docs.versionMissing(<code>{doc.pending_replaced_by}</code>)}</p>
      <div className="doc-suggestion-footer"><div>
        <Button disabled={saving || refreshing} onClick={() => void chooseReplacement()}>{t.docs.chooseVersion}</Button>
        <Button disabled={disabled} title={accessIssue ?? undefined} onClick={() => setReplacement(null)}>{t.docs.unlinkVersion}</Button>
      </div></div>
    </aside> : doc.replaced_by ? <aside className="doc-replacement" aria-label={t.docs.currentDoc}>
      <span>{t.docs.newerVersion} <a href={href('docs', { path: doc.replaced_by.path })}>{doc.replaced_by.title}<ArrowUpRight size={14} aria-hidden="true" /></a></span>
      <div>
        <Button className="quiet" disabled={saving || refreshing} onClick={() => void chooseReplacement()}>{t.docs.changeVersion}</Button>
        <Button className="quiet" disabled={disabled} title={accessIssue ?? undefined} onClick={() => setReplacement(null)}>{t.docs.cancelReplacement}</Button>
      </div>
    </aside> : <Button className="quiet" disabled={saving || refreshing} onClick={() => void chooseReplacement()}><ArrowRightLeft size={16} aria-hidden="true" />{t.docs.makeCurrent}</Button>}
    {keyDocs && <Button disabled={disabled} title={accessIssue ?? undefined} aria-pressed={pinned} onClick={togglePinned}>
      {pinned ? <><PinOff size={16} aria-hidden="true" />{t.docs.unpinCore}</> : <><Pin size={16} aria-hidden="true" />{t.docs.pinCore}</>}</Button>}
    {choices && <DocPicker title={t.docs.chooseReplacement(doc.title)} caption={t.docs.replacementCaption} searchLabel={t.docs.searchNewVersion}
      docs={choices.filter(item => item.path !== doc.path && (item.path === doc.replaced_by?.path || !item.replaced_by && !item.pending_replaced_by))
        .map(item => item.path === doc.replaced_by?.path ? { ...item, title: t.docs.currentTitle(item.title) } : item)}
      close={() => setChoices(null)} select={setReplacement}
      footer={doc.replaced_by && <button className="button quiet" type="button" onClick={() => setReplacement(null)}>{t.docs.cancelReplacement}</button>} />}
    {suggestion && <section className="doc-suggestion" aria-label={t.docs.suggestions}><div className="doc-suggestion-title"><b>{t.docs.suggestions}</b>
      {suggestion.needs_vision && <span>{t.docs.needsVision}</span>}</div>
      {suggestion.category && <p>{t.docs.suggestedCategory(<strong>{proposed ?? suggestion.category}</strong>)}{taxonomy && !proposed && <span className="doc-warning">{t.docs.removedCategorySuffix}</span>}</p>}
      {suggestion.maturity && <p>{t.docs.suggestedMaturity(<strong>{maturityLabels[suggestion.maturity]}</strong>)}</p>}
      {suggestion.reason && <p>{suggestion.reason}</p>}
      <div className="doc-suggestion-footer"><small>{t.docs.byConfidence(suggestion.by, <span title={t.docs.confidence(suggestion.confidence)}>{t.docs.confidence(suggestion.confidence >= .8 ? t.docs.high : suggestion.confidence >= .5 ? t.docs.medium : t.docs.low)}</span>)}</small>
        <div><Button className="primary" disabled={disabled} onClick={() => resolveSuggestion(true)}>{t.docs.accept}</Button><Button disabled={disabled} onClick={() => resolveSuggestion(false)}>{t.common.ignore}</Button></div></div>
    </section>}
    <AccessNote meta={meta} className="access-note-full" />
    {notice && <p className="doc-warning" role="alert">{notice}</p>}
  </div>;
}
