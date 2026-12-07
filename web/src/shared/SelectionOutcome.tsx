import { useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, ShieldAlert } from 'lucide-react';
import { errorMessage } from '../api/hooks';
import { useSwitchMotion } from '../design/motion';
import type { ManageNotice } from './manageNotice';
import { number } from './format';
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
  useSwitchMotion(list, current, current);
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
    <summary>未加入的檔案與原因（{number.format(rejected.length)} 件）</summary>
    <ul ref={list} className="selection-rejections" aria-label="未加入的檔案">{rejected.slice(current * pageSize, (current + 1) * pageSize).map(item =>
      <li key={item.path} data-selection-rejected={item.path}><code>{item.path}</code><span>{protectionText(item.reasons, fields)}。{protectionGuidance(item.reasons, fields)}</span>
        <RefEvidence evidence={item.evidence} reasons={item.reasons} /></li>)}</ul>
    {pages > 1 && <nav className="rejection-pages" aria-label="未加入項目分頁"><button type="button" className="icon-button" disabled={!current} aria-label="上一頁未加入項目" onClick={() => setPage(current - 1)}><ChevronLeft size={16} /></button>
      <span>第 {number.format(current + 1)} / {number.format(pages)} 頁</span><button type="button" className="icon-button" disabled={current + 1 >= pages} aria-label="下一頁未加入項目" onClick={() => setPage(current + 1)}><ChevronRight size={16} /></button></nav>}
    {admit && <div className="selection-admit" data-selection="admit">
      {admission.state === 'done' ? <p role="status">已確認風險並加入 {number.format(admission.count)} 件。到清理籃勾選後才會移動，移動後也能還原。</p> : <>
        <button type="button" className="button" data-selection-admit="" disabled={admission.state === 'working'} onClick={() => void confirm()}>
          <ShieldAlert size={14} aria-hidden="true" />{admission.state === 'working' ? '加入中…' : `看過證據，仍要加入這 ${number.format(rejected.length)} 件`}</button>
        <p>{breaks > 0 ? `其中共有 ${number.format(breaks)} 處正式引用，移走後會失效。` : '這些檔案沒有正式引用。'}只會放進清理籃，不會立即移動。</p>
        {admission.state === 'error' && <p role="alert">{admission.message}</p>}
      </>}
    </div>}
  </details>;
}
