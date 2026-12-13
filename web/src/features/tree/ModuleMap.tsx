import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, KeyboardEvent, ReactNode } from 'react';
import { ArrowRight, ChevronRight, Copy, Ellipsis, FolderTree, LoaderCircle, Network } from 'lucide-react';
import type { BoundaryRule, Meta, ModuleEdge, ModuleGraph, ModuleNode } from '@contract';
import { api, UserFacingError } from '../../api';
import { errorMessage, useHeld, useRead } from '../../api/hooks';
import { useSwitchMotion } from '../../design/motion';
import { Button, Empty, PageHeading, Panel, PanelHeading, Skeleton } from '../../design/ui';
import { href } from '../../routes';
import { AccessNote } from '../../shared/AccessNote';
import { openAssistant } from '../../shared/assistantStore';
import { AssistantAction } from '../../shared/AssistantAction';
import { useBackgroundRead } from '../../shared/backgroundRead';
import { number, t } from '../../i18n';
import { PendingStatus, useDelayedPending } from '../../shared/PendingStatus';
import type { ManageNotice } from '../../shared/manageNotice';
import { canOrganize, requireProjectConfig } from '../../shared/projectConfig';
import { copyText } from '../../shared/contextMenuSupport';
import { SlidingSelection } from '../../shared/SlidingSelection';
import { Failure } from '../../shared/ui';
import { UndoBar } from '../../shared/UndoBar';
import { edgeGeometry, mapGeometry, moduleColumns, moduleHref, moduleLabel, nodeHeight, nodeWidth, visibleEdgeBadges } from './moduleState';
import type { ModuleGeometry } from './moduleState';
import { isUnder, parentPath } from './treeState';
import './modules.css';

export function TreeViewSwitch({ modules, scope, docs = false }: { modules: boolean; scope?: string; docs?: boolean }) {
  return <SlidingSelection look="chip" className="tree-view-switch" role="tablist" aria-label={t.tree.viewMode} continuity="tree-view">
    <a className="select-row" role="tab" aria-selected={!modules} tabIndex={modules ? -1 : 0} href={href('tree')}><FolderTree size={16} aria-hidden="true" />{t.tree.fileTree}</a>
    <a className="select-row" role="tab" aria-selected={modules} tabIndex={modules ? 0 : -1} href={moduleHref(scope, docs)}><Network size={16} aria-hidden="true" />{t.tree.moduleMap}</a>
  </SlidingSelection>;
}

export function TreeDisplay({ children, root, onNotice, actions, busy = false }: {
  children: ReactNode; root: string; onNotice: (notice: ManageNotice) => void; actions?: (close: () => void) => ReactNode; busy?: boolean;
}) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const close = () => {
    menu.current?.hidePopover();
    trigger.current?.focus({ preventScroll: true });
  };
  return <>
    <button ref={trigger} type="button" className="button quiet tree-display-trigger" popoverTarget={id}>
      {busy ? <LoaderCircle className="spinning" size={16} aria-hidden="true" /> : <Ellipsis size={16} aria-hidden="true" />}{t.tree.more}
      <span className="visually-hidden" role="status">{busy && t.tree.locatingFile}</span>
    </button>
    <div ref={menu} className="tree-display-menu" id={id} popover="auto" role="group" aria-label={t.tree.moreOptions} onKeyDown={event => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      close();
    }}>
      <div className="tree-menu-actions">
        {actions?.(close)}
        {root && <Button className="quiet tree-menu-action" onClick={() => {
          const copied = copyText(root);
          close();
          void copied.then(ok => onNotice({ message: ok ? t.tree.projectRootCopied : t.tree.copyProjectRootFailed, tone: ok ? undefined : 'error', undoable: false }));
        }}><Copy size={16} aria-hidden="true" />{t.tree.copyProjectRoot}</Button>}
      </div>
      <fieldset className="tree-menu-display"><legend>{t.tree.display}</legend>{children}</fieldset>
    </div>
  </>;
}

