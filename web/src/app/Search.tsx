import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight, FileImage, FileSearch, FileText, FolderTree, Layers3, Search as SearchIcon, Sparkles, Tags, Zap } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { errorMessage, useMeta, useRead } from '../api/hooks';
import { api, partialSearchQuery, thumbUrl } from '../api';
import { href } from '../routes';
import { plainClick } from '../shared/sourceHistory';
import type { SearchPlace } from '../shared/sourceHistory';
import { Button, Dialog } from '../design/ui';
import { switchIn } from '../design/motion';
import { t } from '../i18n';
import { HoverPreview, useHoverPreview } from '../shared/HoverPreview';
import type { HoverMedia } from '../shared/HoverPreview';
import { ModelThumbnail } from '../shared/ModelThumbnail';
import { assetFolderParams, indexCategories } from '../shared/taxonomy';
import { searchesContent } from '../features/docs/groups';
import { findShelfDocs } from '../shared/docSearch';
import { maturityLabels } from '../shared/documentMaturity';
import { SlidingSelection } from '../shared/SlidingSelection';
import { captureReflow } from '../shared/listMotion';
import { PendingStatus, useDelayedPending } from '../shared/PendingStatus';
import { currentSections, sectionLevel } from '../shared/commandRegistry';
import type { RegisteredSection } from '../shared/commandRegistry';
import { readVisits, returnableVisits } from '../shared/recentVisits';
import type { Visit, VisitKind } from '../shared/recentVisits';
import { isSearchQuestion, rerankCandidates, searchGroups } from './searchGroups';
import type { SearchGroup as Group, SearchHit as Hit } from './searchGroups';

type Ranking = { state: 'pending' } | { state: 'error'; message: string }
  | { state: 'ready'; group: Group } | { state: 'restored'; group: Group; reasonDelay: number };
const noGroups: Group[] = [];
const resultsId = 'project-search-results';
const keysId = 'project-search-keys';
const visitIcons: Record<VisitKind, LucideIcon> = { doc: FileText, asset: FileImage, set: Layers3 };
const visitKinds: Record<VisitKind, string> = { doc: t.app.search.doc, asset: t.app.search.asset, set: t.app.search.set };
const shownVisits = 8;
const shownActions = 4;
const animatedRows = '[data-flip]';
const imagePath = /\.(png|jpe?g|webp|gif|avif|bmp|ico|svg)$/i;
const modelPath = /\.(glb|gltf|fbx|obj|blend)$/i;

function SearchLeading({ src, media, enabled, name, icon: Icon }: { src?: string; media?: HoverMedia; enabled?: boolean; name?: string; icon: LucideIcon }) {
  const [broken, setBroken] = useState(false);
  const hover = useHoverPreview(!!enabled && !!media && !broken, 260);
  if (!media || (media.kind !== 'model' && (!src || broken))) return <span className="project-search-icon"><Icon size={20} aria-hidden="true" /></span>;
  return <>
    <span className="project-search-thumb" onPointerEnter={hover.trigger} onPointerLeave={hover.leave}>
      {media.kind === 'model'
        ? <ModelThumbnail path={media.path} mtime={media.mtime} size={media.size ?? 0} fallback={<Icon size={20} aria-hidden="true" />} eager />
        : <img src={src} alt="" loading="lazy" decoding="async" onError={() => setBroken(true)} />}
    </span>
    {hover.preview && <HoverPreview {...hover.preview} media={media} beside label={name} />}
  </>;
}

function rowIdentity(label: string, index: number, to: string, name: string) {
  return JSON.stringify([label, index, to, name]);
}

