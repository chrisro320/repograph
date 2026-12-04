import { useState } from 'react';
import { ArrowUpRight, CheckCheck, ChevronRight } from 'lucide-react';
import { href } from '../../routes';
import { Button } from '../../design/ui';
import { DocumentRows } from '../../shared/DocumentRows';
import type { MaturityKey } from '../../shared/documentMaturity';
import { number } from '../../shared/format';
import type { DocSection } from './groups';

/** `onAccept` offers a bulk accept on suggestion batches; omit it when the catalog cannot be written. */
type ShelfProps = { maturity: MaturityKey | null; compact?: boolean; currentPath?: string; onAccept?: (group: DocSection) => void };
const headingTags = ['h2', 'h3', 'h4', 'h5', 'h6'] as const;
const ordinal = (i: number) => String(i + 1).padStart(2, '0');
const sectionId = (group: DocSection) => `docs-group-${group.id}`;

function Branch({ group, depth, index, maturity, compact, currentPath, onAccept }: ShelfProps & { group: DocSection; depth: number; index: number }) {
  const [expanded, setExpanded] = useState(!compact && (depth === 0 || !!maturity));
  const Heading = headingTags[Math.min(depth + (compact ? 1 : 0), headingTags.length - 1)];
  return <section className={`doc-branch${depth === 0 ? ' root' : ''}`}>
    <Heading className="doc-branch-heading"><button type="button" aria-expanded={expanded} id={depth === 0 && !compact ? sectionId(group) : undefined} onClick={() => setExpanded(!expanded)}>
      {depth === 0 && !compact && <span className="doc-ordinal" aria-hidden="true">{ordinal(index)}</span>}
      <span className="doc-branch-label">{group.label}</span><small>{number.format(group.count)} 份</small><ChevronRight size={15} aria-hidden="true" />
    </button></Heading>
    {expanded && <div className="doc-branch-body">
      {group.unit && !compact && <a className="doc-unit-link" href={href('units', group.unit)}>{group.unit.id ? '查看單元全部檔案' : `瀏覽${group.label}`}<ArrowUpRight size={13} aria-hidden="true" /></a>}
      {group.suggestion && onAccept && !compact && <Button className="doc-batch-accept" onClick={() => onAccept(group)}>
        <CheckCheck size={15} aria-hidden="true" />整批接受這 {number.format(group.count)} 份建議</Button>}
      {group.docs.length > 0 && <DocumentRows docs={group.docs} maturity={maturity} compact={compact} currentPath={currentPath} />}
      {group.children.map((child, i) => <Branch key={child.id} group={child} depth={depth + 1} index={i} maturity={maturity} compact={compact} currentPath={currentPath} onAccept={onAccept} />)}
      {!group.count && <p className="doc-group-empty">此區尚無文件。</p>}
    </div>}
  </section>;
}

export function DocShelf({ sections, ...props }: ShelfProps & { sections: DocSection[] }) {
  return <div className="doc-index">{sections.map((group, index) => <Branch key={group.id} group={group} depth={0} index={index} {...props} />)}</div>;
}

export function DocJumps({ sections }: { sections: DocSection[] }) {
  return <ol className="doc-jumps">{sections.map((group, i) => <li key={group.id}>
    <button type="button" onClick={() => {
      const button = document.getElementById(sectionId(group));
      if (button?.getAttribute('aria-expanded') === 'false') button.click();
      button?.scrollIntoView({ block: 'start' }); button?.focus({ preventScroll: true });
    }}><span className="doc-ordinal" aria-hidden="true">{ordinal(i)}</span><strong>{group.label}</strong><small>{number.format(group.count)} 份</small><ChevronRight size={14} aria-hidden="true" /></button>
  </li>)}</ol>;
}
