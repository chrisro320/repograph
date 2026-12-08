import { useId, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { flushSync } from 'react-dom';
import { AlertCircle, ArrowRight, Check, FilePlus2, Lock } from 'lucide-react';
import type { PlannedInput, PlannedItem, PlanningConfig, TaxNode } from '@contract';
import { api, RequestError } from '../../api';
import { errorMessage } from '../../api/hooks';
import { ArrowLink, Dialog, Panel, PanelHeading } from '../../design/ui';
import { useSwitchMotion } from '../../design/motion';
import { shortDate } from '../../shared/format';
import { CategoryDraft } from '../../shared/CategoryDraft';
import { categoryPath } from '../../shared/taxonomy';
import type { CategoryIndex } from '../../shared/taxonomy';
import { plannedKind, statusOptions } from './galleryQuery';
import { href } from '../../routes';
import { plannedPath, plannedTitleError } from './plannedValidation';

const priorities = { high: '高', normal: '一般', low: '低' } as const;
type RequiredField = 'title' | 'target_path';
type FieldErrors = Partial<Record<RequiredField, string>>;

export function CreatePlan({ revision, writable, planning, categories, maxLeaf, onCreateCategory, initialCategory, onClose, onSaved }: {
  revision: string; writable: boolean; planning: PlanningConfig; categories: TaxNode[]; maxLeaf: number | null; initialCategory: string | null; onClose: () => void;
  onCreateCategory?: (label: string, parent: string | null) => Promise<string>;
  onSaved: (item: PlannedItem) => void;
}) {
  const id = useId();
  const titleField = useRef<HTMLInputElement>(null);
  const pathField = useRef<HTMLInputElement>(null);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [reloaded, setReloaded] = useState(false);
  const [category, chooseCategory] = useState(initialCategory);
  const token = useRef(revision);
  const conflict = error instanceof RequestError && error.code === 'conflict';
  const validateField = (field: RequiredField, input: HTMLInputElement, normalize: boolean) => {
    const target = field === 'target_path' ? plannedPath(input.value) : null;
    const message = target ? target.error : plannedTitleError(input.value);
    if (normalize && target?.path !== undefined) input.value = target.path;
    setFieldErrors(current => current[field] === message ? current : { ...current, [field]: message });
  };
  const requiredProps = (field: RequiredField) => ({
    id: `${id}-${field}`,
    name: field,
    required: true,
    'aria-invalid': !!fieldErrors[field] || undefined,
    'aria-describedby': fieldErrors[field] ? `${id}-${field}-error` : undefined,
    onBlur: (event: FormEvent<HTMLInputElement>) => validateField(field, event.currentTarget, true),
    onChange: (event: FormEvent<HTMLInputElement>) => {
      if (fieldErrors[field]) validateField(field, event.currentTarget, false);
    },
  });
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!writable || working || conflict) return;
    const data = new FormData(event.currentTarget);
    const value = (key: string) => String(data.get(key) ?? '').trim();
    const title = value('title');
    const target = plannedPath(value('target_path'));
    const titleError = plannedTitleError(title);
    if (titleError || target.error !== undefined) {
      flushSync(() => setFieldErrors({ title: titleError, target_path: target.error }));
      (titleError ? titleField : pathField).current?.focus();
      return;
    }
    const input: Omit<PlannedInput, 'category'> = { title, target_path: target.path,
      used_in_hint: value('used_in_hint'), priority: value('priority') as PlannedItem['priority'], prompt_brief: value('prompt_brief'), note: value('note') };
    setWorking(true);
    setError(null);
    try {
      const result = await api.addPlan({ ...input, category }, token.current);
      onSaved(result.item);
    } catch (reason) { setError(reason); }
    finally { setWorking(false); }
  };
  const refresh = async () => {
    setWorking(true);
    try {
      const fresh = await api.planned();
      token.current = fresh.revision;
      setError(null);
      setReloaded(true);
    } catch (reason) { setError(reason); }
    finally { setWorking(false); }
  };
  return <Dialog title={`新增${planning.label}`} open onClose={() => { if (!working) onClose(); }}>
    <form className="plan-form" onSubmit={event => void submit(event)} noValidate>
      <fieldset disabled={!writable || working}>
        <div>
          <label htmlFor={`${id}-title`}>標題 <span>必填</span>
            <input {...requiredProps('title')} ref={titleField} maxLength={300} />
          </label>
          <small className="plan-feedback plan-field-error" id={`${id}-title-error`} aria-live="polite">{fieldErrors.title}</small>
        </div>
        <div>
          <label htmlFor={`${id}-target_path`}>預計存放位置 <span>必填</span>
            <input {...requiredProps('target_path')} ref={pathField} className="code-input" placeholder="資料夾/檔案名稱" />
          </label>
          <small className="plan-feedback plan-field-error" id={`${id}-target_path-error`} aria-live="polite">{fieldErrors.target_path}</small>
        </div>
        <div className="plan-pair"><CategoryDraft label="類別" nodes={categories} maxLeaf={maxLeaf}
          value={category} onChange={chooseCategory} disabled={!writable || working} onCreate={onCreateCategory} />
          <label>優先序<select name="priority" defaultValue="normal">{Object.entries(priorities).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label></div>
        <label>{planning.used_in_hint_label}<input name="used_in_hint" placeholder={planning.used_in_hint_placeholder} /></label>
        <label>{planning.prompt_brief_label}<textarea name="prompt_brief" rows={2} placeholder={planning.prompt_brief_placeholder} /></label>
        <label>備註<textarea name="note" rows={2} /></label>
      </fieldset>
      {!writable && <p className="plan-feedback"><Lock size={16} />型錄為唯讀，無法新增{planning.label}。</p>}
      {error != null && <p className="plan-feedback" role="alert"><AlertCircle size={16} />{errorMessage(error)}</p>}
      {reloaded && !error && <p className="plan-feedback" role="status">已讀取最新圖錄，請確認內容後再次新增。</p>}
      <div className="plan-actions">
        <button type="button" className="button" onClick={onClose} disabled={working}>取消</button>
        {conflict ? <button type="button" className="button primary" onClick={() => void refresh()} disabled={!writable || working}>重新讀取圖錄</button>
          : <button type="submit" className="button primary" disabled={!writable || working}>{working ? '寫入中…' : error ? '重試新增' : '新增'}</button>}
      </div>
    </form>
  </Dialog>;
}

