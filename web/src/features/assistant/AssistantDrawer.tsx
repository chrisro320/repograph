import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { flushSync } from 'react-dom';
import type { ClipboardEvent, CSSProperties, DragEvent, FormEvent, KeyboardEvent, PointerEvent } from 'react';
import { Check, ChevronDown, FileText, ImagePlus, ListPlus, LoaderCircle, MessageSquarePlus, Paperclip, Pencil, Send, Sparkles, Square, Trash2, X } from 'lucide-react';
import type { AssistantLink, AssistantTopic, Meta } from '@contract';
import { api } from '../../api';
import { errorMessage } from '../../api/hooks';
import { useOutsideDismiss } from '../../design/outsideDismiss';
import { Button, ResizeHandle } from '../../design/ui';
import { fullDate, t } from '../../i18n';
import { href, parseHash } from '../../routes';
import { AccessNote } from '../../shared/AccessNote';
import { focusKey, focusLabel } from '../../shared/assistantFocus';
import { routeVisit } from '../../shared/recentVisits';
import { StagedProposalCard } from '../../shared/StagedProposalCard';
import { finishSharedMediaCovering, sharedMediaCovering } from '../../shared/sharedMediaTransition';
import type { Message } from '../../shared/assistantStore';
import { streamingMarkdown } from '../../shared/assistantMessages';
import {
  addImages, attachGallerySelection, choose, closeAssistant, configure, deleteTopic, detach, detachFocus, dismissDeletedTopic, dismissNotice, newTopic, removeImage, renameTopic, restoreDeletedTopic, selectTopic, send, stop, syncGallerySelection, useAssistant,
} from '../../shared/assistantStore';
import { assistantGallerySelection, subscribeAssistantGallerySelection } from '../../shared/assistantGalleryContext';
import { cornerSpot, moveAssistant, placeAssistant } from './assistantPlacement';
import type { AssistantPlacement, AssistantSpot } from './assistantPlacement';
import './assistant.css';

const limit = 20_000;
const loadMarkdown = () => import('./AssistantMarkdown');
const AssistantMarkdown = lazy(loadMarkdown);
const revealOpacity = 0.22;
const focusOpacity = 0.05;
const flightClearance = 0.90;
const travel = 4;

function leavingVisible(dialog: Element, threshold: number) {
  if (!dialog.getAnimations().some(motion => motion.playState === 'running')) return false;
  return parseFloat(getComputedStyle(dialog).opacity) > threshold;
}

function modalSettling(overlay: HTMLElement | null, opacity: number) {
  if (document.querySelector('dialog:modal') || sharedMediaCovering(overlay, flightClearance)) return true;
  return Array.from(document.querySelectorAll('dialog[data-leaving]')).some(dialog => leavingVisible(dialog, opacity));
}

function afterModals(overlay: HTMLElement | null, opacity: number, run: () => void) {
  let frame = 0;
  let cancelled = false;
  const settle = () => {
    if (cancelled) return;
    if (modalSettling(overlay, opacity)) frame = requestAnimationFrame(settle);
    else {
      finishSharedMediaCovering(overlay);
      run();
    }
  };
  queueMicrotask(settle);
  return () => {
    cancelled = true;
    cancelAnimationFrame(frame);
  };
}

function subscribeHash(listener: () => void) {
  window.addEventListener('hashchange', listener);
  return () => window.removeEventListener('hashchange', listener);
}

const currentHash = () => window.location.hash;

function pagePath(hash: string) {
  const { view, params } = parseHash(hash);
  if (view === 'tree') return params.get('path') || null;
  const shown = routeVisit(hash);
  return shown && shown.kind !== 'set' ? shown.id : null;
}

function baseName(path: string) {
  return path.slice(path.lastIndexOf('/') + 1) || path;
}
function closeAndFocus() {
  flushSync(closeAssistant);
  document.getElementById('assistant-trigger')?.focus({ preventScroll: true });
}


