import { Sparkles } from 'lucide-react';
import type { Impact, ImpactHop } from '@contract';
import type { Resource } from '../../api/hooks';
import { Button, Empty, Skeleton } from '../../design/ui';
import { href } from '../../routes';
import { openAssistant } from '../../shared/assistantStore';
import { number } from '../../shared/format';
import { Failure } from '../../shared/ui';

function Hop({ title, hop }: { title: string; hop: ImpactHop }) {
  return <section className="impact-hop">
    <h3>{title} <small>{number.format(hop.files)} 個檔案 · {number.format(hop.refs)} 處引用</small></h3>
    {!hop.complete && <p role="status">分析未完成，下方只列出已找到的引用。</p>}
    {!hop.groups.length && <p>{hop.complete ? '沒有找到引用。' : '目前未找到引用。'}</p>}
    {hop.groups.map(group => <details key={group.module} className="impact-group">
      <summary>{group.label === '.' ? '根目錄' : group.label} <small>{number.format(group.files)} 個檔案 · {number.format(group.refs)} 處引用</small></summary>
      <ul>{group.items.map(item => <li key={item.path}>
        <a className="phase-file" href={href('tree', { path: item.path, line: item.lines[0]?.line })}>{item.path}</a>
        <div className="impact-lines">{item.lines.map((line, index) => <a key={index} title={line.target} href={href('tree', { path: item.path, line: line.line })}>第 {line.line} 行</a>)}</div>
        {item.via.length > 0 && <small className="impact-via">經由 {item.via.map(path => <a key={path} href={href('tree', { path })}>{path}</a>)}</small>}
      </li>)}</ul>
      {group.items.length < group.files && <p>僅列出前 {number.format(group.items.length)} 個檔案。</p>}
    </details>)}
  </section>;
}

export function ImpactView({ path, resource, retry, showPending, askable }: {
  path: string; resource: Resource<Impact>; retry: () => void; showPending: boolean; askable: boolean;
}) {
  if (resource.state === 'loading') return showPending ? <Skeleton variant="rows" count={4} label="讀取影響範圍…" /> : null;
  if (resource.state === 'error') return <Failure error={resource.error} retry={retry} />;
  const { direct, second, files, type } = resource.data;
  if (type === 'missing' && !direct.files && !second.files) return <Empty title="找不到這個路徑" />;
  return <div className="impact-view">
    <p>若改動這裡，可先檢查下列引用。{type === 'dir' && <>這個資料夾包含 {number.format(files)} 個檔案。</>}</p>
    <Hop title="直接引用這裡" hop={direct} />
    <Hop title="引用上面這些檔案" hop={second} />
    {askable && <Button className="quiet" onClick={() => openAssistant([], { kind: 'impact', path })}><Sparkles size={16} aria-hidden="true" />交給助理</Button>}
  </div>;
}
