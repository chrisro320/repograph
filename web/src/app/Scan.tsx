import type { ReactNode } from 'react';
import { CircleAlert, ScanLine } from 'lucide-react';
import type { Meta } from '@contract';
import { Loading, PageHeading } from '../design/ui';
import { bytes, number } from '../shared/format';
import { Failure } from '../shared/ui';

export function ScanIndicator({ meta }: { meta: Meta | null }) {
  if (!meta) return <span className="scan-tag muted" role="status"><ScanLine size={14} />連線中</span>;
  const { scan } = meta;
  if (scan.state === 'error') return <span className="scan-tag failed" role="status" title={scan.error ?? undefined}><CircleAlert size={14} />掃描失敗</span>;
  if (scan.state !== 'ready') return <span className="scan-tag" role="status"><span className="scan-dot running" />{scan.version > 0
    ? '偵測到變更，更新中…' : <>掃描中<span className="scan-files"> · {number.format(scan.files)} 檔</span></>}</span>;
  return <span className="scan-tag" role="status" title={`${number.format(scan.files)} 個檔案 · ${bytes(scan.bytes)}`}><span className="scan-dot" />掃描完成</span>;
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