function linkLabel(link: AssistantLink) {
  return link.line ? `${baseName(link.path)}:${link.line}` : baseName(link.path);
}

const evidenceShown = 4;

function Evidence({ links }: { links: AssistantLink[] }) {
  const [all, setAll] = useState(false);
  const shown = all ? links : links.slice(0, evidenceShown);
  return <ul className="assistant-chips" aria-label={t.assistant.evidence}>{shown.map(link =>
    <li key={`${link.path}:${link.line ?? ''}`}><a className="assistant-chip" href={href('tree', { path: link.path, line: link.line })} title={link.line ? t.assistant.line(link.path, link.line) : link.path}>
      <FileText size={14} aria-hidden="true" /><span>{linkLabel(link)}</span></a></li>)}
    {links.length > shown.length && <li><button type="button" className="assistant-chip assistant-chip-more" onClick={() => setAll(true)}>
      <span>{t.assistant.more(links.length - shown.length)}</span></button></li>}
  </ul>;
}

function Turn({ message, meta }: { message: Message; meta: Meta }) {
  if (message.role === 'user') return <div className="assistant-turn" data-role="user" data-turn={message.id}>
    <p className="assistant-text">{message.text}</p>
    {message.images.length > 0 && <ul className="assistant-shots" data-sent="" aria-label={t.assistant.attachedImages}>{message.images.map((url, n) =>
      <li key={url}><a href={url} target="_blank" rel="noreferrer"><img src={url} alt={t.assistant.image(n + 1)} /></a></li>)}</ul>}
    {message.paths.length > 0 && <ul className="assistant-chips" aria-label={t.assistant.attachedFiles}>{message.paths.map(path =>
      <li key={path} className="assistant-chip" title={path}><FileText size={14} aria-hidden="true" /><span>{baseName(path)}</span></li>)}</ul>}
  </div>;
  const empty = !message.text && !message.links.length && !message.proposals.length && !message.error;
  return <div className="assistant-turn" data-role="assistant" data-turn={message.id}>
    {message.text && <Suspense fallback={<p className="assistant-text">{message.text}</p>}>
      <AssistantMarkdown text={message.streaming ? streamingMarkdown(message.text) : message.text} streaming={message.streaming} /></Suspense>}
    {message.links.length > 0 && !message.streaming && <Evidence links={message.links} />}
    {message.proposals.map(plan => <StagedProposalCard key={plan.plan_id ?? plan.label} plan={plan} variant="inline" readOnly={meta.read_only} meta={meta} />)}
    {message.error && <p className="assistant-error" role="alert">{message.error}</p>}
    {message.incomplete && !message.error && <p className="assistant-note">{t.assistant.lengthLimit}</p>}
    {message.cancelled && !message.error && <p className="assistant-note">{t.assistant.stopped}</p>}
    {empty && !message.streaming && !message.cancelled && <p className="assistant-note">{t.assistant.noReply}</p>}
  </div>;
}

