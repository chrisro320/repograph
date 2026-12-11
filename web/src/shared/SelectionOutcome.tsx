import { t } from '../i18n';
import { useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, ShieldAlert } from 'lucide-react';
import { errorMessage } from '../api/hooks';
import { useSwitchMotion } from '../design/motion';
import type { ManageNotice } from './manageNotice';
import { protectionGuidance, protectionText } from './protection';
import { RefEvidence } from './RefEvidence';

const pageSize = 12;
type Admission = { state: 'idle' } | { state: 'working' } | { state: 'done'; count: number } | { state: 'error'; message: string };

export function SelectionOutcome({ outcome }: { outcome: NonNullable<ManageNotice['basket']> }) {
  const [page, setPage] = useState(0);
  const [admission, setAdmission] = useState<Admission>({ state: 'idle' });
  const { rejected, fields, admit } = outcome;
  const pages = Math.ceil(rejected.length / pageSize);
  const current = Math.min(page, pages - 1);
  const list = useRef<HTMLUListElement>(null);
  useSwitchMotion(list, current);
  const breaks = rejected.reduce((sum, item) => sum + item.evidence.hard_total, 0);
  async function confirm() {
    if (!admit || admission.state === 'working' || admission.state === 'done') return;
    setAdmission({ state: 'working' });
    try {
      await admit(rejected.map(item => item.path));
      setAdmission({ state: 'done', count: rejected.length });
    } catch (error) {
      setAdmission({ state: 'error', message: errorMessage(error) });
    }
  }
  return <details className="selection-outcome" data-selection="outcome" open={rejected.length <= pageSize}>
    <summary>{t.shared.selectionOutcome.unaddedSummary(rejected.length)}</summary>
    <ul ref={list} className="selection-rejections" aria-label={t.shared.selectionOutcome.unaddedFiles}>{rejected.slice(current * pageSize, (current + 1) * pageSize).map(item =>
      <li key={item.path} data-selection-rejected={item.path}><code>{item.path}</code><span>{t.shared.general.protectionHint(protectionText(item.reasons, fields), protectionGuidance(item.reasons, fields))}</span>
        <RefEvidence evidence={item.evidence} reasons={item.reasons} /></li>)}</ul>
    {pages > 1 && <nav className="rejection-pages" aria-label={t.shared.selectionOutcome.unaddedPagination}><button type="button" className="icon-button" disabled={!current} aria-label={t.shared.selectionOutcome.previousUnadded} onClick={() => setPage(current - 1)}><ChevronLeft size={16} /></button>
      <span>{t.shared.selectionOutcome.pageProgress(current + 1, pages)}</span><button type="button" className="icon-button" disabled={current + 1 >= pages} aria-label={t.shared.selectionOutcome.nextUnadded} onClick={() => setPage(current + 1)}><ChevronRight size={16} /></button></nav>}
    {admit && <div className="selection-admit" data-selection="admit">
      {admission.state === 'done' ? <p role="status">{t.shared.selectionOutcome.addedBasketCount(admission.count)}</p> : <>
        <button type="button" className="button" data-selection-admit="" disabled={admission.state === 'working'} onClick={() => void confirm()}>
          <ShieldAlert size={14} aria-hidden="true" />{admission.state === 'working' ? t.shared.general.adding : t.shared.selectionOutcome.confirmProtectedItems(rejected.length)}</button>
        <p>{breaks > 0 ? t.shared.selectionOutcome.formalRefsBreak(breaks) : t.shared.selectionOutcome.noFormalReferences}</p>
        {admission.state === 'error' && <p role="alert">{admission.message}</p>}
      </>}
    </div>}
  </details>;
}