export function Search({ open, onClose, repoRoot, restore }: { open: boolean; onClose: () => void; repoRoot: string | null; restore?: SearchPlace }) {
  const [text, setText] = useState('');
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const [settledOnly, setSettledOnly] = useState(false);
  const [previous, setPrevious] = useState(noGroups);
  const [opened, setOpened] = useState(false);
  const [sections, setSections] = useState<readonly RegisteredSection[]>([]);
  const [visits, setVisits] = useState<readonly Visit[]>([]);
  const [thumbVersion] = useState(() => Date.now().toString(36));
  const [ranking, setRanking] = useState<Ranking | null>(null);
  const request = useRef<AbortController | null>(null);
  const { meta } = useMeta();
  const canJudge = meta?.judging?.rerank === true;
  if (open !== opened) {
    setOpened(open);
    if (open) {
      setText(restore?.text ?? ''); setQuery(restore?.text.trim() ?? ''); setPrevious(noGroups);
      setActive(restore?.active ?? 0); setSettledOnly(restore?.settled ?? false);
      if (!restore || text !== restore.text || ranking?.state !== 'ready') setRanking(null);
      setSections(currentSections());
      setVisits(repoRoot ? returnableVisits(readVisits(repoRoot), window.location.hash).slice(0, shownVisits) : []);
    }
  }
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const reflow = useRef<(() => void) | null>(null);
  const lastQuery = useRef('');
  const typed = text.trim();
  const command = /^[>＞]/.test(typed);
  const mode = command ? 'command' : typed ? 'search' : 'home';
  const home = mode === 'home';
  useEffect(() => { if (open) input.current?.focus({ preventScroll: true }); }, [open]);
  useEffect(() => () => {
    request.current?.abort();
    request.current = null;
  }, [open, repoRoot, canJudge]);
  useEffect(() => { if (!canJudge) setRanking(null); }, [canJudge]);
  useEffect(() => {
    if (!open || !typed || command) return;
    const timer = window.setTimeout(() => setQuery(typed), 180);
    return () => window.clearTimeout(timer);
  }, [open, typed, command]);
  const shownMode = useRef({ mode, open });
  useLayoutEffect(() => {
    const previous = shownMode.current;
    shownMode.current = { mode, open };
    if (!open || !list.current || (previous.mode === mode && previous.open)) return;
    list.current.scrollTop = 0;
    if (previous.open) switchIn(list.current);
  }, [open, mode]);

  const needsSetCovers = visits.some(visit => visit.kind === 'set' && !visit.thumb);
  const recentSets = useRead('sets', open && home && needsSetCovers ? [{}] : null);
  const setItems = recentSets.resource.state === 'ready' ? recentSets.resource.data.items : null;

  const homeGroups = useMemo<Group[]>(() => {
    if (!home) return noGroups;
    const actions = sections.flatMap(entry => entry.level === sectionLevel.site ? [] : entry.section.commands?.filter(item => item.frequent) ?? [])
      .slice(0, shownActions).map(item => ({ name: item.label, detail: item.detail ?? '', run: item.run }));
    const covers = new Map(setItems?.map(set => [set.id, set.cover]));
    return [
      { label: t.app.search.recent, action: t.common.back, icon: FileText, hits: visits.map(visit => {
        const legacyPath = visit.kind === 'asset' ? visit.id : visit.kind === 'set' ? covers.get(visit.id) : undefined;
        const path = visit.thumb || (legacyPath && (imagePath.test(legacyPath) || modelPath.test(legacyPath)) ? legacyPath : undefined);
        return { name: visit.title, icon: visitIcons[visit.kind], detail: visit.kind === 'set' ? visitKinds.set : `${visitKinds[visit.kind]} · ${visit.id}`,
          to: visit.hash, thumb: path ? { path, mtime: visit.thumb ? visit.mtime : undefined } : undefined };
      }) },
      { label: t.app.search.actions, action: t.app.search.execute, icon: Zap, hits: actions },
    ].filter(group => group.hits.length > 0);
  }, [home, sections, visits, setItems]);
  const needle = command ? typed.slice(1).trim().toLocaleLowerCase() : '';
  const commandGroups = useMemo<Group[]>(() => {
    if (!command) return noGroups;
    return [...sections].sort((a, b) => b.level - a.level).flatMap(entry => {
      const { title, commands } = entry.section;
      const hits = (commands ?? []).filter(item => !needle || `${title} ${item.label} ${item.detail ?? ''}`.toLocaleLowerCase().includes(needle))
        .map(item => ({ name: item.label, detail: item.detail ?? title, run: item.run }));
      return hits.length ? [{ label: title, action: t.app.search.execute, icon: Zap, hits }] : [];
    });
  }, [command, sections, needle]);

  const searching = open && !!typed && !command;
  const enabled = searching && typed === query;
  const taxonomy = useRead('taxonomy', searching && !settledOnly ? [] : null);
  const documents = useRead('docs', searching ? [] : null);
  const assets = useRead('assets', enabled && !settledOnly ? [{ q: query, include_noise: false, limit: 6 }] : null);
  const textSearch = enabled && searchesContent(query);
  const contents = useRead('docContent', textSearch ? [query] : null);
  const project = useRead('search', enabled && !settledOnly ? [{ q: query, limit: 6 }] : null);
  const results = enabled && !settledOnly && project.resource.state === 'ready' ? project.resource.data : null;
  const tax = taxonomy.resource.state === 'ready' ? taxonomy.resource.data : null;
  const docs = documents.resource.state === 'ready' ? documents.resource.data.docs : null;
  const images = assets.resource.state === 'ready' ? assets.resource.data.items : null;
  const mediaByPath = useMemo(() => new Map(images?.map(asset => [asset.path, asset])), [images]);
  const matches = textSearch && contents.resource.state === 'ready' ? contents.resource.data.matches : null;
  const sources = [...(settledOnly ? [documents] : [taxonomy, documents, assets, project]), ...(textSearch ? [contents] : [])];
  const literalPending = searching && (!enabled || sources.some(read => read.resource.state === 'loading'));
  const categories = useMemo(() => (['assets', 'docs'] as const).flatMap(scope =>
    Array.from(indexCategories(tax?.[scope] ?? []).values(), crumbs => {
      const node = crumbs[crumbs.length - 1];
      const to = scope === 'assets' ? href('assets', assetFolderParams(node.id))
        : href('docs', { shelf: crumbs.map(crumb => encodeURIComponent(`category:${crumb.id}`)).join('/') });
      const trail = crumbs.map(crumb => crumb.label).join(' › ');
      return { name: node.label, detail: `${scope === 'assets' ? t.app.search.asset : t.app.search.doc} · ${trail}`, trail, to };
    })), [tax]);
  const literalGroups = useMemo<Group[]>(() => {
    if (!query) return noGroups;
    const needle = query.toLocaleLowerCase();
    const matchingCategories = categories.filter(category => category.trail.toLocaleLowerCase().includes(needle)).slice(0, 5);
    const matchingDocs = docs ? findShelfDocs(docs, query, settledOnly) : [];
    const hits: Hit[] = matchingDocs.slice(0, 5).map(doc => ({ name: doc.title,
      detail: `${maturityLabels[doc.maturity ?? 'none']} · ${doc.replaced_by ? `${t.app.search.newer} · ` : ''}${doc.path}`, to: href('docs', { path: doc.path }),
      file: { path: doc.path, line: null } }));
    if (matchingDocs.length > hits.length) hits.push({ name: t.app.search.allDocs(matchingDocs.length), detail: t.app.search.query(query),
      to: href('docs', { q: query, maturity: settledOnly ? 'settled' : undefined }) });
    const shownDocs = new Set(matchingDocs.map(doc => doc.path));
    const docIndex = new Map(docs?.map(doc => [doc.path, doc]));
    const textHits = (matches ?? []).filter(match => !shownDocs.has(match.path) && (!settledOnly || docIndex.get(match.path)?.maturity === 'settled'))
      .slice(0, 5).map(match => ({ name: match.title, detail: match.snippet,
        to: docIndex.has(match.path) ? href('docs', { path: match.path }) : href('tree', { path: match.path }),
        file: { path: match.path, line: null } }));
    const path = query.replace(/^\.\//, '').replace(/\/$/, '');
    const directPath = path.includes('/') || /\.[^.\s]+$/.test(path);
    return [
      ...settledOnly ? [] : searchGroups(results),
      { label: t.app.search.docs, action: t.common.open, icon: FileText, hits },
      { label: t.app.search.docContent, action: t.common.open, icon: FileSearch, hits: textHits },
      ...settledOnly ? [] : [
        { label: t.app.search.categories, action: t.app.search.openCategory, icon: Tags, hits: matchingCategories },
        { label: t.app.search.assets, action: t.app.search.openReview, icon: FileImage, hits: images?.map(asset => ({
          name: asset.name, detail: asset.path, to: href('assets', { quick: asset.path }), file: { path: asset.path, line: null },
          thumb: asset.kind === 'image' || asset.kind === 'model' ? { path: asset.path, mtime: asset.mtime } : undefined,
        })) ?? [] },
        { label: t.app.search.otherEntries, action: t.app.search.go, icon: FolderTree, hits: [
          ...(images?.length ? [{ name: t.app.search.gallery, detail: t.app.search.query(query), to: href('assets', { q: query }) }] : []),
          ...(directPath ? [{ name: t.app.search.location, detail: path, to: href('tree', { path }) }] : []),
        ] },
      ],
    ].filter(group => group.hits.length > 0);
  }, [categories, docs, images, matches, results, query, settledOnly]);
  const hasLiteralHits = literalGroups.length > 0;
  const fallbackQuery = useMemo(() => enabled && !literalPending ? partialSearchQuery(query, hasLiteralHits) : null, [enabled, literalPending, query, hasLiteralHits]);
  const terms = useRead('search', fallbackQuery ? [fallbackQuery] : null);
  const fallback = fallbackQuery && terms.resource.state === 'ready' && terms.resource.data.match === 'terms' ? terms.resource.data : null;
  const groups = useMemo<Group[]>(() => {
    if (!fallback) return literalGroups;
    const allowed = settledOnly ? new Set(docs?.filter(doc => doc.maturity === 'settled').map(doc => doc.path)) : undefined;
    return searchGroups(fallback, allowed).filter(group => group.hits.length > 0);
  }, [fallback, literalGroups, docs, settledOnly]);
  const pending = literalPending || (fallbackQuery !== null && terms.resource.state === 'loading');
  const failed = enabled ? sources.filter(read => read.resource.state === 'error') : [];
  if (fallbackQuery && terms.resource.state === 'error') failed.push(terms);
  useLayoutEffect(() => {
    if (!enabled || pending) return;
    setPrevious(groups);
    if (lastQuery.current !== query) {
      if (list.current) list.current.scrollTop = 0;
      lastQuery.current = query;
    }
  }, [enabled, groups, pending, query]);

  const question = canJudge && searching && isSearchQuestion(typed);
  const candidates = useMemo(() => question && !pending ? rerankCandidates(groups) : null, [question, pending, groups]);
  const ranked = question && ranking?.state === 'ready' ? ranking.group : null;
  const departing = useMemo(() => ranking?.state === 'restored'
    ? new Map(ranking.group.hits.map(hit => [hit.flip, hit.reason]))
    : null, [ranking]);
  const detailStyle = ranking?.state === 'restored' && ranking.reasonDelay < 0 ? { animationDelay: `${ranking.reasonDelay}ms` } : undefined;
  useLayoutEffect(() => {
    const play = reflow.current;
    reflow.current = null;
    if (!play || !list.current) return;
    list.current.scrollTop = 0;
    play();
  }, [ranking]);
  const sorting = question && ranking?.state === 'pending';
  const delayedSorting = useDelayedPending(sorting);
  const offer = !ranked && question && ((candidates?.length ?? 0) >= 2 || sorting);
  useLayoutEffect(() => { if (offer && !restore) setActive(0); }, [offer]);
  const restored = useRef<SearchPlace | undefined>(undefined);
  useLayoutEffect(() => {
    if (!restore || restore === restored.current || pending || !list.current) return;
    restored.current = restore;
    list.current.scrollTop = restore.top;
  }, [pending, restore]);
  const shown = command ? commandGroups : home ? homeGroups : ranked ? [ranked] : pending ? previous : groups;
  const count = shown.reduce((total, group) => total + group.hits.length, Number(offer));
  const selected = !pending && count ? Math.min(active, count - 1) : -1;
  const resultId = (index: number) => `${resultsId}-${index}`;
  const partial = failed.length ? t.app.search.partialError : (fallback ?? results)?.partial ? t.app.search.partial : '';
  const summary = command ? count ? t.app.search.commands(count) : t.app.search.noCommand(typed.slice(1).trim())
    : home ? ''
    : pending ? t.app.search.searching
    : ranked && !count ? t.app.search.noQuestionResults
    : fallback && !ranked && count ? t.app.search.partialMatch(partial)
    : count ? t.app.search.found(count - Number(offer), ranked ? '' : partial) : partial || (
      settledOnly ? t.app.search.noFinalDocs : t.app.search.notFound(typed));
  function resetRanking() {
    request.current?.abort();
    request.current = null;
    reflow.current = null;
    setRanking(null);
  }
  function restoreOrder() {
    if (ranking?.state !== 'ready') return;
    const root = list.current;
    if (root) reflow.current = captureReflow(root, animatedRows);
    const reveal = root?.querySelector('.project-search-reason')?.getAnimations()[0];
    const elapsed = reveal?.currentTime, duration = reveal?.effect?.getComputedTiming().endTime;
    const reasonDelay = typeof elapsed === 'number' && typeof duration === 'number' ? Math.min(0, elapsed - duration) : 0;
    setRanking({ state: 'restored', group: ranking.group, reasonDelay });
    setActive(0);
    input.current?.focus({ preventScroll: true });
  }
  async function rank() {
    if (!offer || !candidates || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setRanking({ state: 'pending' });
    try {
      const { order, model } = await api.rerankSearch({ q: query, candidates: candidates.map(row => row.input) }, controller.signal);
      if (controller.signal.aborted) return;
      const byKey = new Map(candidates.map(row => [row.input.key, row]));
      const hits = order.flatMap(({ key, reason }) => {
        const row = byKey.get(key);
        if (!row) return [];
        const flip = rowIdentity(row.group.label, row.index, row.hit.to, row.hit.name);
        return [{ ...row.hit, flip, icon: row.hit.icon ?? row.group.icon, action: row.group.action, reason: reason.replace(/\s+/g, ' ').trim() }];
      });
      if (list.current) reflow.current = captureReflow(list.current, animatedRows);
      setRanking({ state: 'ready', group: { label: t.app.search.ranked(model), icon: FileSearch, action: t.common.open, hits } });
      setActive(0);
    } catch (error) {
      if (!controller.signal.aborted) setRanking({ state: 'error', message: errorMessage(error) });
    } finally {
      if (request.current === controller) request.current = null;
    }
  }
  function move(index: number) {
    setActive(index);
    document.getElementById(resultId(index))?.scrollIntoView({ block: 'nearest' });
  }
  let row = Number(offer);
  return <Dialog title={t.app.search.title} open={open} onClose={onClose}
    onKeyDown={event => {
      if (event.nativeEvent.isComposing) return;
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); onClose(); }
      if (event.target !== input.current || selected < 0) return;
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        move((selected + (event.key === 'ArrowDown' ? 1 : count - 1)) % count);
      } else if (event.key === 'Enter') {
        event.preventDefault();
        document.getElementById(resultId(selected))?.click();
      }
    }}>
    <div className="project-search-input"><SearchIcon size={20} aria-hidden="true" />
      <input ref={input} type="search" role="combobox" autoComplete="off" aria-label={t.app.search.inputLabel}
        aria-controls={resultsId} aria-expanded={open && count > 0 && !pending} aria-describedby={keysId}
        aria-activedescendant={selected >= 0 ? resultId(selected) : undefined}
        placeholder={t.app.search.placeholder} value={text}
        onChange={event => { resetRanking(); setText(event.target.value); setActive(0); }} />
    </div>
    <div className="project-search-content">
      <div>
        <div className="project-search-summary" role="status">
          {summary}
          {!command && <label className="search-settled"><input type="checkbox" checked={settledOnly} onChange={event => {
            resetRanking(); setSettledOnly(event.target.checked); setActive(0); if (list.current) list.current.scrollTop = 0;
          }} />{t.app.search.finalizedOnly}</label>}
          {!!failed.length && <button type="button" className="button quiet" onClick={() => failed.forEach(read => read.retry())}>{t.app.search.retry}</button>}
        </div>
        {question && (offer || ranked || ranking?.state === 'error') && <div className="project-search-rerank-status">
          {ranked ? <Button className="quiet" onClick={restoreOrder}>{t.app.search.restore}</Button>
            : ranking?.state === 'error' ? <span role="status" title={ranking.message}>{ranking.message}</span>
            : <PendingStatus label={t.app.search.sorting} show={delayedSorting} />}
        </div>}
      </div>
      <SlidingSelection className="project-search-results" ref={list} id={resultsId} role="listbox" aria-label={command ? t.app.search.command : t.app.search.results} inert={pending} aria-busy={pending} options=".select-row">
        {offer && <div className="project-search-hit select-row" id={resultId(0)} role="option" aria-selected={selected === 0}
          aria-disabled={sorting} tabIndex={-1} onClick={() => void rank()}>
          <SearchLeading icon={Sparkles} /><span><strong>{t.app.search.rankResults}</strong></span>
          <span className="project-search-action"><kbd>Enter</kbd></span>
        </div>}
        {shown.map(({ label, action, icon: GroupIcon, hits }) => <section key={label} role="group" aria-label={label}>
          <h3 aria-hidden="true">{label}</h3>
          {hits.map((hit, groupIndex) => {
            const index = row++;
            const Icon = hit.icon ?? GroupIcon;
            const modelFile = 'to' in hit && hit.to.startsWith('#/tree?') && hit.file?.line === null && modelPath.test(hit.file.path) ? hit.file.path : undefined;
            const path = hit.thumb?.path ?? modelFile;
            const known = path ? mediaByPath.get(path) : undefined;
            const mtime = hit.thumb?.mtime || known?.mtime || `${repoRoot ?? ''}:${meta?.scan.version ?? 0}:${thumbVersion}`;
            const media: HoverMedia | undefined = path ? { path, mtime, kind: known?.kind ?? (modelPath.test(path) ? 'model' : 'image'), size: known?.size } : undefined;
            const src = media && media.kind !== 'model' ? thumbUrl(media.path, 128, media.mtime) : undefined;
            const flip = question && 'to' in hit ? hit.flip ?? rowIdentity(label, groupIndex, hit.to, hit.name) : undefined;
            const detail = hit.ranges?.length ? <>{hit.ranges.map(([start, end], i, ranges) =>
              <span key={start}>{hit.detail.slice(i ? ranges[i - 1][1] : 0, start)}<mark>{hit.detail.slice(start, end)}</mark></span>)}{hit.detail.slice(hit.ranges.at(-1)![1])}</> : hit.detail;
            const reason = hit.reason || departing?.get(flip);
            const phase = reason ? hit.reason ? 'enter' : 'exit' : undefined;
            const body = <><SearchLeading key={src ?? path} src={src} media={media} enabled={open && !pending} name={hit.name} icon={Icon} /><span><strong>{hit.name}</strong>
              <span className="project-search-detail" data-reason={phase}>
                <small aria-hidden={phase === 'enter' || undefined} style={phase === 'exit' ? detailStyle : undefined} title={hit.detail}>{detail}</small>
                {reason && <small className="project-search-reason" aria-hidden={phase === 'exit' || undefined}
                  style={phase === 'exit' ? detailStyle : undefined} title={reason}>{reason}</small>}
              </span></span>
              <span className="project-search-action">{hit.action ?? action}<ArrowRight size={16} aria-hidden="true" /></span></>;
            return 'to' in hit
              ? <a key={flip ?? `${hit.to}:${index}`} className="project-search-hit select-row" data-flip={flip} id={resultId(index)} href={hit.to}
                data-file-path={hit.file?.path} onMouseDown={event => { if (event.button === 2) event.preventDefault(); }}
                role="option" aria-selected={selected === index} tabIndex={-1} onClick={event => { if (plainClick(event)) onClose(); }}>{body}</a>
              : <div className="project-search-hit select-row" key={hit.name} id={resultId(index)} role="option"
                aria-selected={selected === index} tabIndex={-1} onClick={() => { onClose(); hit.run(); }}>{body}</div>;
          })}
        </section>)}
      </SlidingSelection>
    </div>
    <div className="project-search-keys" id={keysId}><span><kbd>↑</kbd> <kbd>↓</kbd> {t.common.select}</span><span><kbd>Enter</kbd> {command ? t.app.search.execute : t.common.open}</span>
      <span><kbd>&gt;</kbd> {t.app.search.command}</span><span><kbd>Esc</kbd> {t.common.close}</span></div>
  </Dialog>;
}
