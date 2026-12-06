import { useRef, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useSwitchMotion } from '../design/motion';
import type { ManageNotice } from './manageNotice';
import { number } from './format';
import { protectionGuidance, protectionText } from './protection';

const pageSize = 12;
export function SelectionOutcome({ outcome }: { outcome: NonNullable<ManageNotice['basket']> }) {
  const [page, setPage] = useState(0);
  const { rejected, fields } = outcome;
  const pages = Math.ceil(rejected.length / pageSize);
  const current = Math.min(page, pages - 1);
  const list = useRef<HTMLUListElement>(null);
  useSwitchMotion(list, current, current);
  return <details className="selection-outcome" data-selection="outcome" open={rejected.length <= pageSize}>
    <summary>未加入的檔案與原因（{number.format(rejected.length)} 件）</summary>
    <ul ref={list} className="selection-rejections" aria-label="未加入的檔案">{rejected.slice(current * pageSize, (current + 1) * pageSize).map(item =>
      <li key={item.path} data-selection-rejected={item.path}><code>{item.path}</code><span>{protectionText(item.reasons, fields)}。{protectionGuidance(item.reasons, fields)}</span></li>)}</ul>
    {pages > 1 && <nav className="rejection-pages" aria-label="未加入項目分頁"><button type="button" className="icon-button" disabled={!current} aria-label="上一頁未加入項目" onClick={() => setPage(current - 1)}><ChevronLeft size={16} /></button>
      <span>第 {number.format(current + 1)} / {number.format(pages)} 頁</span><button type="button" className="icon-button" disabled={current + 1 >= pages} aria-label="下一頁未加入項目" onClick={() => setPage(current + 1)}><ChevronRight size={16} /></button></nav>}
  </details>;
}
