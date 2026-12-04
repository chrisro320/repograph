import { useEffect, useState } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { href } from '../../routes';
import type { MaturityKey } from '../../shared/documentMaturity';
import { number } from '../../shared/format';
import { shelfKey } from './groups';
import type { DocSection } from './groups';

interface Scope { maturity: MaturityKey | null; shelf: string }

function Branch({ group, parent, maturity, shelf }: Scope & { group: DocSection; parent: string }) {
  const key = shelfKey(parent, group.id);
  const selected = shelf === key;
  const inBranch = selected || shelf.startsWith(`${key}/`);
  const [expanded, setExpanded] = useState(inBranch);
  useEffect(() => { if (inBranch) setExpanded(true); }, [inBranch, shelf]);
  return <li><div className="doc-directory-row" data-current={selected || undefined}>
    {group.children.length > 0 && <button type="button" aria-expanded={expanded} aria-label={`${expanded ? '收合' : '展開'}${group.label}`} onClick={() => setExpanded(open => !open)}>
      {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}</button>}
    <a href={href('docs', { maturity, shelf: key })} aria-current={selected ? 'location' : undefined} title={group.label}>
      <span>{group.label}</span><small>{number.format(group.count)}</small></a>
  </div>{expanded && group.children.length > 0 && <ul>{group.children.map(child => <Branch key={child.id} group={child} parent={key} maturity={maturity} shelf={shelf} />)}</ul>}</li>;
}

export function DocDirectory({ sections, total, maturity, shelf }: Scope & { sections: DocSection[]; total: number }) {
  return <nav className="doc-directory" aria-label="文件分類">
    <a className="doc-directory-all" href={href('docs', { maturity })} aria-current={!shelf ? 'location' : undefined}>全部文件<small>{number.format(total)}</small></a>
    <ul>{sections.map(group => <Branch key={group.id} group={group} parent="" maturity={maturity} shelf={shelf} />)}</ul>
  </nav>;
}
