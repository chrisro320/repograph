import { t, shortDate } from '../../i18n';
import { useId, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { flushSync } from 'react-dom';
import { AlertCircle, ArrowRight, Check, FilePlus2 } from 'lucide-react';
import type { PlannedInput, PlannedItem, PlanningConfig, TaxNode } from '@contract';
import { api, RequestError } from '../../api';
import { errorMessage, useMeta } from '../../api/hooks';
import { ArrowLink, Dialog } from '../../design/ui';
import { useSwitchMotion } from '../../design/motion';
import { AccessNote } from '../../shared/AccessNote';
import { CategoryDraft } from '../../shared/CategoryDraft';
import { categoryPath } from '../../shared/taxonomy';
import type { CategoryIndex } from '../../shared/taxonomy';
import { plannedKind, statusOptions } from './galleryQuery';
import { href } from '../../routes';
import { plannedPath } from './plannedValidation';

const priorities = { high: t.assets.planning.high, normal: t.assets.planning.normal, low: t.assets.planning.low } as const;
type RequiredField = 'title' | 'target_path';
type FieldErrors = Partial<Record<RequiredField, string>>;

export function CreatePlan({ revision, writable, planning, categories, maxLeaf, onCreateCategory, initialCategory, onClose, onSaved }: {
  revision: string; writable: boolean; planning: PlanningConfig; categories: TaxNode[]; maxLeaf: number | null; initialCategory: string | null; onClose: () => void;
  onCreateCategory?: (label: string, parent: string | null) => Promise<string>;
  onSaved: (item: PlannedItem) => void;
}) {
  const { meta } = useMeta();
  const id = useId();
  const titleField = useRef<HTMLInputElement>(null);
  const pathField = useRef<HTMLInputElement>(null);
  const autoTitle = useRef<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [reloaded, setReloaded] = useState(false);
  const [category, chooseCategory] = useState(initialCategory);
  const token = useRef(revision);
  const needsRefresh = useRef(false);
  const defaultTitle = (path: string) => {
    const input = titleField.current;
    if (input && (!input.value.trim() || input.value === autoTitle.current)) {
      input.value = path.split('/').at(-1) ?? '';
      autoTitle.current = input.value;
    }
  };
  const validatePath = (input: HTMLInputElement, normalize: boolean) => {
    const target = plannedPath(input.value, meta?.repo_root);
    if (normalize && target.path !== undefined) {
      input.value = target.path;
      defaultTitle(target.path);
    }
    setFieldErrors(current => current.target_path === target.error ? current : { ...current, target_path: target.error });
  };
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (working) return;
    const data = new FormData(event.currentTarget);
    const value = (key: string) => String(data.get(key) ?? '').trim();
    const target = plannedPath(value('target_path'), meta?.repo_root);
    if (target.error !== undefined) {
      flushSync(() => setFieldErrors({ target_path: target.error }));
      pathField.current?.focus();
      return;
    }
    if (pathField.current) pathField.current.value = target.path;
    defaultTitle(target.path);
    const title = titleField.current?.value.trim() || target.path.split('/').at(-1)!;
    const input: Omit<PlannedInput, 'category'> = { title, target_path: target.path,
      used_in_hint: value('used_in_hint'), priority: value('priority') as PlannedItem['priority'], prompt_brief: value('prompt_brief'), note: value('note') };
    setFieldErrors({});
    setWorking(true);
    setError(null);
    setReloaded(false);
    try {
      if (needsRefresh.current) {
        token.current = (await api.planned()).revision;
        needsRefresh.current = false;
      }
      const result = await api.addPlan({ ...input, category }, token.current);
      onSaved(result.item);
    } catch (reason) {
      if (reason instanceof RequestError && (reason.status === 409 || reason.code === 'conflict')) {
        needsRefresh.current = true;
        try {
          token.current = (await api.planned()).revision;
          needsRefresh.current = false;
          setReloaded(true);
        } catch (refreshError) { setError(refreshError); }
      } else if (reason instanceof RequestError && (reason.code === 'bad_path' || reason.message.startsWith('excluded repository path:') || reason.field === 'target_path')) {
        setFieldErrors({ target_path: reason.message.startsWith('excluded repository path:') ? t.assets.planning.thisLocationIsExcludedChooseAnotherLocation : errorMessage(reason) });
      } else if (reason instanceof RequestError && reason.field === 'title') {
        setFieldErrors({ title: errorMessage(reason) });
      } else setError(reason);
    } finally { setWorking(false); }
  };
  return <Dialog title={t.assets.planning.create(planning.label)} open onClose={() => { if (!working) onClose(); }}>
    <form className="plan-form" onSubmit={event => void submit(event)} noValidate>
      <fieldset disabled={working}>
        <div>
          <label htmlFor={`${id}-title`}>{t.assets.planning.title}
            <input id={`${id}-title`} name="title" ref={titleField} maxLength={300}
              aria-invalid={!!fieldErrors.title || undefined} aria-describedby={fieldErrors.title ? `${id}-title-error` : undefined}
              onChange={() => { autoTitle.current = null; if (fieldErrors.title) setFieldErrors(current => ({ ...current, title: undefined })); }} />
          </label>
          <small className="plan-feedback plan-field-error" id={`${id}-title-error`} aria-live="polite">{fieldErrors.title}</small>
        </div>
        <div>
          <label htmlFor={`${id}-target_path`}>{t.assets.planning.plannedLocation} <span>{t.assets.planning.required}</span>
            <input id={`${id}-target_path`} name="target_path" required ref={pathField} className="code-input" placeholder={t.assets.planning.folderFileName}
              aria-invalid={!!fieldErrors.target_path || undefined} aria-describedby={fieldErrors.target_path ? `${id}-target_path-error` : undefined}
              onBlur={event => validatePath(event.currentTarget, true)}
              onChange={event => { if (fieldErrors.target_path) validatePath(event.currentTarget, false); }} />
          </label>
          <small className="plan-feedback plan-field-error" id={`${id}-target_path-error`} aria-live="polite">{fieldErrors.target_path}</small>
        </div>
        <div className="plan-pair"><CategoryDraft label={t.assets.shared.category} nodes={categories} maxLeaf={maxLeaf}
          value={category} onChange={chooseCategory} disabled={working} onCreate={writable ? onCreateCategory : undefined} />
          <label>{t.assets.planning.priority}<select name="priority" defaultValue="normal">{Object.entries(priorities).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label></div>
        <label>{planning.used_in_hint_label}<input name="used_in_hint" placeholder={planning.used_in_hint_placeholder} /></label>
        <label>{planning.prompt_brief_label}<textarea name="prompt_brief" rows={2} placeholder={planning.prompt_brief_placeholder} /></label>
        <label>{t.assets.planning.notes}<textarea name="note" rows={2} /></label>
      </fieldset>
      <AccessNote meta={meta} className="plan-feedback" />
      {error != null && <p className="plan-feedback" role="alert"><AlertCircle size={16} />{errorMessage(error)}</p>}
      {reloaded && !error && <p className="plan-feedback" role="status">{t.assets.planning.theCatalogWasUpdatedYouCanAddAgain}</p>}
      <div className="plan-actions">
        <button type="button" className="button" onClick={onClose} disabled={working}>{t.common.cancel}</button>
        <button type="submit" className="button primary" disabled={working}>{working ? t.assets.planning.writing : error ? t.assets.planning.retryAdding : t.common.add}</button>
      </div>
    </form>
  </Dialog>;
}

export function PlanPanel({ plan, planning, categories, assetUrl, onClose }: { plan: PlannedItem; planning: PlanningConfig; categories: CategoryIndex; assetUrl: (path: string) => string; onClose: () => void }) {
  const body = useRef<HTMLDivElement>(null);
  useSwitchMotion(body, plan.id);
  const status = plan.status === 'planned' ? planning.label : statusOptions[plan.status];
  return <Dialog title={plan.title} open onClose={onClose}>
    <div className="planned-panel" ref={body}>
      <div className="plan-file"><FilePlus2 size={32} strokeWidth={1.5} /><span>{plan.fulfilled ? t.assets.shared.fileReady : status}</span></div>
      <dl className="plan-summary">
        <dt>{t.assets.planning.plannedLocation}</dt><dd><code data-file-path={plan.fulfilled ? plan.target_path : undefined}
          data-copy-path={!plan.fulfilled ? plan.target_path : undefined}>{plan.target_path}</code></dd><dt>{t.assets.planning.status}</dt><dd>{status}</dd>
        <dt>{t.assets.shared.category}</dt><dd>{categoryPath(categories, plan.category)}</dd><dt>{t.assets.planning.priority}</dt><dd>{priorities[plan.priority]}</dd>
        <dt>{planning.used_in_hint_label}</dt><dd>{plan.used_in_hint || t.assets.planning.notProvided}</dd><dt>{t.assets.planning.createdOn}</dt><dd>{shortDate.format(new Date(plan.created_at))}</dd>
      </dl>
      {plan.fulfilled && <p className="fulfilled-link"><Check size={16} /><ArrowLink to={plannedKind(plan.target_path) ? assetUrl(plan.target_path) : href('tree', { path: plan.target_path })}>{t.assets.planning.openFile}</ArrowLink></p>}
      {plan.prompt_brief && <section className="panel-section"><h3>{planning.prompt_brief_label}</h3><p className="preserve-lines">{plan.prompt_brief}</p></section>}
      {plan.note && <section className="panel-section"><h3>{t.assets.planning.notes}</h3><p className="preserve-lines">{plan.note}</p></section>}
      <a className="arrow-link" href={href('tree', { path: plan.target_path.split('/').slice(0, -1).join('/') })}>{t.assets.planning.viewDestinationFolder} <ArrowRight size={16} /></a>
    </div>
  </Dialog>;
}
