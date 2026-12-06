import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { CircleAlert, ScanLine } from 'lucide-react';
import type { Meta } from '@contract';
import { PageHeading } from '../design/ui';
import { errorMessage } from '../api/hooks';
import { bytes, number } from '../shared/format';
import { Failure } from '../shared/ui';

function CompletedScan({ scan }: { scan: Meta['scan'] }) {
  const [elapsed, setElapsed] = useState(false);
  useEffect(() => {
    if (!scan.carried) return;
    const timer = window.setTimeout(() => setElapsed(true), 6000);
    return () => window.clearTimeout(timer);
  }, [scan.carried]);
  return <span className="scan-tag" role="status" title={`${number.format(scan.files)} 個檔案 · ${bytes(scan.bytes)}`}><span className="scan-dot" />
    {scan.carried && !elapsed ? `已延續 ${number.format(scan.carried)} 件搬移檔案的原紀錄` : '掃描完成'}</span>;
}

export function ScanIndicator({ meta }: { meta: Meta | null }) {
  if (!meta) return <span className="scan-tag muted" role="status"><ScanLine size={14} />連線中</span>;
  const { scan } = meta;
  if (scan.state === 'error') return <span className="scan-tag failed" role="status" title={scan.error ?? undefined}><CircleAlert size={14} />掃描失敗</span>;
  if (scan.state !== 'ready') return <span className="scan-tag" role="status"><span className="scan-dot running" />{scan.version > 0
    ? '偵測到變更，更新中…' : <>掃描中<span className="scan-files"> · {number.format(scan.files)} 檔</span></>}</span>;
  return <CompletedScan key={scan.version} scan={scan} />;
}

const localClock = new Intl.DateTimeFormat('zh-TW', {
  hourCycle: 'h23', hour: '2-digit', minute: '2-digit', second: '2-digit',
});

export function WatchDetails({ meta: { scan, watch }, rescan, rescanning, error }: {
  meta: Meta; rescan: () => void; rescanning: boolean; error: unknown;
}) {
  const degraded = watch.state !== 'active';
  return <div className="watch-details">
    {degraded && <>
      <strong>{watch.state === 'paused' ? '自動更新暫停' : '正在恢復自動更新'}</strong>
      <p>目前可繼續查看上次掃描的內容；要確認最新變更，可以手動掃描。</p>
      {watch.error && <details><summary>查看原因</summary><p>{watch.error}</p></details>}
      {watch.since && <p>自 <time dateTime={watch.since} title={watch.since}>{localClock.format(new Date(watch.since))}</time> 起</p>}</>}
    <div className="watch-verification">
      {scan.completed_at ? <small>上次掃描 <time dateTime={scan.completed_at} title={scan.completed_at}>
        {localClock.format(new Date(scan.completed_at))}</time></small> : <small>尚未完成首次掃描</small>}
      <button type="button" className="button" onClick={rescan} disabled={rescanning}>{rescanning ? '掃描中…' : '立即掃描'}</button>
    </div>
    {error != null && <p className="accent-ink" role="alert">{errorMessage(error)}</p>}
  </div>;
}

export function ScanContent({ meta, error, refresh, rescan, title, children }: {
  meta: Meta | null; error: unknown; refresh: () => void; rescan: () => void; title: string; children: ReactNode;
}) {
  if (meta && meta.scan.version > 0) return children;
  return <section className="work-main workspace-start">
    <PageHeading name={meta?.project_name ?? '本機專案'} title={title} />
    {error != null ? <Failure error={error} retry={refresh} /> : meta?.scan.state === 'error'
      ? <Failure error={new Error(meta.scan.error ?? '專案掃描失敗。')} retry={rescan} />
      : <div className="scan-progress" role="status"><p>{meta ? '正在整理專案檔案…' : '正在開啟本機專案…'}</p><progress aria-label="掃描進度" />
        {meta && <span>{number.format(meta.scan.files)} 個檔案已掃描 · {bytes(meta.scan.bytes)}</span>}</div>}
  </section>;
}
