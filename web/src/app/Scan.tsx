import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { CircleAlert, CircleCheck, Files, FolderSymlink, HardDrive, LoaderCircle, ScanLine } from 'lucide-react';
import type { Meta } from '@contract';
import { UserFacingError } from '../api';
import { PageHeading } from '../design/ui';
import { errorMessage } from '../api/hooks';
import { locale, number, t } from '../i18n';
import { bytes } from '../shared/format';
import { Failure } from '../shared/ui';

function CompletedScan({ scan }: { scan: Meta['scan'] }) {
  const [elapsed, setElapsed] = useState(false);
  useEffect(() => {
    if (!scan.carried) return;
    const timer = window.setTimeout(() => setElapsed(true), 6000);
    return () => window.clearTimeout(timer);
  }, [scan.carried]);
  return <span className="scan-tag" role="status">
    <CircleCheck size={20} aria-hidden="true" />
    <span className="visually-hidden">{t.app.scan.completed} {t.app.scan.filesSize(scan.files, bytes(scan.bytes))}</span>
    {scan.carried && !elapsed ? <><FolderSymlink size={16} aria-hidden="true" /><span aria-hidden="true">{number.format(scan.carried)}</span>
      <span className="visually-hidden">{t.app.scan.carried(scan.carried)}</span></> :
      <span className="scan-data" aria-hidden="true"><Files size={16} />{number.format(scan.files)}<HardDrive size={16} />{bytes(scan.bytes)}</span>}
  </span>;
}

export function ScanIndicator({ meta }: { meta: Meta | null }) {
  if (!meta) return <span className="scan-tag muted" role="status" aria-label={t.app.scan.connecting}><ScanLine size={20} aria-hidden="true" /></span>;
  const { scan } = meta;
  if (scan.state === 'error') return <span className="scan-tag failed" role="status" title={scan.error ?? undefined}><CircleAlert size={14} />{t.app.scan.failed}</span>;
  if (scan.state !== 'ready') return <span className="scan-tag" role="status"><LoaderCircle size={20} className="running spinning" aria-hidden="true" />
    <span className="visually-hidden">{scan.version > 0 ? t.app.scan.updating : t.app.scan.scanning(t.app.scan.fileCount(scan.files))}</span>
    <span className="scan-data" aria-hidden="true"><Files size={16} />{number.format(scan.files)}</span></span>;
  return <CompletedScan key={scan.version} scan={scan} />;
}

const localClock = new Intl.DateTimeFormat(locale, {
  hourCycle: 'h23', hour: '2-digit', minute: '2-digit', second: '2-digit',
});

export function WatchDetails({ meta: { scan, watch }, rescan, rescanning, error }: {
  meta: Meta; rescan: () => void; rescanning: boolean; error: unknown;
}) {
  const degraded = watch.state !== 'active';
  return <div className="watch-details">
    {degraded && <>
      <strong>{watch.state === 'paused' ? t.app.watchPaused : t.app.watchRecovering}</strong>
      {watch.error && <details><summary>{t.app.scan.reason}</summary><p>{watch.error}</p></details>}
      {watch.since && <p>{t.app.scan.since(<time key="time" dateTime={watch.since} title={watch.since}>{localClock.format(new Date(watch.since))}</time>)}</p>}</>}
    <div className="watch-verification">
      {scan.completed_at ? <small>{t.app.scan.last(<time key="time" dateTime={scan.completed_at} title={scan.completed_at}>
        {localClock.format(new Date(scan.completed_at))}</time>)}</small> : <small>{t.app.scan.never}</small>}
      <button type="button" className="button" onClick={rescan} disabled={rescanning}>{rescanning ? t.app.scan.inProgress : t.app.scan.now}</button>
    </div>
    {error != null && <p className="alert-ink" role="alert">{errorMessage(error)}</p>}
  </div>;
}

export function ScanContent({ meta, error, refresh, rescan, title, children }: {
  meta: Meta | null; error: unknown; refresh: () => void; rescan: () => void; title: string; children: ReactNode;
}) {
  if (meta && meta.scan.version > 0) return children;
  return <section className="work-main workspace-start">
    <PageHeading name={meta?.project_name ?? t.app.localProject} title={title} />
    {error != null ? <Failure error={error} retry={refresh} /> : meta?.scan.state === 'error'
      ? <Failure error={new UserFacingError(meta.scan.error ?? t.app.scan.error)} retry={rescan} />
      : <div className="scan-progress" role="status"><p>{meta ? t.app.scan.organizing : t.app.scan.opening}</p><progress aria-label={t.app.scan.progress} />
        {meta && <span>{t.app.scan.scanned(meta.scan.files, bytes(meta.scan.bytes))}</span>}</div>}
  </section>;
}