function Elapsed({ since }: { since: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const seconds = Math.floor((now - since) / 1000);
  return seconds >= 5 ? <span className="assistant-elapsed">{t.assistant.seconds(seconds)}</span> : null;
}

function topicTitle(topic: AssistantTopic | undefined) {
  return topic?.title || t.assistant.unnamedTopic;
}

function Topics({ busy, onPick }: { busy: boolean; onPick: () => void }) {
  const assistant = useAssistant();
  const [editing, setEditing] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const [refocus, setRefocus] = useState<string | null>(null);
  const [renameBusy, setRenameBusy] = useState(false);
  const [renameError, setRenameError] = useState('');
  const [renameFailed, setRenameFailed] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  const own = assistant.topics.filter(topic => topic.plugin === assistant.plugin);
  useLayoutEffect(() => {
    if (refocus === null) return;
    setRefocus(null);
    const row = panel.current?.querySelector<HTMLElement>(`li[data-topic="${refocus}"] .assistant-topic-row`);
    (row ?? panel.current)?.focus({ preventScroll: true });
  }, [refocus]);
  function stopEditing(id: string) {
    setEditing(null);
    setRefocus(id);
  }
  async function rename(event: FormEvent, topic: AssistantTopic) {
    event.preventDefault();
    if (renameBusy) return;
    let next = title.trim();
    if (next && next === topic.title) { stopEditing(topic.id); return; }
    setRenameError('');
    setRenameFailed(false);
    setRenameBusy(true);
    try {
      if (!next) {
        const records = await api.assistantMessages(topic.id);
        const first = records.find(record => record.role === 'user' && record.text.trim())?.text
          .split('\n').map(line => line.trim()).find(Boolean) ?? '';
        const characters = [...first].filter(character => {
          const code = character.codePointAt(0) ?? 0;
          return code >= 32 && (code < 127 || code > 159);
        });
        next = characters.slice(0, 40).join('') + (characters.length > 40 ? '…' : '') || t.assistant.unnamedTopic;
      }
      if (next === topic.title || await renameTopic(topic.id, next)) stopEditing(topic.id);
      else setRenameFailed(true);
    } catch (failure) {
      setRenameError(errorMessage(failure));
    } finally {
      setRenameBusy(false);
    }
  }
  function remove(id: string) {
    setEditing(null);
    if (deleteTopic(id)) setRefocus('');
  }
  return <div id="assistant-topics" className="assistant-topics" ref={panel} tabIndex={-1} aria-label={t.assistant.topics}>
    {assistant.assistants.length > 1 && <select className="assistant-pick" aria-label={t.assistant.chooseAssistant} value={assistant.plugin} disabled={busy} onChange={event => choose(event.target.value)}>
      {assistant.assistants.map(item => <option key={item.plugin} value={item.plugin}>{item.label}</option>)}
    </select>}
    {own.length ? <ul>{own.map(topic => <li key={topic.id} data-topic={topic.id} data-current={topic.id === assistant.topic || undefined}>
      <div className="assistant-topic-line" inert={editing === topic.id}>
        <button type="button" className="assistant-topic-row" disabled={busy} aria-current={topic.id === assistant.topic || undefined}
          onClick={() => { onPick(); void selectTopic(topic.id); }}>
          <strong>{topicTitle(topic)}</strong><small>{fullDate.format(topic.updated * 1000)}</small>
        </button>
        <button type="button" className="icon-button" aria-label={t.assistant.renameTopic(topicTitle(topic))} title={t.common.rename}
          onClick={() => { setTitle(topic.title); setRenameError(''); setRenameFailed(false); setEditing(topic.id); }}><Pencil size={16} /></button>
        <button type="button" className="icon-button" aria-label={t.assistant.deleteTopic(topicTitle(topic))} title={t.common.delete} disabled={busy && topic.id === assistant.topic}
          onClick={() => remove(topic.id)}><Trash2 size={16} /></button>
      </div>
      {editing === topic.id && <form className="assistant-topic-edit" onSubmit={event => void rename(event, topic)}>
        <div className="assistant-topic-field">
          <input value={title} maxLength={60} aria-label={t.assistant.topicName} aria-describedby={renameError || renameFailed ? 'assistant-topic-title-error' : undefined}
            autoFocus onChange={event => { setTitle(event.target.value); setRenameError(''); setRenameFailed(false); }}
            onKeyDown={event => { if (event.key === 'Escape' && !renameBusy) { event.preventDefault(); event.stopPropagation(); stopEditing(topic.id); } }} />
          <button type="submit" className="icon-button" aria-label={t.assistant.saveName} disabled={renameBusy}><Check size={16} /></button>
          <button type="button" className="icon-button" aria-label={t.assistant.cancelRename} disabled={renameBusy} onClick={() => stopEditing(topic.id)}><X size={16} /></button>
        </div>
        {(renameError || renameFailed) && <p id="assistant-topic-title-error" className="assistant-error" role="alert">{renameError || assistant.notice}</p>}
        <small>{fullDate.format(topic.updated * 1000)}</small>
      </form>}
    </li>)}</ul> : <p className="assistant-note">{t.assistant.noTopics}</p>}
  </div>;
}

export function AssistantDrawer({ meta, spot }: { meta: Meta; spot: AssistantSpot | null }) {
  const assistant = useAssistant();
  const selection = useSyncExternalStore(subscribeAssistantGallerySelection, assistantGallerySelection, assistantGallerySelection);
  const hash = useSyncExternalStore(subscribeHash, currentHash, currentHash);
  const page = pagePath(hash);
  const [skipped, setSkipped] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [shown, setShown] = useState(false);
  const [placement, setPlacement] = useState<AssistantPlacement | null>(null);
  const [live, setLive] = useState<AssistantSpot | null>(null);
  const [hauling, setHauling] = useState(false);
  const haul = useRef<{ id: number; x: number; y: number; from: AssistantSpot; moved: boolean } | null>(null);
  const previousSelection = useRef<ReadonlySet<string> | null>(null);
  const drawer = useRef<HTMLElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  useLayoutEffect(() => {
    if (!assistant.open) { previousSelection.current = null; return; }
    syncGallerySelection(selection, previousSelection.current);
    previousSelection.current = selection;
  }, [assistant.open, selection]);
  useLayoutEffect(() => {
    const element = drawer.current;
    const at = live ?? spot;
    if (!element || !at) return;
    const position = () => {
      const next = placeAssistant(at, { width: window.innerWidth, height: window.innerHeight }, { width: element.offsetWidth, height: element.offsetHeight });
      setPlacement(current => current && current.left === next.left && current.top === next.top
        && current.originX === next.originX && current.originY === next.originY ? current : next);
    };
    position();
    const observer = new ResizeObserver(position);
    observer.observe(element);
    window.addEventListener('resize', position);
    return () => { observer.disconnect(); window.removeEventListener('resize', position); };
  }, [spot, live, assistant.assistants.length]);
  useLayoutEffect(() => { if (!haul.current) setLive(null); }, [spot]);
  const viewportSize = () => ({ width: window.innerWidth, height: window.innerHeight });
  const panelSize = () => ({ width: drawer.current?.offsetWidth ?? 0, height: drawer.current?.offsetHeight ?? 0 });
  function headDown(event: PointerEvent<HTMLElement>) {
    if (!event.isPrimary || event.button !== 0 || !placement || (event.target as Element).closest('.icon-button')) return;
    haul.current = { id: event.pointerId, x: event.clientX, y: event.clientY, from: cornerSpot(placement, viewportSize(), panelSize()), moved: false };
  }
  function headMove(event: PointerEvent<HTMLElement>) {
    const current = haul.current;
    if (!current || current.id !== event.pointerId) return;
    const dx = event.clientX - current.x, dy = event.clientY - current.y;
    if (!current.moved) {
      if (Math.hypot(dx, dy) < travel) return;
      current.moved = true;
      event.currentTarget.setPointerCapture(event.pointerId);
      setHauling(true);
    }
    setLive({ right: current.from.right - dx, bottom: current.from.bottom - dy });
  }
  function headUp(event: PointerEvent<HTMLElement>) {
    const current = haul.current;
    if (!current || current.id !== event.pointerId) return;
    haul.current = null;
    if (!current.moved || !placement) return;
    setHauling(false);
    const corner = cornerSpot(placement, viewportSize(), panelSize());
    setLive(corner);
    moveAssistant(corner);
    const swallow = (click: MouseEvent) => { click.stopPropagation(); click.preventDefault(); };
    window.addEventListener('click', swallow, { capture: true, once: true });
    window.setTimeout(() => window.removeEventListener('click', swallow, { capture: true }), 0);
  }
  useEffect(() => configure(meta.assistants), [meta.assistants]);
  useEffect(() => { if (meta.assistants.length) void loadMarkdown(); }, [meta.assistants.length]);
  useEffect(() => {
    if (!assistant.open) { setShown(false); return; }
    return afterModals(drawer.current, revealOpacity, () => setShown(true));
  }, [assistant.open]);
  useOutsideDismiss(drawer, shown ? closeAssistant : undefined);
  useEffect(() => {
    if (!shown) return;
    const escape = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || document.querySelector('dialog:modal, :popover-open, [role="menu"]')) return;
      event.preventDefault();
      closeAndFocus();
    };
    window.addEventListener('keydown', escape);
    return () => window.removeEventListener('keydown', escape);
  }, [shown]);
  useLayoutEffect(() => {
    const element = drawer.current;
    if (!shown) {
      element?.removeAttribute('data-waiting-modal');
      if (element?.contains(document.activeElement)) document.getElementById('assistant-trigger')?.focus({ preventScroll: true });
      return;
    }
    element?.setAttribute('data-waiting-modal', '');
    const stopWaiting = afterModals(element, focusOpacity, () => {
      element?.removeAttribute('data-waiting-modal');
      input.current?.focus({ preventScroll: true });
    });
    return () => {
      stopWaiting();
      element?.removeAttribute('data-waiting-modal');
    };
  }, [shown, assistant.opened]);
  const [topicsOpen, setTopicsOpen] = useState(false);
  const [dropping, setDropping] = useState(false);
  const [anchor, setAnchor] = useState<number | null>(null);
  const [room, setRoom] = useState(0);
  const landing = useRef(false);
  const landed = useRef(false);
  const spacer = useRef<HTMLDivElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const topicButton = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    pinned.current = true;
    landed.current = false;
    if (!topicsOpen && log.current && anchor === null) log.current.scrollTop = log.current.scrollHeight;
  }, [topicsOpen, assistant.topic, anchor]);
  useLayoutEffect(() => {
    if (landing.current) {
      landing.current = false;
      const question = [...assistant.messages].reverse().find(item => item.role === 'user');
      if (question && question.id !== anchor) { setAnchor(question.id); return; }
    }
    if (anchor !== null && !assistant.messages.some(item => item.id === anchor)) { setAnchor(null); setRoom(0); return; }
    const element = log.current;
    if (!element) return;
    const question = anchor === null ? null : element.querySelector<HTMLElement>(`[data-turn="${anchor}"]`);
    if (!question || !spacer.current) {
      if (pinned.current) element.scrollTop = element.scrollHeight;
      return;
    }
    const base = element.getBoundingClientRect().top - element.scrollTop;
    const top = question.getBoundingClientRect().top - base;
    const next = Math.max(0, Math.ceil(element.clientHeight - (spacer.current.getBoundingClientRect().top - base - top)));
    if (next !== room) { setRoom(next); return; }
    if (landed.current) return;
    landed.current = true;
    element.scrollTop = top - (parseFloat(getComputedStyle(element).paddingTop) || 0);
  }, [assistant.messages, assistant.status, assistant.busy, anchor, room, topicsOpen]);
  if (!assistant.assistants.length) return null;
  const current = assistant.assistants.find(item => item.plugin === assistant.plugin) ?? assistant.assistants[0]!;
  const attached = [...new Set([...assistant.attached, ...assistant.galleryAttached])];
  const pageChip = page && page !== skipped && !attached.includes(page) ? page : null;
  const context = pageChip ? [...attached, pageChip] : attached;
  const contextPaths = new Set(context);
  function submit() {
    if (assistant.busy || !draft.trim()) return;
    landing.current = true;
    void send(draft, pageChip ? [pageChip] : []);
    setDraft('');
  }
  function keys(event: KeyboardEvent<HTMLElement>) {
    if (event.key !== 'Escape' || event.defaultPrevented || event.nativeEvent.isComposing) return;
    event.preventDefault();
    if (topicsOpen) {
      setTopicsOpen(false);
      topicButton.current?.focus({ preventScroll: true });
    }
    else closeAndFocus();
  }
  function paste(event: ClipboardEvent<HTMLTextAreaElement>) {
    const files = [...event.clipboardData.files].filter(file => file.type.startsWith('image/'));
    if (!files.length) return;
    if (!event.clipboardData.getData('text/plain')) event.preventDefault();
    void addImages(files);
  }
  function dragOver(event: DragEvent<HTMLFormElement>) {
    if (assistant.busy || !event.dataTransfer.types.includes('Files')) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
    setDropping(true);
  }
  function drop(event: DragEvent<HTMLFormElement>) {
    setDropping(false);
    if (assistant.busy || !event.dataTransfer.files.length) return;
    event.preventDefault();
    void addImages([...event.dataTransfer.files]);
  }
  const topic = assistant.topics.find(item => item.id === assistant.topic);
  function composeKeys(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    submit();
  }
  async function undoTopic() {
    if (await restoreDeletedTopic() !== 'selected') return;
    setTopicsOpen(false);
    if (drawer.current?.hasAttribute('data-open')) input.current?.focus({ preventScroll: true });
  }
  return <aside id="assistant-drawer" className="assistant-drawer" ref={drawer} data-open={shown || undefined} data-opening={assistant.open && !shown ? '' : undefined} data-overlay inert={!shown}
    role="dialog" aria-label={current.label} onKeyDown={keys} style={placement ? { left: placement.left, top: placement.top,
      '--assistant-origin-x': `${placement.originX}px`, '--assistant-origin-y': `${placement.originY}px` } as CSSProperties : undefined}>
    <ResizeHandle edge="start" scope="root" property="--assistant-width" storageKey="repograph.assistant-width"
      min={320} max={720} reserve={24} label={t.assistant.resize} />
    <header className="assistant-head" data-hauling={hauling || undefined}
      onPointerDown={headDown} onPointerMove={headMove} onPointerUp={headUp} onPointerCancel={headUp}>
      <Sparkles size={20} aria-hidden="true" />
      <button type="button" className="assistant-topic" ref={topicButton} aria-expanded={topicsOpen} aria-controls="assistant-topics" title={t.assistant.switchTopic}
        onClick={() => setTopicsOpen(!topicsOpen)}><span>{topic?.title || t.assistant.newTopic}</span><ChevronDown size={16} aria-hidden="true" /></button>
      <button type="button" className="icon-button" aria-label={t.assistant.createTopic} title={t.assistant.createTopic} disabled={assistant.busy}
        onClick={() => {
          setTopicsOpen(false);
          if (assistant.topic || assistant.messages.length || draft.trim()) newTopic();
          input.current?.focus({ preventScroll: true });
        }}><MessageSquarePlus size={20} /></button>
      <button type="button" className="icon-button" aria-label={t.assistant.close} title={t.assistant.closeHint} onClick={closeAndFocus}><X size={20} /></button>
    </header>
    {topicsOpen ? <Topics busy={assistant.busy} onPick={() => { setTopicsOpen(false); input.current?.focus({ preventScroll: true }); }} /> : <div className="assistant-log" ref={log} role="log" aria-busy={assistant.busy || assistant.loading} tabIndex={-1}
      onScroll={event => { const element = event.currentTarget; pinned.current = element.scrollHeight - element.scrollTop - element.clientHeight < 32; }}>
      {assistant.messages.length ? assistant.messages.map(message => <Turn key={message.id} message={message} meta={meta} />)
        : assistant.loading ? <p className="assistant-note">{t.assistant.loading}</p>
        : <div className="assistant-empty"><strong>{t.assistant.askProject}</strong><AccessNote meta={meta} /></div>}
      {assistant.busy && (assistant.stopping || assistant.status || !assistant.messages.at(-1)?.text) && <p className="assistant-status" role="status"><LoaderCircle size={14} className="spinning" aria-hidden="true" />
        <span>{assistant.stopping ? t.assistant.stopping : assistant.status || t.assistant.thinking}</span>{assistant.since > 0 && <Elapsed since={assistant.since} />}</p>}
      {anchor !== null && <div ref={spacer} className="assistant-room" style={{ blockSize: room }} aria-hidden="true" />}
    </div>}
    <form className="assistant-compose" data-dropping={dropping || undefined} onSubmit={event => { event.preventDefault(); submit(); }}
      onDragOver={dragOver} onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropping(false); }} onDrop={drop}>
      {assistant.deletedNotice && <p className="assistant-undo" role="status"><span>{t.assistant.deletedTopic(topicTitle(assistant.deletedNotice))}</span>
        <button type="button" className="assistant-undo-action" disabled={assistant.restoringTopic} onClick={() => void undoTopic()}>{t.common.undo}</button>
        <button type="button" className="assistant-undo-dismiss" aria-label={t.assistant.closeNotice} disabled={assistant.restoringTopic} onClick={dismissDeletedTopic}><X size={14} /></button></p>}
      {assistant.notice && <p className="assistant-notice" role="alert"><span>{assistant.notice}</span>
        <button type="button" aria-label={t.assistant.closeNotice} onClick={dismissNotice}><X size={14} /></button></p>}
      {assistant.images.length > 0 && <ul className="assistant-shots" aria-label={t.assistant.pendingImages}>{assistant.images.map((image, n) => <li key={image.id}>
        <img src={image.url} alt={t.assistant.image(n + 1)} />
        <button type="button" aria-label={t.assistant.removeImage(n + 1)} onClick={() => removeImage(image.id)}><X size={14} /></button>
      </li>)}</ul>}
      {context.length > 0 && <ul className="assistant-chips" aria-label={t.assistant.pendingFiles}>{context.map(path => <li key={path} className="assistant-chip" title={path}>
        <Paperclip size={14} aria-hidden="true" /><span>{path === pageChip ? t.assistant.currentPage(baseName(path)) : baseName(path)}</span>
        <button type="button" aria-label={t.assistant.detach(path)} onClick={() => { if (path === page) setSkipped(path); detach(path); }}><X size={14} /></button>
      </li>)}</ul>}
      {assistant.focus.length > 0 && <ul className="assistant-chips" aria-label={t.assistant.pendingChecks}>{assistant.focus.map(entry => {
        const key = focusKey(entry), label = focusLabel(entry, assistant.focusNames[key]);
        return <li key={key} className="assistant-chip" title={label}>
          <Paperclip size={14} aria-hidden="true" /><span>{label}</span>
          <button type="button" aria-label={t.assistant.detach(label)} onClick={() => detachFocus(key)}><X size={14} /></button>
        </li>;
      })}</ul>}
      <textarea ref={input} value={draft} rows={3} maxLength={limit} placeholder={t.assistant.input} aria-label={t.assistant.ask(current.label)}
        onChange={event => setDraft(event.target.value)} onKeyDown={composeKeys} onPaste={paste} />
      <div className="assistant-compose-row">
        <input ref={picker} type="file" accept="image/png,image/jpeg,image/webp,image/gif" multiple hidden
          onChange={event => { const files = [...(event.target.files ?? [])]; event.target.value = ''; void addImages(files); }} />
        <button type="button" className="icon-button" aria-label={t.assistant.attachImage} title={t.assistant.attachImage} disabled={assistant.busy}
          onClick={() => picker.current?.click()}><ImagePlus size={20} /></button>
        {selection.size > 0 && ([...selection].every(path => contextPaths.has(path))
          ? <span className="assistant-selection-status" role="status">{t.assistant.attachedSelection(selection.size)}</span>
          : <button type="button" className="assistant-add-selection"
            onClick={() => attachGallerySelection(selection)}><ListPlus size={16} aria-hidden="true" />{t.assistant.addSelection(selection.size)}</button>)}
        {assistant.busy ? <Button style={{ marginInlineStart: 'auto' }} disabled={assistant.stopping} onClick={stop}><Square size={14} />{t.assistant.stop}</Button>
          : <Button type="submit" className="primary" style={{ marginInlineStart: 'auto' }} disabled={!draft.trim() || assistant.loading}><Send size={14} />{t.assistant.send}</Button>}
      </div>
    </form>
  </aside>;
}
