import { useState } from 'react';
import { Archive, ShieldAlert, Trash2 } from 'lucide-react';
import { Button, Dialog } from '../../design/ui';
import { bytes, number } from '../../shared/format';
import { Digest, Paths, Size } from './Details';
import { gitStates, purgeInput, risks } from './model';
import type { MoveSheet, PurgeSheet } from './model';

interface Actions { blocked: string | null; close: () => void; refresh: () => void }
function Stale({ reason, refresh }: { reason: string; refresh: () => void }) {
  return <div className="cleanup-stale" role="alert"><p>{reason}</p>
    <Button onClick={refresh}>關閉並重新讀取清單</Button></div>;
}

export function MoveConfirm({ sheet, blocked, close, refresh, submit }: Actions & { sheet: MoveSheet; submit: (reason: string, chosen: ReadonlySet<string>) => void }) {
  const [reason, setReason] = useState('清理籃整理');
  // Only "safe" items start ticked: a 需確認 item moves after the reviewer has read its notes and ticked it.
  const [chosen, setChosen] = useState<ReadonlySet<string>>(() => new Set(sheet.items.filter(item => item.risk === 'safe').map(item => item.path)));
  const safe = sheet.items.filter(item => item.risk === 'safe').length, review = sheet.items.length - safe;
  const picked = sheet.items.filter(item => chosen.has(item.path));
  const ordered = [...sheet.items.filter(item => item.risk !== 'safe'), ...sheet.items.filter(item => item.risk === 'safe')];
  const toggle = (path: string, on: boolean) => setChosen(previous => {
    const next = new Set(previous);
    if (on) next.add(path); else next.delete(path);
    return next;
  });
  return <Dialog title="核對移入清單" open onClose={close}>
    <div className="cleanup-confirm" data-cleanup="apply-dialog">
      <div className="cleanup-confirm-intro"><p><strong>{number.format(sheet.items.length)} 件素材</strong> · <Size value={sheet.bytes} /></p>
        <dl className="cleanup-confirm-risks" aria-label="風險分布">
          <div className="risk-review"><dt>需確認</dt><dd>{number.format(review)} 件 · 勾選後才移入</dd></div>
          <div><dt>安全</dt><dd>{number.format(safe)} 件 · 預設移入</dd></div>
          <div><dt>受保護</dt><dd>{number.format(sheet.protectedCount)} 件 · 不會移動</dd></div>
        </dl>
        <p>含 {number.format(sheet.sidecars)} 個 Godot 附屬檔。移入回收區後隨時可還原；只有「永久清除」會刪除檔案，未經 Git 保存的檔案清除後無法取回。</p>
        <div className="cleanup-confirm-picked" aria-live="polite"><strong>本次移入 {number.format(picked.length)} 件</strong>
          {picked.length ? <ul>{picked.map(item => <li key={item.path}><code>{item.path}</code><span>{bytes(item.size)}</span></li>)}</ul>
            : <span>尚未勾選；下方逐項勾選後才會移入。</span>}</div></div>
      <div className="cleanup-confirm-scroll" tabIndex={0} aria-label="移入路徑與完整指紋">
        <ol className="cleanup-manifest">{ordered.map(item => <li key={item.path}>
          <header><label className="cleanup-pick"><input type="checkbox" data-cleanup-pick={item.path} checked={chosen.has(item.path)} disabled={!!blocked}
            onChange={event => toggle(item.path, event.target.checked)} /><strong><code>{item.path}</code></strong></label><Size value={item.size} /></header>
          <p className={`cleanup-meta risk-${item.risk}`}>{risks[item.risk]} · {item.git ? gitStates[item.git] : '無 Git 紀錄'}</p>
          {item.notes.map((note, i) => <p key={i} className="cleanup-note">{note}</p>)}
          <Paths title="一併移入的 Godot 附屬檔" paths={item.sidecars} />
          <Paths title="相同內容" paths={item.duplicates} /><Digest hash={item.sha256} />
        </li>)}</ol>
        <label className="cleanup-field">批次備註<input value={reason} onChange={event => setReason(event.target.value)} placeholder="清理籃整理" /></label>
      </div>
      {blocked ? <Stale reason={blocked} refresh={refresh} /> : <p className="cleanup-fine">只送出勾選的路徑與指紋，未勾選的素材留在清理籃。執行時會再檢查保護狀態，內容已變動的檔案將跳過。</p>}
      <footer><Button onClick={close}>取消</Button><Button className="primary" disabled={!!blocked || !picked.length}
        data-cleanup="apply" onClick={() => { if (!blocked && picked.length) submit(reason, chosen); }}><Archive size={16} aria-hidden="true" />
        移入 {number.format(picked.length)} 件 · {bytes(picked.reduce((sum, item) => sum + item.size, 0))}</Button></footer>
    </div>
  </Dialog>;
}

export function PurgeConfirm({ sheet, blocked, close, refresh, submit }: Actions & { sheet: PurgeSheet; submit: (typed: string) => void }) {
  const [typed, setTyped] = useState('');
  const allowed = !blocked && purgeInput(sheet, typed) !== null;
  return <Dialog title="永久清除這個批次？" open onClose={close}>
    <div className="cleanup-confirm" data-cleanup="purge-dialog">
      <div className="cleanup-confirm-scroll" tabIndex={0} aria-label="永久清除的範圍">
        <p className="cleanup-caution"><ShieldAlert size={18} aria-hidden="true" />此動作無法撤銷。已還原的檔案不受影響；仍在回收區的檔案與附屬檔將永久刪除。</p>
        <p className="cleanup-confirm-total">尚存 {number.format(sheet.held.length)} 件 · <Size value={sheet.bytes} /></p>
        {sheet.held.length > 0 && <ul className="cleanup-manifest">{sheet.held.map(item => <li key={item.path}><code>{item.path}</code>
          <Paths title="一併清除的 Godot 附屬檔" paths={item.sidecars} />
          {item.git !== 'tracked' && <p className="cleanup-note">無可確認的 Git 副本，請先核對其他備份。</p>}</li>)}</ul>}
      </div>
      {blocked ? <Stale reason={blocked} refresh={refresh} /> : <label className="cleanup-field">輸入完整批次編號以確認：
        <code>{sheet.id}</code><input data-cleanup="purge-confirm" autoComplete="off" autoCapitalize="none" spellCheck={false}
          value={typed} onChange={event => setTyped(event.target.value)} /></label>}
      <footer><Button onClick={close}>取消</Button><Button className="primary" data-cleanup="purge" disabled={!allowed}
        onClick={() => { if (allowed) submit(typed); }}><Trash2 size={16} aria-hidden="true" />永久清除批次</Button></footer>
    </div>
  </Dialog>;
}
