import { useState } from 'react';
import { Check, ChevronLeft, ChevronRight, FolderPlus, Layers3, Lock, ShoppingBasket, X } from 'lucide-react';
import type { BulkAssetResult, ReviewField, TaxNode } from '@contract';
import { ArrowLink } from '../../design/ui';
import { href } from '../../routes';
import { number } from '../../shared/format';
import { protectionText } from '../../shared/protection';
import { TreePicker } from '../../shared/TreePicker';
import type { SelectionState } from './gallerySelection';

export interface SelectionMoveProps {
  nodes: TaxNode[];
  maxLeaf: number | null;
  editable: boolean;
  openSignal: number;
  onMove: (category: string | null) => void;
  onCreate: (label: string) => void;
}

export function SelectionBar({ state, readonlyReason, hasMedia, collect, clear, submit, dismiss, reviewFields, create, join, expandedForSelection, move }: {
  state: SelectionState; readonlyReason: string | null; hasMedia: boolean; reviewFields: ReviewField[]; expandedForSelection: boolean;
  collect: () => void; clear: () => void; submit: () => void; dismiss: () => void; create: () => void; join: () => void;
  move?: SelectionMoveProps;
}) {
  const { draft, working, notice } = state;
  return <>
    {draft && <section className="selection-bar" id="gallery-selection" aria-label="批次選取素材">
      <div className="selection-actions"><strong role="status">已選 {number.format(draft.paths.size)} 件</strong>
        <button type="button" className="button" data-selection="all" onClick={collect} disabled={working !== null || !hasMedia}>
          {working === 'collect' ? '正在讀取全部頁面…' : '全選目前篩選'}</button>
        <button type="button" className="button quiet" data-selection="clear" onClick={clear} disabled={working === 'submit' || (!draft.paths.size && !working)}>清除選取</button>
        {move && (
          <div className="selection-move-picker" data-selection="move">
            <TreePicker
              label="移到類別"
              placeholder="移到類別…"
              shortcut="M"
              triggerClassName="button"
              nodes={move.nodes}
              maxLeaf={move.maxLeaf}
              value={null}
              clearable
              clearLabel="未分類"
              disabled={!!readonlyReason || working !== null || !draft.paths.size}
              openSignal={move.openSignal}
              onChange={move.onMove}
              onCreate={move.editable ? move.onCreate : undefined}
            />
          </div>
        )}
        <button type="button" className="button" disabled={!!readonlyReason || working !== null || draft.paths.size < 2}
          aria-describedby="gallery-selection-hint" onClick={create}><Layers3 size={15} aria-hidden="true" />組成一組</button>
        <button type="button" className="button" data-selection="join-set" disabled={!!readonlyReason || working !== null || !draft.paths.size}
          aria-describedby="gallery-selection-hint" onClick={join}><FolderPlus size={15} aria-hidden="true" />加入素材組…</button>
        <button type="button" className="button primary" data-selection="submit" onClick={submit} title={readonlyReason ?? undefined}
          disabled={!!readonlyReason || working !== null || !draft.paths.size} aria-describedby="gallery-selection-hint"><ShoppingBasket size={15} aria-hidden="true" />
          {working === 'submit' ? '加入中…' : notice?.kind === 'error' && notice.operation === 'submit' ? '重試加入清理籃' : '加入清理籃'}（{number.format(draft.paths.size)}）</button></div>
      <p id="gallery-selection-hint">{readonlyReason ? <><Lock size={13} aria-hidden="true" />{readonlyReason}</> : !hasMedia && !working ? '目前沒有可選取的媒體檔案。' :
        <>{expandedForSelection && '選取時暫時展開單檔。'}按住 Shift 可連續選取；拖到左欄或按 M 可移到類別。待生需求不列入；受保護檔案不會加入清理籃。</>}</p>
    </section>}
    {notice?.kind === 'result' ? <SelectionOutcome result={notice.result} dismiss={dismiss} reviewFields={reviewFields} /> : notice && <p className="selection-notice" role="alert" data-selection="notice">
      {notice.kind === 'error' && (notice.operation === 'collect' ? '未能全選，仍保留原選取。' : '未能確認寫入結果。')}{notice.text}
      {notice.kind === 'error' && notice.operation === 'submit' && <ArrowLink to={href('cleanup')}>查看清理籃</ArrowLink>}
    </p>}
  </>;
}

const pageSize = 12;
export function SelectionOutcome({ result, dismiss, reviewFields }: { result: BulkAssetResult; dismiss: () => void; reviewFields: ReviewField[] }) {
  const [page, setPage] = useState(0);
  const { updated, rejected } = result;
  const pages = Math.ceil(rejected.length / pageSize);
  return <section className="selection-outcome" aria-label="加入清理籃結果" data-selection="outcome">
    <div className="selection-receipt"><strong role="status"><Check size={15} aria-hidden="true" />已列入清理籃 {number.format(updated.length)} 件；未加入 {number.format(rejected.length)} 件</strong>
      <ArrowLink to={href('cleanup')}>查看清理籃</ArrowLink><button type="button" className="icon-button" onClick={dismiss} aria-label="關閉選取結果"><X size={15} /></button></div>
    {!!rejected.length && <details open={rejected.length <= pageSize}><summary>查看未加入的檔案與保護原因</summary>
      <ul className="selection-rejections" aria-label="未加入的檔案">{rejected.slice(page * pageSize, (page + 1) * pageSize).map(item =>
        <li key={item.path} data-selection-rejected={item.path}><code>{item.path}</code><span>{protectionText(item.reasons, reviewFields)}</span></li>)}</ul>
      {pages > 1 && <nav className="rejection-pages" aria-label="未加入項目分頁"><button type="button" className="icon-button" disabled={!page} aria-label="上一頁未加入項目" onClick={() => setPage(page - 1)}><ChevronLeft size={16} /></button>
        <span role="status">第 {number.format(page + 1)} / {number.format(pages)} 頁</span>
        <button type="button" className="icon-button" disabled={page + 1 >= pages} aria-label="下一頁未加入項目" onClick={() => setPage(page + 1)}><ChevronRight size={16} /></button></nav>}
    </details>}
  </section>;
}
