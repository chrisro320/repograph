import { t, fullDate, shortDate } from '../../i18n';
import { useMemo } from 'react';
import type { FoundDoc } from './groups';
import { href } from '../../routes';
import { StatusDot } from '../../design/ui';
import { maturityLabels } from '../../shared/documentMaturity';
import type { MaturityKey } from '../../shared/documentMaturity';
import { distinctTails } from '../../shared/nameTails';

const tones = { discussing: 'warm', settled: 'good', archived: 'neutral', none: 'empty' } as const;

export function DocShelf({ docs, maturity, shelf, view, list, page, all, q }: { docs: FoundDoc[]; maturity: MaturityKey | null; shelf: string;
  view?: string | null; list: boolean; page?: number; all?: number; q?: string }) {
  const parents = useMemo(() => {
    const groups = new Map<string, string[]>();
    for (const doc of docs) {
      const group = groups.get(doc.title);
      if (group) group.push(doc.path); else groups.set(doc.title, [doc.path]);
    }
    const labels = new Map<string, string>();
    for (const group of groups.values()) {
      if (group.length < 2) continue;
      const tails = distinctTails(group.map(path => path.split('/').slice(0, -1)), '/');
      group.forEach((path, i) => labels.set(path, tails[i] || t.docs.projectRoot));
    }
    return labels;
  }, [docs]);
  return <ul className={list ? 'doc-list' : 'atlas-cards doc-cards'}>{docs.map(doc => {
    const state = doc.maturity ?? 'none';
    const date = new Date(doc.mtime);
    const excerpt = doc.excerpt.trim();
    const preview = list && !doc.snippet && excerpt && excerpt !== doc.title.trim() && excerpt !== doc.path ? excerpt : undefined;
    return <li key={doc.path}><a className={list ? 'doc-list-row' : 'atlas-card atlas-card-body'} data-doc-path={doc.path} title={preview} href={href('docs', { path: doc.path, maturity, shelf, view, page, all, q })}>
      <StatusDot label={maturityLabels[state]} tone={tones[state]} />
      <div className="doc-card-name"><h3>{doc.title}</h3>{doc.replaced_by && <small>{t.docs.newVersion(doc.replaced_by.title)}</small>}{parents.has(doc.path) && <small>{parents.get(doc.path)}</small>}
        {doc.snippet && <small className="doc-snippet">{doc.snippet}</small>}</div>
      {!list && doc.excerpt && <p className="doc-excerpt">{doc.excerpt}</p>}
      <time dateTime={doc.mtime} title={fullDate.format(date)}>{t.docs.updated(shortDate.format(date))}</time>
    </a></li>;
  })}</ul>;
}
