import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { CircleAlert, ScanLine } from 'lucide-react';
import type { Meta } from '@contract';
import { Loading, PageHeading } from '../design/ui';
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

export function WatchDetails({ meta: { scan, watch }, rescan, rescanning }: {
  meta: Meta; rescan: () => void; rescanning: boolean;
}) {
  const degraded = watch.state !== 'active';
  return <div className="watch-details">
    {degraded && <><strong role="status">{watch.state === 'paused' ? '自動更新暫停' : '正在恢復自動更新並核對…'}</strong>
      {watch.error && <p>{watch.error}</p>}
      {watch.since && <p>自 <time dateTime={watch.since} title={watch.since}>{localClock.format(new Date(watch.since))}</time> 起</p>}</>}
    <div className="watch-verification">
      {scan.completed_at ? <small>{degraded ? '最後成功掃描' : '最後核對'} <time dateTime={scan.completed_at} title={scan.completed_at}>
        {localClock.format(new Date(scan.completed_at))}</time></small> : <small>尚未完成首次掃描</small>}
      {degraded && <button type="button" className="button" onClick={rescan} disabled={rescanning}>立即重試</button>}
    </div>
  </div>;
}

export function ScanContent({ meta, error, refresh, rescan, title, index, children }: {
  meta: Meta | null; error: unknown; refresh: () => void; rescan: () => void; title: string; index: string; children: ReactNode;
}) {
  if (meta && meta.scan.version > 0) return children;
  return <section className="work-main">
    <PageHeading index={index} name="專案典藏" title={title} />
    {error != null ? <Failure error={error} retry={refresh} /> : meta?.scan.state === 'error'
      ? <Failure error={new Error(meta.scan.error ?? '專案掃描失敗。')} retry={rescan} />
      : <div className="scan-progress" role="status"><Loading>正在建立專案索引…</Loading><progress aria-label="掃描進度" />
        {meta && <span>{number.format(meta.scan.files)} 個檔案已掃描 · {bytes(meta.scan.bytes)}</span>}</div>}
  </section>;
}