type Selection = { node: string } | { from: string; to: string };
type Edit = (reason: string, run: () => Promise<unknown>, done?: () => void) => Promise<void>;
const pathOf = (path: string) => path === '.' ? '' : path;
const groupId = (node: ModuleNode) => node.kind === 'group' ? node.id.slice('group:'.length) : undefined;
const edgeId = ({ from, to }: ModuleEdge) => JSON.stringify([from, to]);

function activate(event: KeyboardEvent<SVGGElement>, run: () => void) {
  if (event.key !== 'Enter' && event.key !== ' ') return;
  event.preventDefault();
  run();
}

function mapLabels(nodes: ModuleNode[]) {
  const counts = new Map<string, number>();
  for (const node of nodes) {
    const label = moduleLabel(node);
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  return new Map(nodes.map(node => {
    const label = moduleLabel(node);
    return [node.id, (counts.get(label) ?? 0) > 1 && node.id.includes('/') ? label + ' · ' + node.id.split('/').at(-2) : label];
  }));
}

function Diagram({ graph, selection, select }: { graph: ModuleGraph; selection: Selection | null; select: (value: Selection) => void }) {
  const id = useId();
  const canvas = useRef<HTMLDivElement>(null);
  const [columns, setColumns] = useState(1);
  useLayoutEffect(() => {
    const scroll = canvas.current!;
    const fit = () => setColumns(moduleColumns(scroll.clientWidth));
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(scroll);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => { if (canvas.current) canvas.current.scrollTop = 0; }, [graph.scope]);
  const retained = useRef<{ scope: ModuleGraph['scope']; columns: number; geometry: ModuleGeometry }>(null);
  const geometry = useMemo(() => {
    const last = retained.current;
    return mapGeometry(graph.nodes, columns, last?.scope === graph.scope && last.columns === columns ? last.geometry : undefined);
  }, [columns, graph.nodes, graph.scope]);
  useLayoutEffect(() => { retained.current = { scope: graph.scope, columns, geometry }; }, [columns, geometry, graph.scope]);
  const { width, height, points } = geometry;
  const names = useMemo(() => mapLabels(graph.nodes), [graph.nodes]);
  const context = useMemo(() => new Set(graph.nodes.filter(node => node.context).map(node => node.id)), [graph.nodes]);
  const routes = useMemo(() => graph.edges.flatMap(edge => {
    const from = points.get(edge.from), to = points.get(edge.to);
    if (!from || !to) return [];
    const digits = number.format(edge.refs);
    return [{ edge, digits, width: digits.length * 8 + 12, ...edgeGeometry(from, to, width) }];
  }), [graph.edges, points, width]);
  const activeEdge = selection && 'from' in selection ? routes.find(({ edge }) => edge.from === selection.from && edge.to === selection.to) : undefined;
  const badges = useMemo(() => {
    const score = (edge: ModuleEdge) => Number(edge.violations > 0) * 2 + Number(edge.cycle);
    return visibleEdgeBadges(routes.slice().sort((a, b) =>
      Number(b === activeEdge) - Number(a === activeEdge) || score(b.edge) - score(a.edge) || b.edge.refs - a.edge.refs,
    ));
  }, [activeEdge, routes]);
  const dimensions = { '--module-width': width + 'px', '--module-min-width': Math.floor(width * .70) + 'px' } as CSSProperties;
  return <div className="module-canvas" ref={canvas} tabIndex={0} aria-label={t.tree.moduleMap}>
    <svg width={width} height={height} viewBox={'0 0 ' + width + ' ' + height} style={dimensions} role="group" aria-label={t.tree.moduleDirections} data-dense={routes.length > 24 || undefined}>
      <defs>{['normal', 'cycle', 'violation', 'context'].map(tone => <marker key={tone} id={id + tone} viewBox="0 0 10 10" refX="10" refY="5" markerWidth="8" markerHeight="8" markerUnits="userSpaceOnUse" orient="auto">
        <path className="module-arrow" data-tone={tone} d="M 0 0 L 10 5 L 0 10 z" />
      </marker>)}</defs>
      {(activeEdge ? [...routes.filter(route => route !== activeEdge), activeEdge] : routes).map(route => {
        const { edge, digits, width: badgeWidth, x, y, path } = route;
        const chosen = route === activeEdge;
        const related = !selection || ('node' in selection ? edge.from === selection.node || edge.to === selection.node : chosen);
        const tone = edge.violations ? 'violation' : edge.cycle ? 'cycle' : context.has(edge.from) || context.has(edge.to) ? 'context' : 'normal';
        const label = t.tree.edgeDescription(names.get(edge.from), names.get(edge.to), edge.refs, edge.cycle, !!edge.violations);
        return <g key={edgeId(edge)} className="module-edge" data-tone={tone} data-secondary={!related || undefined} data-compact={!badges.has(route) || undefined}
          role="button" tabIndex={0} aria-label={label} aria-pressed={chosen} onClick={() => select(edge)} onKeyDown={event => activate(event, () => select(edge))}>
          <title>{label}</title>
          <path className="module-edge-hit" d={path} />
          {edge.violations > 0 && edge.cycle && <path className="module-edge-cycle-ring" d={path} />}
          <path className="module-edge-line" d={path} strokeWidth={Math.min(6, 1 + Math.log2(edge.refs + 1))} markerEnd={'url(#' + id + tone + ')'} />
          <rect className="module-edge-count" x={x - badgeWidth / 2} y={y - 10} width={badgeWidth} height="20" rx="8" />
          <text className="module-edge-number" x={x} y={y} textAnchor="middle" dominantBaseline="central">{digits}</text>
        </g>;
      })}
      {graph.nodes.map(node => {
        const point = points.get(node.id)!;
        const label = names.get(node.id)!;
        const chosen = selection !== null && 'node' in selection && selection.node === node.id;
        const action = () => select({ node: node.id });
        return <g key={node.id} className="module-node" role="button" tabIndex={0} aria-label={t.tree.nodeDescription(label, node.files, !!node.context)}
          aria-pressed={chosen} data-context={node.context || undefined} data-cycle={node.cycle !== null || undefined}
          transform={'translate(' + point.x + ' ' + point.y + ')'} onClick={action} onKeyDown={event => activate(event, action)}>
          <title>{t.tree.nodeTitle(node.paths.length === 1 ? node.paths[0] : label, !!node.context)}</title>
          <rect width={nodeWidth} height={nodeHeight} rx="8" />
          <foreignObject x="12" y="5" width={nodeWidth - 24} height={nodeHeight - 10} pointerEvents="none">
            <div className="module-node-label"><strong>{label}</strong><small>{t.tree.nodeFileDetails(node.files, !!node.drill && !node.context)}</small></div>
          </foreignObject>
        </g>;
      })}
    </svg>
  </div>;
}

function Coverage({ coverage, meta, updating, analyzing, retry }: {
  coverage?: ModuleGraph['coverage']; meta: Meta; updating: boolean; analyzing: boolean; retry: () => void;
}) {
  const [state, setState] = useState({ busy: false, error: '' });
  const pending = state.busy || analyzing || updating;
  const showPending = useDelayedPending(pending);
  async function enable(suggest: NonNullable<ModuleGraph['coverage']['suggest']>) {
    setState({ busy: true, error: '' });
    try {
      const bundled = suggest.installed ? undefined : (await api.plugins()).bundled.find(plugin => plugin.id === suggest.plugin_id);
      if (!suggest.installed && !bundled) throw new UserFacingError(t.tree.pluginMissing);
      const plugin = bundled ? await api.installPlugin({ path: bundled.path }) : await api.plugin(suggest.plugin_id);
      await api.enablePlugin(plugin.id, { enabled: true, revision: plugin.revision });
      retry();
      setState({ busy: false, error: '' });
    } catch (failure) {
      retry();
      setState({ busy: false, error: errorMessage(failure) });
    }
  }
  const suggest = coverage?.suggest;
  const missing = coverage ? coverage.code_files - coverage.covered : 0;
  return <div className="module-coverage" data-complete={!!coverage && !pending && missing === 0 || undefined}>
    {showPending ? <PendingStatus show label={analyzing || state.busy ? t.tree.analyzingReferences : t.tree.updatingMap} />
      : <p role={state.error ? 'alert' : undefined}>{state.error || (suggest
        ? t.tree.remainingAnalysis(missing)
        : missing > 0 ? t.tree.unsupportedAnalysis(missing)
        : coverage && coverage.code_files > 0 ? t.tree.analyzedFiles(coverage.covered) : coverage && t.tree.noCodeInScope)}</p>}
    {suggest && <Button disabled={pending} onClick={() => void enable(suggest)}>{suggest.installed ? t.tree.enablePlugin : t.tree.installEnablePlugin}</Button>}
    {suggest && meta.read_only && <AccessNote meta={meta} className="module-panel-note" />}
  </div>;
}

function FolderFiles({ path, heading, directOnly }: { path: string; heading: string; directOnly?: boolean }) {
  const [open, setOpen] = useState(false);
  const { resource, retry } = useRead('tree', open ? [path, false] : null);
  return <details className="module-folder" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>{heading}</summary>
    {open && (resource.state === 'loading' ? <Skeleton variant="inline" label={t.tree.loadingFiles} /> : resource.state === 'error' ? <Failure error={resource.error} retry={retry} /> :
      <ul className="phase-file-list">{resource.data.children.filter(file => file.role !== 'ephemeral' && (!directOnly || file.type === 'file')).map(file => <li key={file.path}>
        {file.type === 'dir' ? <FolderFiles path={file.path} heading={file.name} /> : <a className="phase-file" href={href('tree', { path: file.path })}>{file.name}</a>}
      </li>)}</ul>)}
  </details>;
}

function ModuleFiles({ path, kind }: { path: string; kind: ModuleNode['kind'] }) {
  const key = pathOf(path);
  const { resource } = useRead('tree', key ? [parentPath(key), false] : null);
  const entry = resource.state === 'ready' && resource.data.children.find(child => child.path === key);
  if (entry && entry.type === 'file') return <a className="phase-file" href={href('tree', { path: key })}>{path}</a>;
  if (key && !entry) return <a className="phase-file" href={href('tree', { path: key })}>{path}</a>;
  return <FolderFiles path={key} heading={path === '.' ? t.tree.root : path} directOnly={kind === 'loose'} />;
}

function NodePanel({ graph, node, scope, docs, busy, edit, askable, close, select }: {
  graph: ModuleGraph; node: ModuleNode; scope?: string; docs: boolean; busy: boolean; edit: Edit; askable: boolean;
  close: () => void; select: (edge: ModuleEdge) => void;
}) {
  const fieldId = useId();
  const nameField = useRef<HTMLInputElement>(null);
  const partnerField = useRef<HTMLSelectElement>(null);
  const [mode, setMode] = useState<'rename' | 'merge' | null>(null);
  const [partnerId, setPartner] = useState('');
  const [label, setLabel] = useState(moduleLabel(node));
  const [nameError, setNameError] = useState('');
  const [partnerError, setPartnerError] = useState('');
  const partner = graph.nodes.find(candidate => candidate.id === partnerId);
  const choices = graph.nodes.filter(candidate => candidate.id !== node.id && !candidate.context && candidate.paths.length > 0);
  const id = groupId(node);
  const editable = !node.context && node.paths.length > 0;
  const names = mapLabels(graph.nodes);
  const incoming = graph.edges.filter(edge => edge.to === node.id);
  const outgoing = graph.edges.filter(edge => edge.from === node.id);
  const save = () => {
    if (!label.trim()) {
      setNameError(t.tree.nameRequired);
      nameField.current?.focus();
      return;
    }
    if (mode === 'rename' && label.trim() === moduleLabel(node).trim()) {
      setMode(null);
      return;
    }
    if (mode === 'merge' && !partner) {
      setPartnerError(t.tree.moduleRequired);
      partnerField.current?.focus();
      return;
    }
    const group = id ?? (mode === 'merge' && partner ? groupId(partner) : undefined);
    const paths = mode === 'merge' && partner ? [...new Set([...node.paths, ...partner.paths])] : node.paths;
    void edit(mode === 'merge' ? t.tree.mergeModule : t.tree.renameModule, () => api.saveModuleGroup({ id: group, label: label.trim(), paths }), close);
  };
  function connections(edges: ModuleEdge[], into: boolean) {
    return <section className="module-panel-section"><h3>{into ? t.tree.referencesToModule : t.tree.moduleReferences}</h3>
      {!edges.length ? <p>{t.tree.noReferencesDirection}</p> : <ul className="phase-file-list">{edges.map(edge => <li key={edgeId(edge)}>
        <button className="module-connection" type="button" onClick={() => select(edge)}><span>{names.get(into ? edge.from : edge.to)}</span><small>{t.tree.references(edge.refs)}</small><ChevronRight size={14} aria-hidden="true" /></button>
      </li>)}</ul>}</section>;
  }
  return <>
    <PanelHeading kicker={node.context ? t.tree.outsideScopeModule : t.tree.module} onClose={close}>{moduleLabel(node)}</PanelHeading>
    <p className="module-panel-note">{t.tree.nodeCycleDetails(node.files, node.cycle !== null)}</p>
    <div className="phase-actions">
      {node.drill && !node.context && scope !== node.id && <a className="button primary" href={moduleHref(node.id, docs)}>{t.tree.expandModule}<ChevronRight size={16} aria-hidden="true" /></a>}
      {node.paths.length === 1 && <><a className="button quiet" href={href('tree', { path: pathOf(node.paths[0]) })}>{t.tree.showInTree}</a>
        {pathOf(node.paths[0]) && <a className="button quiet" href={href('tree', { path: node.paths[0], tab: 'impact' })}>{t.tree.impact}</a>}</>}
      {askable && <AssistantAction onClick={() => openAssistant([], { kind: 'module', id: node.id }, moduleLabel(node))}>{t.tree.askAssistant}</AssistantAction>}
    </div>
    {editable && <section className="module-panel-section">
      <h3>{t.tree.organizeModules}</h3>
      {!mode ? <div className="phase-actions"><Button disabled={busy} onClick={() => { setNameError(''); setLabel(moduleLabel(node)); setMode('rename'); }}>{t.common.rename}</Button>
        {choices.length > 0 && <Button disabled={busy} onClick={() => { setNameError(''); setPartnerError(''); setPartner(''); setLabel(moduleLabel(node)); setMode('merge'); }}>{t.tree.mergeAnother}</Button>}
        {id && <Button className="quiet" disabled={busy} onClick={() => void edit(t.tree.ungroup, () => api.deleteModuleGroup(id), close)}>{t.tree.ungroup}</Button>}</div>
        : <form className="module-form" onSubmit={event => { event.preventDefault(); if (!busy) save(); }}>
          {mode === 'merge' && <label>{t.tree.moduleToMerge}<select ref={partnerField} value={partnerId} disabled={busy}
            aria-invalid={!!partnerError || undefined} aria-describedby={partnerError ? `${fieldId}-partner-error` : undefined} onChange={event => {
            const next = choices.find(item => item.id === event.target.value);
            if (!id && next && groupId(next) && label === moduleLabel(node)) setLabel(moduleLabel(next));
            setPartner(event.target.value);
            if (next) setPartnerError('');
          }}><option value="">{t.tree.selectModule}</option>{choices.map(item => <option key={item.id} value={item.id}>{names.get(item.id)}</option>)}</select>
            {partnerError && <small className="module-field-error" id={`${fieldId}-partner-error`} role="alert">{partnerError}</small>}</label>}
          <label>{mode === 'merge' ? t.tree.mergedName : t.tree.moduleName}<input ref={nameField} value={label} disabled={busy}
            aria-invalid={!!nameError || undefined} aria-describedby={nameError ? `${fieldId}-name-error` : undefined}
            onChange={event => { setLabel(event.target.value); if (event.target.value.trim()) setNameError(''); }} />
            {nameError && <small className="module-field-error" id={`${fieldId}-name-error`} role="alert">{nameError}</small>}</label>
          <div className="phase-actions"><Button className="primary" type="submit" disabled={busy}>{mode === 'merge' ? t.tree.mergeModule : t.tree.saveName}</Button>
            <Button className="quiet" disabled={busy} onClick={() => setMode(null)}>{t.common.cancel}</Button></div>
        </form>}
    </section>}
    <section className="module-panel-section"><h3>{t.tree.pathsFiles}</h3>
      {node.paths.map(path => <div className="module-path" key={path}><ModuleFiles path={path} kind={node.kind} />
        {node.paths.length > 1 && <div className="phase-actions"><a href={href('tree', { path: pathOf(path) })}>{t.tree.showInTree}</a>
          {pathOf(path) && <a href={href('tree', { path, tab: 'impact' })}>{t.tree.impact}</a>}</div>}
      </div>)}
    </section>
    {connections(incoming, true)}{connections(outgoing, false)}
  </>;
}

const belowAny = (path: string, roots: readonly string[]) => roots.some(root => isUnder(path, pathOf(root)));
const samePaths = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every(path => b.includes(path));

function EdgeExamples({ path, from, docs, violations }: { path: string; from: ModuleNode; docs: boolean; violations: ModuleGraph['violations']['items'] }) {
  const { resource, retry } = useRead('impact', [pathOf(path)]);
  const held = useHeld<Pick<ModuleGraph['violations']['items'][number], 'from' | 'line' | 'target'>[]>(violations.length ? { state: 'ready', data: violations } : resource.state === 'ready' ? {
    state: 'ready',
    data: resource.data.direct.groups.flatMap(group => group.items.filter(item => (docs || item.kind !== 'doc') && belowAny(item.path, from.paths)))
      .flatMap(item => item.lines.map(line => ({ from: item.path, line: line.line, target: line.target }))).slice(0, 5),
  } : resource);
  const cold = useDelayedPending(held.state === 'loading');
  if (held.state === 'loading') return cold ? <Skeleton variant="inline" label={t.tree.loadingReferences} /> : null;
  if (held.state === 'error') return <Failure error={held.error} retry={retry} />;
  if (!held.data.length) return <p>{t.tree.noReferenceLocations}</p>;
  return <ul className="phase-file-list">{held.data.map((row, index) => <li key={index}>
    <a className="phase-file" href={href('tree', { path: row.from, line: row.line })}>{row.from}:{row.line}</a><small>{row.target}</small>
  </li>)}</ul>;
}

function EdgePanel({ graph, edge, from, to, askable, busy, edit, close }: {
  graph: ModuleGraph; edge: ModuleEdge; from: ModuleNode; to: ModuleNode; askable: boolean; busy: boolean; edit: Edit; close: () => void;
}) {
  const label = moduleLabel(from) + ' → ' + moduleLabel(to);
  const rule = graph.rules.find(rule => rule.id === edge.rule) ?? graph.rules.find(rule => samePaths(from.paths, rule.from) && samePaths(to.paths, rule.to));
  const findings = graph.violations.items.filter(row => (row.from_module === from.id && row.to_module === to.id) || belowAny(row.from, from.paths) && belowAny(row.target, to.paths));
  const save = (previous?: BoundaryRule) => {
    void edit(previous ? previous.enabled ? t.tree.disableBoundary : t.tree.enableBoundary : t.tree.addBoundary, () => api.saveBoundaryRule({
      id: previous?.id, label: previous?.label ?? label, from: previous?.from ?? from.paths, to: previous?.to ?? to.paths, enabled: !previous?.enabled,
    }));
  };
  return <>
    <PanelHeading kicker={t.tree.referenceDirection} onClose={close}>{moduleLabel(from)} <ArrowRight size={16} aria-hidden="true" /> {moduleLabel(to)}</PanelHeading>
    <p className="module-panel-note">{t.tree.edgeDetails(edge.refs, edge.files, edge.cycle)}</p>
    <section className="module-panel-section"><h3>{t.tree.moduleBoundary}</h3>
      <p>{rule ? t.tree.ruleStatus(rule.label, rule.enabled) : t.tree.noBoundaryRule}{edge.violations > 0 && <strong>{t.tree.violations(edge.violations)}</strong>}</p>
      <div className="phase-actions"><Button disabled={busy} onClick={() => save(rule)}>{rule ? rule.enabled ? t.tree.disableRule : t.tree.enableRule : t.tree.blockDirection}</Button>
        {rule?.source === 'project' && <Button className="quiet" disabled={busy} onClick={() => void edit(t.tree.removeBoundary, () => api.deleteBoundaryRule(rule.id))}>{t.tree.removeRule}</Button>}</div>
      {askable && rule && edge.violations > 0 && <AssistantAction onClick={() => openAssistant([], { kind: 'rule', id: rule.id }, rule.label)}>{t.tree.askAssistant}</AssistantAction>}
    </section>
    <section className="module-panel-section"><h3>{t.tree.referenceLocations}</h3>
      {to.paths.map((path, index) => <EdgeExamples key={path} path={path} from={from} docs={graph.docs}
        violations={findings.slice(0, 12).filter(row => to.paths.findIndex(root => isUnder(row.target, pathOf(root))) === index)} />)}
      {findings.length > 0 && <a href={href('hygiene', { section: 'boundaries' })}>{t.tree.viewBoundaryIssues}</a>}
    </section>
  </>;
}

export function ModuleMap({ scope, docs, meta }: { scope?: string; docs: boolean; meta: Meta }) {
  const { resource, retry, fetching } = useRead('modules', [{ scope, docs: docs || undefined }]);
  const top = useRead('modules', scope ? [{ docs: docs || undefined }] : null);
  const live = resource.state === 'ready' ? resource.data : null;
  const held = useHeld(live?.coverage.pending ? { state: 'loading' } : resource);
  const graph = held.state === 'ready' ? held.data : live;
  const awaitingScope = graph !== null && graph.scope !== (scope ?? null);
  const cold = useDelayedPending(resource.state === 'loading' && !graph);
  useBackgroundRead(!!live?.coverage.pending, retry);
  const [selection, setSelection] = useState<{ scope?: string; item: Selection } | null>(null);
  const current = selection?.scope === (graph?.scope ?? undefined) ? selection?.item ?? null : null;
  const [notice, setNotice] = useState<ManageNotice | null>(null);
  const [busy, setBusy] = useState(false);
  const showBusy = useDelayedPending(busy);
  const writable = !meta.read_only && canOrganize(meta);
  const askable = meta.assistants.length > 0;
  const close = () => setSelection(null);
  const select = (item: Selection) => setSelection({ scope, item });
  const selectedNode = current && 'node' in current ? graph?.nodes.find(node => node.id === current.node) : undefined;
  const selectedEdge = current && 'from' in current ? graph?.edges.find(edge => edge.from === current.from && edge.to === current.to) : undefined;
  const edgeFrom = selectedEdge && graph?.nodes.find(node => node.id === selectedEdge.from);
  const edgeTo = selectedEdge && graph?.nodes.find(node => node.id === selectedEdge.to);
  const scopeNode = scope && top.resource.state === 'ready' ? top.resource.data.nodes.find(node => node.id === scope) : undefined;
  const stage = useRef<HTMLDivElement>(null);
  const detail = useRef<HTMLDivElement>(null);
  const detailKey = selectedNode?.id ?? (selectedEdge && edgeId(selectedEdge)) ?? null;
  useSwitchMotion(stage, graph && moduleHref(graph.scope ?? undefined, graph.docs));
  useSwitchMotion(detail, detailKey);
  useLayoutEffect(() => {
    const panel = detail.current?.closest('.panel');
    if (panel) panel.scrollTop = 0;
  }, [detailKey]);
  const edit: Edit = async (reason, run, done) => {
    if (busy) return;
    setBusy(true);
    try {
      await requireProjectConfig(meta, reason);
      await run();
      setNotice({ message: t.tree.completed(reason), undoable: true });
      done?.();
    } catch (failure) {
      setNotice({ message: errorMessage(failure), tone: 'error', undoable: false });
    } finally { setBusy(false); }
  };
  async function undo() {
    if (busy) return;
    setBusy(true);
    try {
      await api.undo();
      setNotice(null);
    } catch (failure) {
      setNotice({ message: errorMessage(failure), tone: 'error', undoable: false });
    } finally { setBusy(false); }
  }
  let body: ReactNode;
  if (resource.state === 'error') body = <Failure error={resource.error} retry={retry} />;
  else if (!graph) body = cold ? <Skeleton variant="panel" label={t.tree.loadingModuleMap} /> : null;
  else if (!graph.nodes.length) body = <Empty title={t.tree.noModules} />;
  else body = <Diagram graph={graph} selection={selectedNode || selectedEdge ? current : null} select={item => {
    if (!awaitingScope) select(item);
  }} />;
  return <div className="tree-workspace module-workspace">
    <section className="work-main tree-page module-page">
      <PageHeading name={graph ? t.tree.graphTotals(graph.nodes.length, graph.edges.length) : t.tree.moduleMap} title={t.tree.title} />
      <div className="module-toolbar">
        <nav className="breadcrumbs" aria-label={t.tree.moduleScope}><a href={moduleHref(undefined, docs)} aria-current={scope ? undefined : 'page'}>{t.tree.allModules}</a>
          {scope && <span><ChevronRight size={14} aria-hidden="true" /><strong aria-current="page" title={scope}>{scopeNode ? moduleLabel(scopeNode) : scope.split('/').at(-1)?.replace(/^group:/, '')}</strong></span>}</nav>
        <TreeViewSwitch modules scope={scope} docs={docs} />
        <TreeDisplay root={meta.repo_root} onNotice={setNotice}><label className="toggle"><input type="checkbox" checked={docs} onChange={event => { window.location.hash = moduleHref(scope, event.target.checked); }} />{t.tree.showDocLinks}</label></TreeDisplay>
      </div>
      <ul className="module-legend" aria-label={t.tree.legend}>
        <li><i data-tone="normal" />{t.tree.referenceDirection}</li><li><i data-tone="cycle" />{t.tree.cycle}</li><li><i data-tone="violation" />{t.tree.boundaryViolation}</li>
        <li><i data-tone="context" />{t.tree.outsideModules}</li>
      </ul>
      <Coverage coverage={graph?.coverage} meta={meta} updating={fetching && (awaitingScope || !graph)} analyzing={!!live?.coverage.pending} retry={retry} />
      <div className="module-stage" ref={stage}>{body}</div>
    </section>
    <Panel label={t.tree.moduleDetails} className="tree-panel module-panel">
      <div ref={detail}>
        <PendingStatus show={showBusy} label={t.tree.savingSettings} />
        {selectedNode && graph ? <NodePanel key={selectedNode.id} graph={graph} node={selectedNode} scope={scope} docs={docs}
          busy={busy} edit={edit} askable={askable} close={close} select={select} />
          : graph && selectedEdge && edgeFrom && edgeTo ? <EdgePanel key={edgeId(selectedEdge)} graph={graph} edge={selectedEdge} from={edgeFrom} to={edgeTo}
            busy={busy} edit={edit} askable={askable} close={close} />
          : <><PanelHeading>{t.tree.moduleDetails}</PanelHeading><p className="module-panel-note">{t.tree.selectForDetails}</p></>}
        <AccessNote meta={meta} className="module-panel-note" />
        {!canOrganize(meta) && !meta.read_only && <p className="module-panel-note">{t.tree.configUnwritable}</p>}
        {notice?.tone === 'error' && <p className="module-panel-note" role="alert">{notice.message}</p>}
      </div>
    </Panel>
    <UndoBar notice={notice} canUndo={writable} canJudge={false} undoing={busy} onUndo={() => void undo()} onDismiss={() => setNotice(null)} />
  </div>;
}
