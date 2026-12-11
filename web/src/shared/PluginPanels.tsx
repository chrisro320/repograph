import { t } from '../i18n';
import { useLayoutEffect, useRef } from 'react';
import type { CSSProperties } from 'react';
import { BookOpen, FileText, Gauge, ListTree, Puzzle, Sheet } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type { PanelBlock, PanelCard, PanelMount, PanelPlugin, PanelValue } from '@contract';
import { useMeta, useRead } from '../api/hooks';
import { switchIn } from '../design/motion';
import { Button, Skeleton } from '../design/ui';
import { href } from '../routes';
import { Failure } from './ui';
import './pluginPanels.css';

const icons: Record<string, LucideIcon> = { 'book-open': BookOpen, 'file-text': FileText, gauge: Gauge, 'list-tree': ListTree, table: Sheet };

export function extension(path: string) {
  const name = path.slice(path.lastIndexOf('/') + 1);
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
}

export function panelApplies(panels: readonly PanelPlugin[], path: string, mount: PanelMount) {
  const ext = extension(path);
  return panels.some(panel => panel.mounts.includes(mount) && (!panel.extensions.length || panel.extensions.some(value => value.toLowerCase() === ext)));
}

export const shown = (value: PanelValue) => value === null ? '—' : value === true ? t.shared.pluginPanels.yes : value === false ? t.shared.pluginPanels.no : String(value);

function Block({ block }: { block: PanelBlock }) {
  const heading = block.label && <h4>{block.label}</h4>;
  switch (block.kind) {
    case 'kv': return <>{heading}<dl className="plugin-kv">{block.entries.map(([key, value], i) => <div key={i}><dt>{key}</dt><dd>{shown(value)}</dd></div>)}</dl></>;
    case 'tree': return <>{heading}<ol className="plugin-outline">{block.entries.map((entry, i) => <li key={i}>{entry}</li>)}</ol></>;
    case 'badge_list': return <>{heading}<ul className="plugin-badges">{block.entries.map((entry, i) => <li key={i}>{entry}</li>)}</ul></>;
    case 'file_links': return <>{heading}<ul className="plugin-links">{block.entries.map(path => <li key={path}><a href={href('tree', { path })}>{path}</a></li>)}</ul></>;
    case 'metric_bar': return <>{heading}<dl className="plugin-metrics">{block.entries.map(([key, value, max], i) => <div key={i}>
      <dt>{key}</dt><dd>{shown(value)} / {shown(max)}<span className="plugin-meter" aria-hidden="true"><span style={{ '--meter': `${value / max * 100}%` } as CSSProperties} /></span></dd></div>)}</dl></>;
    case 'table': return <>{heading}<div className="plugin-table"><table>
      <thead><tr>{block.columns.map((column, i) => <th key={i} scope="col">{column}</th>)}</tr></thead>
      <tbody>{block.rows.map((row, r) => <tr key={r}>{row.map((cell, c) => <td key={c}>{shown(cell)}</td>)}</tr>)}</tbody>
    </table></div></>;
  }
}

function Card({ card, retry }: { card: PanelCard; retry: () => void }) {
  const Icon = icons[card.icon] ?? Puzzle;
  return <article className="plugin-panel" data-plugin={card.id}>
    <h3><Icon size={16} aria-hidden="true" />{card.title}</h3>
    {card.state === 'error'
      ? <p className="plugin-panel-error" role="note">{card.error}<Button className="quiet" onClick={retry}>{t.common.retry}</Button></p>
      : card.blocks.map((block, i) => <Block key={i} block={block} />)}
  </article>;
}

export function PluginPanels({ path, mount }: { path: string; mount: PanelMount }) {
  const { meta } = useMeta();
  const applies = !!meta && panelApplies(meta.panels, path, mount);
  const { resource, retry } = useRead('panels', applies ? [path, mount] : null);
  const section = useRef<HTMLElement>(null);
  const waited = useRef(false);
  useLayoutEffect(() => {
    if (resource.state === 'loading') { waited.current = true; return; }
    if (waited.current && section.current) switchIn(section.current);
    waited.current = false;
  }, [resource.state]);
  if (!applies) return null;
  return <section ref={section} className="plugin-panels panel-section" aria-label={t.shared.pluginPanels.extensionSummary} aria-busy={resource.state === 'loading'}>
    {resource.state === 'loading' ? <Skeleton variant="rows" count={3} label={t.shared.pluginPanels.loadingExtensionSummary} />
      : resource.state === 'error' ? <Failure error={resource.error} retry={retry} />
      : resource.data.panels.map(card => <Card key={card.id} card={card} retry={retry} />)}
  </section>;
}
