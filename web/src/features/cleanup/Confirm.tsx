import { useState } from 'react';
import { ShieldAlert, Trash2 } from 'lucide-react';
import { Button, Dialog } from '../../design/ui';
import { t } from '../../i18n';
import { Paths, Size } from './Details';
import { purgeInput } from './model';
import type { PurgeSheet } from './model';

interface Actions { blocked: string | null; close: () => void; refresh: () => void }
function Stale({ reason, refresh }: { reason: string; refresh: () => void }) {
  return <div className="cleanup-stale" role="alert"><p>{reason}</p>
    <Button onClick={refresh}>{t.cleanup.confirmView.refresh}</Button></div>;
}

export function PurgeConfirm({ sheet, blocked, close, refresh, submit }: Actions & { sheet: PurgeSheet; submit: (typed: string) => void }) {
  const [typed, setTyped] = useState('');
  const allowed = !blocked && purgeInput(sheet, typed) !== null;
  return <Dialog title={t.cleanup.confirmView.title} open onClose={close}>
    <div className="cleanup-confirm" data-cleanup="purge-dialog">
      <div className="cleanup-confirm-scroll" tabIndex={0} aria-label={t.cleanup.confirmView.scope}>
        <p className="cleanup-caution"><ShieldAlert size={20} aria-hidden="true" />{t.cleanup.confirmView.caution}</p>
        <p className="cleanup-confirm-total">{t.cleanup.confirmView.remaining(sheet.held.length)}<Size value={sheet.bytes} /></p>
        {sheet.held.length > 0 && <ul className="cleanup-manifest">{sheet.held.map(item => <li key={item.path}><code data-copy-path={item.path} tabIndex={0}>{item.path}</code>
          <Paths title={t.cleanup.confirmView.sidecars} paths={item.sidecars} />
          {item.git !== 'tracked' && <p className="cleanup-note">{t.cleanup.confirmView.noBackup}</p>}</li>)}</ul>}
      </div>
      {blocked ? <Stale reason={blocked} refresh={refresh} /> : <label className="cleanup-field">{t.cleanup.confirmView.typeBatch}
        <code>{sheet.id}</code><input data-cleanup="purge-confirm" autoComplete="off" autoCapitalize="none" spellCheck={false}
          value={typed} onChange={event => setTyped(event.target.value)} /></label>}
      <footer><Button onClick={close}>{t.common.cancel}</Button><Button className="primary" data-cleanup="purge" disabled={!allowed}
        onClick={() => { if (allowed) submit(typed); }}><Trash2 size={16} aria-hidden="true" />{t.cleanup.confirmView.purge}</Button></footer>
    </div>
  </Dialog>;
}
