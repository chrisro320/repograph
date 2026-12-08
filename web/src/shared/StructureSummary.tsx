import type { StructureNode, StructureTruncation } from '@contract';
import { number } from './format';

type PathHref = (path: string) => string;
const openLimit = 8;

function Field({ label, node, depth, pathHref }: { label: string; node: StructureNode; depth: number; pathHref: PathHref }) {
  const name = <code className="structure-key">{label || '""'}</code>;
  if (node.kind === 'array' || node.kind === 'object') {
    const shown = node.kind === 'object' ? node.entries.length : node.items.length;
    const count = <span className="structure-count">{node.kind === 'object' ? '物件' : '列表'}・{number.format(node.count)} 項</span>;
    if (!shown) return <div className="structure-field">{name}{count}
      {node.count > 0 && <span className="structure-count">（未展開內容）</span>}</div>;
    return <details open={depth < 2 && node.count <= openLimit}>
      <summary>{name}{count}</summary>
      <ul data-indent={depth < 8 || undefined}>
        {node.kind === 'object'
          ? node.entries.map(({ key, value }) => <li key={key}><Field label={key} node={value} depth={depth + 1} pathHref={pathHref} /></li>)
          : node.items.map((value, i) => <li key={i}><Field label={`[${i}]`} node={value} depth={depth + 1} pathHref={pathHref} /></li>)}
        {node.count > shown && <li className="structure-count">另有 {number.format(node.count - shown)} 項未顯示</li>}
      </ul>
    </details>;
  }
  const value = node.kind === 'null' ? 'null' : node.value === '' ? '""' : String(node.value);
  const firstPath = node.kind === 'string' && node.paths.length === 1 ? node.paths[0] : undefined;
  return <div className="structure-field">
    {name}
    <code className="structure-value">{firstPath === undefined ? value : <a href={pathHref(firstPath)} title={firstPath}>{value}</a>}</code>
    {node.kind === 'string' && node.paths.length > 1 && <ul className="structure-matches" aria-label="符合的專案路徑">
      {node.paths.map(path => <li key={path}><a href={pathHref(path)}>{path}</a></li>)}
    </ul>}
  </div>;
}

export function StructureSummary({ root, truncated, pathHref }: { root: StructureNode; truncated: StructureTruncation; pathHref: PathHref }) {
  return <div className="structure-summary">
    {(truncated.depth || truncated.nodes) && <p className="inline-note">摘要只顯示部分內容，請切換至原文查看。</p>}
    {truncated.links && <p className="inline-note">只顯示部分符合的專案路徑。</p>}
    <Field label="摘要內容" node={root} depth={0} pathHref={pathHref} />
  </div>;
}