export function PlanPanel({ plan, planning, categories, assetUrl, onClose }: { plan: PlannedItem; planning: PlanningConfig; categories: CategoryIndex; assetUrl: (path: string) => string; onClose: () => void }) {
  const body = useRef<HTMLDivElement>(null);
  useSwitchMotion(body, plan.id);
  const status = plan.status === 'planned' ? planning.label : statusOptions[plan.status];
  return <Panel label={`${planning.label}詳情`} className="planned-panel">
    <div ref={body}>
      <PanelHeading kicker={planning.label} onClose={onClose}>{plan.title}</PanelHeading>
      <div className="plan-file"><FilePlus2 size={32} strokeWidth={1.5} /><span>{plan.fulfilled ? '檔案已就緒' : status}</span></div>
      <dl className="plan-summary">
        <dt>預計存放位置</dt><dd><code>{plan.target_path}</code></dd><dt>狀態</dt><dd>{status}</dd>
        <dt>類別</dt><dd>{categoryPath(categories, plan.category)}</dd><dt>優先序</dt><dd>{priorities[plan.priority]}</dd>
        <dt>{planning.used_in_hint_label}</dt><dd>{plan.used_in_hint || '未填寫'}</dd><dt>建立日期</dt><dd>{shortDate.format(new Date(plan.created_at))}</dd>
      </dl>
      {plan.fulfilled && <p className="fulfilled-link"><Check size={16} /><ArrowLink to={plannedKind(plan.target_path) ? assetUrl(plan.target_path) : href('tree', { path: plan.target_path })}>開啟檔案</ArrowLink></p>}
      {plan.prompt_brief && <section className="panel-section"><h3>{planning.prompt_brief_label}</h3><p className="preserve-lines">{plan.prompt_brief}</p></section>}
      {plan.note && <section className="panel-section"><h3>備註</h3><p className="preserve-lines">{plan.note}</p></section>}
      <a className="arrow-link" href={href('tree', { path: plan.target_path.split('/').slice(0, -1).join('/') })}>查看目標資料夾 <ArrowRight size={16} /></a>
    </div>
  </Panel>;
}
