import { createContext, useContext } from 'react';
import { ArrowLeft, Library } from 'lucide-react';
import { t } from '../i18n';
import { parseHash } from '../routes';
import { plainClick, returnToSource } from './sourceHistory';
import type { SourceEntry } from './sourceHistory';

export const SourceContext = createContext<SourceEntry | null>(null);

function label(source: NonNullable<SourceEntry['source']>) {
  if (source.overlay === 'search') return t.common.search;
  if (source.overlay === 'assistant') return t.assistant.title;
  if (source.overlay === 'shelf') return t.docs.searchResults;
  const { view, params } = parseHash(source.hash);
  const path = params.get('quick') || params.get('path') || params.get('id');
  if (!path) return view === 'docs' && !params.size ? t.docs.shelf : t.app.sections[view];
  const heading = params.get('heading');
  const line = params.get('line');
  const name = path.split('/').at(-1) || path;
  return heading ? `${name} · ${heading}` : line ? `${name}:${line}` : name;
}

function sameList(left: string, right: string) {
  const a = parseHash(left), b = parseHash(right);
  a.params.sort(); b.params.sort();
  return a.view === b.view && a.params.toString() === b.params.toString();
}

export function SourceLink({ parent, sidebar = false }: { parent?: { href: string; label: string }; sidebar?: boolean }) {
  const entry = useContext(SourceContext);
  const source = entry?.source;
  const matches = parent && source && (!source.overlay && sameList(source.hash, parent.href) ||
    source.overlay === 'shelf' && parseHash(parent.href).params.has('q'));
  const text = source && t.app.backTo(matches && parent ? parent.label : label(source));
  return <>
    {source && <a className={sidebar ? 'sidebar-link source-link' : 'source-link'} href={source.hash} title={text}
      onClick={event => {
        if (!plainClick(event)) return;
        event.preventDefault();
        if (!returnToSource(entry) && parent) window.location.hash = parent.href;
      }}><ArrowLeft size={16} aria-hidden="true" /><span>{text}</span></a>}
    {parent && !matches && <a className="source-link source-parent" href={parent.href}>
      {source ? <Library size={16} aria-hidden="true" /> : <ArrowLeft size={16} aria-hidden="true" />}<span>{source ? parent.label : t.app.backTo(parent.label)}</span></a>}
  </>;
}
