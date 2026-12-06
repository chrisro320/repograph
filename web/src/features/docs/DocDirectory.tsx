import { useEffect, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { href } from '../../routes';
import type { MaturityKey } from '../../shared/documentMaturity';
import { number } from '../../shared/format';
import { shelfCount, shelfKey } from './groups';
import type { DocSection } from './groups';
import { SlidingSelection } from '../../shared/SlidingSelection';

interface Scope { maturity: MaturityKey | null; shelf: string }

function Branch({ group, parent, maturity, shelf }: Scope & { group: DocSection; parent: string }) {
  const key = shelfKey(parent, group.id);
  const selected = shelf === key;
  const inBranch = selected || shelf.startsWith(`${key}/`);
  const [expanded, setExpanded] = useState(inBranch);
  useEffect(() => { if (inBranch) setExpanded(true); }, [inBranch, shelf]);
  return <li><div className="doc-directory-row select-row">
    {group.children.length > 0 && <button type="button" aria-expanded={expanded} aria-label={`${expanded ? '收合' : '展開'}${group.label}`} onClick={() => setExpanded(open => !open)}>
      <ChevronRight size={14} className="disclosure" data-open={expanded || undefined} /></button>}
    <a data-row-primary href={href('docs', { maturity, shelf: key })} aria-current={selected ? 'location' : undefined} title={group.label}
      onClick={event => {
        if (!group.children.length || event.currentTarget.hash !== window.location.hash || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        setExpanded(open => !open);
      }}>
      <span>{group.label}</span><small>{number.format(shelfCount(group.counts, maturity))}</small></a>
  </div>{expanded && group.children.length > 0 && <ul>{group.children.map(child => <Branch key={child.id} group={child} parent={key} maturity={maturity} shelf={shelf} />)}</ul>}</li>;
}

export function DocDirectory({ sections, total, maturity, shelf, home }: Scope & { sections: DocSection[]; total: number; home: boolean }) {
  return <SlidingSelection as="nav" className="doc-directory" aria-label="文件分類" options=".select-row" reflow=".select-row">
    <a className="doc-directory-all select-row" href={href('docs')} aria-current={home ? 'location' : undefined}>文件書架</a>
    <a className="doc-directory-all select-row" href={href('docs', { all: 1, maturity })} aria-current={!home && !shelf ? 'location' : undefined}>全部文件<small>{number.format(total)}</small></a>
    <ul>{sections.map(group => <Branch key={group.id} group={group} parent="" maturity={maturity} shelf={shelf} />)}</ul>
  </SlidingSelection>;
}
