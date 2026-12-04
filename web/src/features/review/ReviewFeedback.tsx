import { useEffect, useRef } from 'react';
import { CircleAlert, RefreshCw } from 'lucide-react';
import type { ReviewField } from '@contract';
import { Button } from '../../design/ui';
import { statuses } from '../../shared/format';
import { actions, cleanupLabels, fieldLabels, isStamp, provenanceKeys, provenanceLabels } from './catalog';
import type { Field, Fields } from './catalog';
import { actionName } from './useReviewEditor';
import type { ReviewEditor } from './useReviewEditor';

function FieldValue({ field, fields, reviewFields }: { field: Field; fields: Fields; reviewFields: ReviewField[] }) {
  if (field === 'provenance') {
    const value = fields.provenance;
    return value ? <dl className="review-compare-record">{provenanceKeys.map(key => <div key={key}>
      <dt>{provenanceLabels[key]}</dt><dd>{value[key] || '未填寫'}</dd>
    </div>)}</dl> : <>沒有溯源紀錄</>;
  }
  if (field === 'tags') return fields.tags.length ? <ul>{fields.tags.map((tag, i) => <li key={i}>{tag}</li>)}</ul> : <>沒有標籤</>;
  if (field === 'cleanup') return <>{fields.cleanup ? cleanupLabels[fields.cleanup] : '不標記'}</>;
  if (field === 'fields') return <dl className="review-compare-record">{reviewFields.map(({ id, label }) => {
    const value = fields.fields[id];
    return <div key={id}><dt>{label}</dt><dd>{typeof value === 'boolean' ? (value ? '是' : '否') : value || '未填寫'}</dd></div>;
  })}</dl>;
  return <>{fields[field] || '未填寫'}</>;
}

export function ReviewFeedback({ editor, reviewFields }: { editor: ReviewEditor; reviewFields: ReviewField[] }) {
  const { notice, conflict, copy } = editor;
  const box = useRef<HTMLDivElement>(null);
  const kind = conflict?.kind ?? notice?.kind;
  useEffect(() => { if (kind === 'conflict' || kind === 'failed' || kind === 'readonly' || kind === 'protected') box.current?.focus(); }, [kind]);
  if (notice?.kind === 'saving') return <p className="review-feedback" role="status">正在{actionName(notice.action)}…</p>;
  if (notice?.kind === 'readonly') return <div className="review-feedback review-warning" role="alert" ref={box} tabIndex={-1}>
    圖錄拒絕寫入，沒有套用變更。草稿已保留，請先恢復圖錄的寫入權限。
  </div>;
  if (notice?.kind === 'protected') return <div className="review-feedback review-warning" data-review="protected" role="alert" ref={box} tabIndex={-1}>
    <h3>沒有加入清理籃</h3><p>{notice.reason}</p>
  </div>;
  if (conflict && copy) {
    const latest = conflict.latest;
    return <div className="review-feedback review-warning" data-review="conflict" ref={box} tabIndex={-1}>
      <h3><CircleAlert size={16} aria-hidden="true" />{latest ? '核對最新圖錄' : '圖錄版本衝突'}</h3>
      {!latest ? <>
        <p role="alert">其他變更已更新圖錄。草稿仍在這裡；重新讀取後再決定要儲存的內容。</p>
        {conflict.error && <p role="alert">讀取失敗：{conflict.error}</p>}
        <Button data-review="conflict-refresh" disabled={conflict.refreshing} onClick={() => void editor.refreshConflict()}>
          <RefreshCw size={14} aria-hidden="true" />{conflict.refreshing ? '讀取中…' : '讀取最新版本'}
        </Button>
      </> : <>
        <p>目前狀態：<strong>{statuses[latest.status]}</strong><br />圖錄版本：<code>{latest.revision}</code></p>
        {conflict.action && conflict.action !== 'fields' && <p>先前選擇「{actionName(conflict.action)}」，尚未套用。</p>}
        {latest.conflicts.length ? <><p>以下欄位有不同修改。請逐項決定要保留的內容。</p>
          {latest.conflicts.map(key => <section className="review-compare" key={key} data-review={`compare-${key}`}>
            <h4>{fieldLabels[key]}</h4>
            <div><b>最新圖錄</b><div className="review-value"><FieldValue fields={latest.fields} field={key} reviewFields={reviewFields} /></div>
              <Button disabled={editor.readOnly} onClick={() => editor.resolve(key, true)}>採用圖錄</Button></div>
            <div><b>我的草稿</b><div className="review-value"><FieldValue fields={copy.draft} field={key} reviewFields={reviewFields} /></div>
              <Button disabled={editor.readOnly} onClick={() => editor.resolve(key, false)}>保留草稿</Button></div>
          </section>)}
        </> : <p>已保留未衝突的修改。確認後可繼續編輯；不會自動送出。</p>}
        <Button data-review="conflict-confirm" disabled={editor.readOnly || latest.conflicts.length > 0}
          onClick={editor.confirm}>確認比較結果</Button>
      </>}
    </div>;
  }
  if (notice?.kind === 'failed') return <div className="review-feedback review-warning" data-review="write-error" role="alert" ref={box} tabIndex={-1}>
    <h3>未能{actionName(notice.action)}</h3><p>{notice.error} 草稿已保留。</p>
    <Button data-review="retry" disabled={editor.locked || (notice.action === 'fields' && !editor.metadataDirty) ||
      (notice.action === 'category' && copy?.draft.category === copy?.base.category) || (notice.action === 'basket' && !!editor.basketReason)}
      onClick={() => void editor.save(notice.action)}>重試{actionName(notice.action)}</Button>
  </div>;
  if (notice?.kind === 'reviewed') return <p className="review-feedback" role="status">已確認最新圖錄。{notice.action ? `如仍需變更，請再按「${actionName(notice.action)}」。` : '可繼續編輯或選擇新的審閱狀態。'}</p>;
  if (notice?.kind === 'saved') return <p className="review-feedback review-success" role="status" data-review="saved">
    {notice.action && isStamp(notice.action) ? `已標記為「${actions[notice.action]}」。` : notice.action === 'basket' ? '已加入清理籃，檔案仍在原處。'
      : notice.action === 'category' ? '類別已儲存。' : '審閱資料已儲存。'}
    {editor.dirty && '其他修改尚未儲存。'}
  </p>;
  return null;
}
