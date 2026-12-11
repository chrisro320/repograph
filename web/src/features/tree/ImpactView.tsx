import { Sparkles } from 'lucide-react';
import type { Impact, ImpactHop } from '@contract';
import type { Resource } from '../../api/hooks';
import { Button, Empty, Skeleton } from '../../design/ui';
import { href } from '../../routes';
import { openAssistant } from '../../shared/assistantStore';
import { t } from '../../i18n';
import { Failure } from '../../shared/ui';

function Hop({ title, hop }: { title: string; hop: ImpactHop }) {
  return <section className="impact-hop">
    <h3>{title} <small>{t.tree.filesAndRefs(hop.files, hop.refs)}</small></h3>
    {!hop.complete && <p role="status">{t.tree.analysisIncomplete}</p>}
    {!hop.groups.length && <p>{hop.complete ? t.tree.noReferences : t.tree.noReferencesYet}</p>}
    {hop.groups.map(group => <details key={group.module} className="impact-group">
      <summary>{group.label === '.' ? t.tree.root : group.label} <small>{t.tree.filesAndRefs(group.files, group.refs)}</small></summary>
      <ul>{group.items.map(item => <li key={item.path}>
        <a className="phase-file" href={href('tree', { path: item.path, line: item.lines[0]?.line })}>{item.path}</a>
        <div className="impact-lines">{item.lines.map((line, index) => <a key={index} title={line.target} href={href('tree', { path: item.path, line: line.line })}>{t.tree.line(line.line)}</a>)}</div>
        {item.via.length > 0 && <small className="impact-via">{t.tree.via(item.via.map(path => <a key={path} href={href('tree', { path })}>{path}</a>))}</small>}
      </li>)}</ul>
      {group.items.length < group.files && <p>{t.tree.firstFiles(group.items.length)}</p>}
    </details>)}
  </section>;
}

export function ImpactView({ path, resource, retry, showPending, askable }: {
  path: string; resource: Resource<Impact>; retry: () => void; showPending: boolean; askable: boolean;
}) {
  if (resource.state === 'loading') return showPending ? <Skeleton variant="rows" count={4} label={t.tree.loadingImpactScope} /> : null;
  if (resource.state === 'error') return <Failure error={resource.error} retry={retry} />;
  const { direct, second, files, type } = resource.data;
  if (type === 'missing' && !direct.files && !second.files) return <Empty title={t.tree.pathMissing} />;
  return <div className="impact-view">
    {type === 'dir' && <p>{t.tree.containsFiles(files)}</p>}
    <Hop title={t.tree.directReferences} hop={direct} />
    <Hop title={t.tree.indirectReferences} hop={second} />
    {askable && <Button className="quiet" onClick={() => openAssistant([], { kind: 'impact', path })}><Sparkles size={16} aria-hidden="true" />{t.tree.askAssistant}</Button>}
  </div>;
}
