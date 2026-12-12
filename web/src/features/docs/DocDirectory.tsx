import { t } from '../../i18n';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import type { TaxNode } from '@contract';
import { href } from '../../routes';
import type { MaturityKey } from '../../shared/documentMaturity';
import { AtlasDirectoryCount, AtlasDirectoryDisclosure, AtlasDirectorySearch } from '../../shared/AtlasDirectory';
import { shelfCount, shelfKey } from './groups';
import type { DocSection } from './groups';
import { SlidingSelection } from '../../shared/SlidingSelection';
import { DocDirectoryPreview, useDocDirectoryPreview } from './DocDirectoryPreview';
import type { DocDirectoryPreviewController } from './DocDirectoryPreview';

interface Scope { maturity: MaturityKey | null; shelf: string }

function searchNodes(sections: DocSection[], parent: string, maturity: MaturityKey | null): TaxNode[] {
  return sections.map(group => {
    const id = shelfKey(parent, group.id);
    return { id, label: group.label, count: shelfCount(group.counts, maturity), children: searchNodes(group.children, id, maturity),
      note: '', suggested: 0, oversized: false, cover: null, previews: [] };
  });
}

function Branch({ group, parent, depth, maturity, shelf, preview }: Scope & { group: DocSection; parent: string; depth: number; preview: DocDirectoryPreviewController }) {
  const key = shelfKey(parent, group.id);
  const selected = shelf === key;
  const inBranch = selected || shelf.startsWith(`${key}/`);
  const [expanded, setExpanded] = useState(inBranch);
  useEffect(() => { if (inBranch) setExpanded(true); }, [inBranch, shelf]);
  return <li><div className="atlas-directory-row select-row" style={{ '--atlas-depth': depth } as CSSProperties} data-doc-directory-row={key}
    onPointerEnter={event => preview.enter({ group, key, anchor: event.currentTarget }, event)}
    onPointerLeave={() => preview.scheduleClose()}>
    {group.children.length > 0 && <AtlasDirectoryDisclosure label={group.label} expanded={expanded} onToggle={() => setExpanded(open => !open)} />}
    <a className="atlas-directory-link" data-row-primary href={href('docs', { maturity, shelf: key })} aria-current={selected ? 'location' : undefined}
      onClick={event => {
        preview.dismiss();
        if (!group.children.length || event.currentTarget.hash !== window.location.hash || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        setExpanded(open => !open);
      }}>
      <span className="atlas-directory-label">{group.label}</span><AtlasDirectoryCount count={shelfCount(group.counts, maturity)} /></a>
  </div>{expanded && group.children.length > 0 && <ul className="atlas-directory-list">{group.children.map(child => <Branch key={child.id} group={child} parent={key} depth={depth + 1} maturity={maturity} shelf={shelf} preview={preview} />)}</ul>}</li>;
}

export function DocDirectory({ sections, total, maturity, shelf, home }: Scope & { sections: DocSection[]; total: number; home: boolean }) {
  const nodes = useMemo(() => searchNodes(sections, '', maturity), [sections, maturity]);
  const railRef = useRef<HTMLElement>(null);
  const preview = useDocDirectoryPreview(maturity, shelf, sections);
  const allDocs = href('docs', { all: 1, maturity });
  return <nav ref={railRef} className="atlas-directory-content" aria-label={t.docs.categoryNav}>
    <AtlasDirectorySearch label={t.docs.docCategory} nodes={nodes} maxLeaf={null} value={shelf || null} filter={{}} clearLabel={t.docs.allDocs}
      onChange={id => { window.location.hash = id ? href('docs', { maturity, shelf: id }) : allDocs; }} />
    <SlidingSelection className="atlas-directory-scroll" options=".select-row" reflow=".select-row">
      <a className="atlas-directory-shortcut select-row" href={allDocs} aria-current={!home && !shelf ? 'location' : undefined}>
        <span className="atlas-directory-label">{t.docs.allDocs}</span><AtlasDirectoryCount count={total} />
      </a>
      <a className="atlas-directory-shortcut select-row" href={href('docs')} aria-current={home ? 'location' : undefined}><span className="atlas-directory-label">{t.docs.shelf}</span></a>
      <ul className="atlas-directory-list">{sections.map(group => <Branch key={group.id} group={group} parent="" depth={0} maturity={maturity} shelf={shelf} preview={preview} />)}</ul>
    </SlidingSelection>
    <DocDirectoryPreview controller={preview} maturity={maturity} containerRef={railRef} />
  </nav>;
}
