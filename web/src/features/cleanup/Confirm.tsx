import { useState } from 'react';
import { ShieldAlert, Trash2 } from 'lucide-react';
import { Button, Dialog } from '../../design/ui';
import { number } from '../../shared/format';
import { Paths, Size } from './Details';
import { purgeInput } from './model';
import type { PurgeSheet } from './model';

interface Actions { blocked: string | null; close: () => void; refresh: () => void }
function Stale({ reason, refresh }: { reason: string; refresh: () => void }) {
  return <div className="cleanup-stale" role="alert"><p>{reason}</p>
    <Button onClick={refresh}>關閉並重新讀取清單</Button></div>;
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
          <Paths title="一併清除的附屬檔" paths={item.sidecars} />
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
