import { Trash2 } from 'lucide-react';
import { Button, Dialog } from '../../design/ui';
import { t } from '../../i18n';
import { Size } from './Details';
import type { PurgeSheet } from './model';

export function PurgeConfirm({ sheet, blocked, close, refresh, submit }: {
  sheet: PurgeSheet; blocked: string | null; close: () => void; refresh: () => void; submit: () => void;
}) {
  return <Dialog title={sheet.all ? t.cleanup.confirmView.allTitle : t.cleanup.confirmView.title} open onClose={close}>
    <div className="cleanup-confirm" data-cleanup="purge-dialog">
      <p className="cleanup-confirm-total">{t.cleanup.confirmView.remaining(sheet.count)}<Size value={sheet.bytes} /></p>
      {blocked && <div className="cleanup-stale" role="alert"><p>{blocked}</p>
        <Button onClick={refresh}>{t.cleanup.confirmView.refresh}</Button></div>}
      <footer><Button onClick={close}>{t.common.cancel}</Button><Button className="primary" data-cleanup="purge" disabled={!!blocked}
        onClick={submit}><Trash2 size={16} aria-hidden="true" />{t.cleanup.confirmView.purge}</Button></footer>
    </div>
  </Dialog>;
}
