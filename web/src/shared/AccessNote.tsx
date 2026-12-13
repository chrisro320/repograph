import { t } from '../i18n';
import { useState } from 'react';
import { LockKeyhole } from 'lucide-react';
import type { Meta } from '@contract';
import { mockControls } from '../api';
import { errorMessage, refreshMeta } from '../api/hooks';
import { projectHost } from './projectHost';

type Access = Pick<Meta, 'read_only' | 'catalog_writable'>;

export function accessIssue(meta: Access | null | undefined) {
  if (!meta) return null;
  return meta.read_only ? t.shared.general.readOnly : meta.catalog_writable ? null : t.shared.general.catalogNotWritable;
}

function unlocker(meta: Meta) {
  if (!meta.read_only) return null;
  const host = projectHost(!!meta.switchable);
  if (host) return () => host.setReadOnly(false);
  const mock = mockControls;
  return mock ? async () => { mock.toggleReadOnly(); refreshMeta(); } : null;
}

export function AccessNote({ meta, className = '', ...data }: { meta: Meta | null | undefined; className?: string; [key: `data-${string}`]: string | undefined }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const issue = accessIssue(meta);
  if (!meta || !issue) return null;
  const unlock = unlocker(meta);
  async function run() {
    if (!unlock) return;
    setBusy(true);
    setError(null);
    try { await unlock(); } catch (failure) { setError(failure); } finally { setBusy(false); }
  }
  return <p className={`access-note ${className}`} role="note" {...data}><LockKeyhole size={16} aria-hidden="true" /><span>{issue}
    {unlock && <button type="button" className="inline-link" disabled={busy} onClick={() => void run()}>{busy ? t.shared.accessNote.unlocking : t.shared.accessNote.unlockReadOnly}</button>}
    {error != null && <span role="alert"> {errorMessage(error)}</span>}</span></p>;
}
