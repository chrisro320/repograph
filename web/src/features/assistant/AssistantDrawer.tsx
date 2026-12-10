import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { flushSync } from 'react-dom';
import type { ClipboardEvent, CSSProperties, DragEvent, FormEvent, KeyboardEvent, PointerEvent } from 'react';
import { Check, ChevronDown, FileText, ImagePlus, ListPlus, LoaderCircle, MessageSquarePlus, Paperclip, Pencil, Send, Sparkles, Square, Trash2, X } from 'lucide-react';
import type { AssistantLink, AssistantTopic, Meta } from '@contract';
import { api } from '../../api';
import { errorMessage } from '../../api/hooks';
import { useOutsideDismiss } from '../../design/outsideDismiss';
import { Button, ResizeHandle } from '../../design/ui';
import { href, parseHash } from '../../routes';
import { AccessNote } from '../../shared/AccessNote';
import { fullDate } from '../../shared/format';
import { focusKey, focusLabel } from '../../shared/assistantFocus';
import { routeVisit } from '../../shared/recentVisits';
import { StagedProposalCard } from '../../shared/StagedProposalCard';
import { finishSharedMediaCovering, sharedMediaCovering } from '../../shared/sharedMediaTransition';
import type { Message } from '../../shared/assistantStore';
import { streamingMarkdown } from '../../shared/assistantMessages';
import {
  addImages, attachGallerySelection, choose, closeAssistant, configure, deleteTopic, detach, detachFocus, dismissNotice, newTopic, removeImage, renameTopic, selectTopic, send, stop, syncGallerySelection, useAssistant,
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
  return <ul className="assistant-chips" aria-label="依據">{shown.map(link =>
    <li key={`${link.path}:${link.line ?? ''}`}><a className="assistant-chip" href={href('tree', { path: link.path, line: link.line })} title={link.line ? `${link.path} 第 ${link.line} 行` : link.path}>
      <FileText size={14} aria-hidden="true" /><span>{linkLabel(link)}</span></a></li>)}
    {links.length > shown.length && <li><button type="button" className="assistant-chip assistant-chip-more" onClick={() => setAll(true)}>
      <span>還有 {links.length - shown.length} 個</span></button></li>}
  </ul>;
}

function Turn({ message, meta }: { message: Message; meta: Meta }) {
  if (message.role === 'user') return <div className="assistant-turn" data-role="user" data-turn={message.id}>
    <p className="assistant-text">{message.text}</p>
    {message.images.length > 0 && <ul className="assistant-shots" data-sent="" aria-label="附上的圖片">{message.images.map((url, n) =>
      <li key={url}><a href={url} target="_blank" rel="noreferrer"><img src={url} alt={`附上的圖片 ${n + 1}`} /></a></li>)}</ul>}
    {message.paths.length > 0 && <ul className="assistant-chips" aria-label="附上的檔案">{message.paths.map(path =>
      <li key={path} className="assistant-chip" title={path}><FileText size={14} aria-hidden="true" /><span>{baseName(path)}</span></li>)}</ul>}
  </div>;
  const empty = !message.text && !message.links.length && !message.proposals.length && !message.error;
  return <div className="assistant-turn" data-role="assistant" data-turn={message.id}>
    {message.text && <Suspense fallback={<p className="assistant-text">{message.text}</p>}>
      <AssistantMarkdown text={message.streaming ? streamingMarkdown(message.text) : message.text} /></Suspense>}
    {message.links.length > 0 && !message.streaming && <Evidence links={message.links} />}
    {message.proposals.map(plan => <StagedProposalCard key={plan.plan_id ?? plan.label} plan={plan} variant="inline" readOnly={meta.read_only} meta={meta} />)}
    {message.error && <p className="assistant-error" role="alert">{message.error}</p>}
    {message.incomplete && !message.error && <p className="assistant-note">回答已達模型長度上限。</p>}
    {message.cancelled && !message.error && <p className="assistant-note">已停止回答。</p>}
    {empty && !message.streaming && !message.cancelled && <p className="assistant-note">助理沒有回覆內容。</p>}
  </div>;
}

function Elapsed({ since }: { since: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const seconds = Math.floor((now - since) / 1000);
  return seconds >= 5 ? <span className="assistant-elapsed">{seconds} 秒</span> : null;
}

function topicTitle(topic: AssistantTopic | undefined) {
  return topic?.title || '未命名主題';
}

function Topics({ busy, onPick }: { busy: boolean; onPick: () => void }) {
  const assistant = useAssistant();
  const [editing, setEditing] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const [confirming, setConfirming] = useState<string | null>(null);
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
        next = characters.slice(0, 40).join('') + (characters.length > 40 ? '…' : '') || '未命名主題';
      }
      if (next === topic.title || await renameTopic(topic.id, next)) stopEditing(topic.id);
      else setRenameFailed(true);
    } catch (failure) {
      setRenameError(errorMessage(failure));
    } finally {
      setRenameBusy(false);
    }
  }
  async function remove(id: string) {
    if (await deleteTopic(id)) setRefocus('');
    setConfirming(null);
  }
  return <div id="assistant-topics" className="assistant-topics" ref={panel} tabIndex={-1} aria-label="主題">
    {assistant.assistants.length > 1 && <select className="assistant-pick" aria-label="選擇助理" value={assistant.plugin} disabled={busy} onChange={event => choose(event.target.value)}>
      {assistant.assistants.map(item => <option key={item.plugin} value={item.plugin}>{item.label}</option>)}
    </select>}
    {own.length ? <ul>{own.map(topic => <li key={topic.id} data-topic={topic.id} data-current={topic.id === assistant.topic || undefined}>
      <div className="assistant-topic-line" inert={editing === topic.id || confirming === topic.id}>
        <button type="button" className="assistant-topic-row" disabled={busy} aria-current={topic.id === assistant.topic || undefined}
          onClick={() => { onPick(); void selectTopic(topic.id); }}>
          <strong>{topicTitle(topic)}</strong><small>{fullDate.format(topic.updated * 1000)}</small>
        </button>
        <button type="button" className="icon-button" aria-label={`重新命名「${topicTitle(topic)}」`} title="重新命名"
          onClick={() => { setConfirming(null); setTitle(topic.title); setRenameError(''); setRenameFailed(false); setEditing(topic.id); }}><Pencil size={16} /></button>
        <button type="button" className="icon-button" aria-label={`刪除「${topicTitle(topic)}」`} title="刪除" disabled={busy && topic.id === assistant.topic}
          onClick={() => { setEditing(null); setConfirming(topic.id); }}><Trash2 size={16} /></button>
      </div>
      {editing === topic.id && <form className="assistant-topic-edit" onSubmit={event => void rename(event, topic)}>
        <div className="assistant-topic-field">
          <input value={title} maxLength={60} aria-label="主題名稱" aria-describedby={renameError || renameFailed ? 'assistant-topic-title-error' : undefined}
            autoFocus onChange={event => { setTitle(event.target.value); setRenameError(''); setRenameFailed(false); }}
            onKeyDown={event => { if (event.key === 'Escape' && !renameBusy) { event.preventDefault(); event.stopPropagation(); stopEditing(topic.id); } }} />
          <button type="submit" className="icon-button" aria-label="儲存名稱" disabled={renameBusy}><Check size={16} /></button>
          <button type="button" className="icon-button" aria-label="取消重新命名" disabled={renameBusy} onClick={() => stopEditing(topic.id)}><X size={16} /></button>
        </div>
        {(renameError || renameFailed) && <p id="assistant-topic-title-error" className="assistant-error" role="alert">{renameError || assistant.notice}</p>}
        <small>{fullDate.format(topic.updated * 1000)}</small>
      </form>}
      {confirming === topic.id && <div className="assistant-topic-confirm" role="alertdialog" aria-label={`刪除「${topicTitle(topic)}」`}>
        <span>刪除「{topicTitle(topic)}」？這個主題的對話紀錄和附上的圖片會一起刪除。</span>
        <Button className="primary" onClick={() => void remove(topic.id)}>刪除</Button>
        <Button onClick={() => { setConfirming(null); setRefocus(topic.id); }}>取消</Button>
      </div>}
    </li>)}</ul> : <p className="assistant-note">尚無對話主題。</p>}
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
  return <aside id="assistant-drawer" className="assistant-drawer" ref={drawer} data-open={shown || undefined} data-opening={assistant.open && !shown ? '' : undefined} data-overlay inert={!shown}
    role="dialog" aria-label={current.label} onKeyDown={keys} style={placement ? { left: placement.left, top: placement.top,
      '--assistant-origin-x': `${placement.originX}px`, '--assistant-origin-y': `${placement.originY}px` } as CSSProperties : undefined}>
    <ResizeHandle edge="start" scope="root" property="--assistant-width" storageKey="repograph.assistant-width"
      min={320} max={720} reserve={24} label="調整助理視窗寬度" />
    <header className="assistant-head" data-hauling={hauling || undefined}
      onPointerDown={headDown} onPointerMove={headMove} onPointerUp={headUp} onPointerCancel={headUp}>
      <Sparkles size={20} aria-hidden="true" />
      <button type="button" className="assistant-topic" ref={topicButton} aria-expanded={topicsOpen} aria-controls="assistant-topics" title="切換主題"
        onClick={() => setTopicsOpen(!topicsOpen)}><span>{topic?.title || '新主題'}</span><ChevronDown size={16} aria-hidden="true" /></button>
      <button type="button" className="icon-button" aria-label="開新主題" title="開新主題" disabled={assistant.busy}
        onClick={() => {
          setTopicsOpen(false);
          if (assistant.topic || assistant.messages.length || draft.trim()) newTopic();
          input.current?.focus({ preventScroll: true });
        }}><MessageSquarePlus size={20} /></button>
      <button type="button" className="icon-button" aria-label="關閉助理" title="關閉助理（Esc）" onClick={closeAndFocus}><X size={20} /></button>
    </header>
    {topicsOpen ? <Topics busy={assistant.busy} onPick={() => { setTopicsOpen(false); input.current?.focus({ preventScroll: true }); }} /> : <div className="assistant-log" ref={log} role="log" aria-busy={assistant.busy || assistant.loading} tabIndex={-1}
      onScroll={event => { const element = event.currentTarget; pinned.current = element.scrollHeight - element.scrollTop - element.clientHeight < 32; }}>
      {assistant.messages.length ? assistant.messages.map(message => <Turn key={message.id} message={message} meta={meta} />)
        : assistant.loading ? <p className="assistant-note">正在載入對話…</p>
        : <div className="assistant-empty"><strong>問問這個專案</strong><AccessNote meta={meta} /></div>}
      {assistant.busy && (assistant.stopping || assistant.status || !assistant.messages.at(-1)?.text) && <p className="assistant-status" role="status"><LoaderCircle size={14} className="spinning" aria-hidden="true" />
        <span>{assistant.stopping ? '正在停止…' : assistant.status || '正在思考…'}</span>{assistant.since > 0 && <Elapsed since={assistant.since} />}</p>}
      {anchor !== null && <div ref={spacer} className="assistant-room" style={{ blockSize: room }} aria-hidden="true" />}
    </div>}
    <form className="assistant-compose" data-dropping={dropping || undefined} onSubmit={event => { event.preventDefault(); submit(); }}
      onDragOver={dragOver} onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropping(false); }} onDrop={drop}>
      {assistant.notice && <p className="assistant-notice" role="alert"><span>{assistant.notice}</span>
        <button type="button" aria-label="關閉提示" onClick={dismissNotice}><X size={14} /></button></p>}
      {assistant.images.length > 0 && <ul className="assistant-shots" aria-label="這次會附上的圖片">{assistant.images.map((image, n) => <li key={image.id}>
        <img src={image.url} alt={`附上的圖片 ${n + 1}`} />
        <button type="button" aria-label={`不要附上圖片 ${n + 1}`} onClick={() => removeImage(image.id)}><X size={14} /></button>
      </li>)}</ul>}
      {context.length > 0 && <ul className="assistant-chips" aria-label="這次會附上的檔案">{context.map(path => <li key={path} className="assistant-chip" title={path}>
        <Paperclip size={14} aria-hidden="true" /><span>{path === pageChip ? `目前頁面：${baseName(path)}` : baseName(path)}</span>
        <button type="button" aria-label={`不要附上 ${path}`} onClick={() => { if (path === page) setSkipped(path); detach(path); }}><X size={14} /></button>
      </li>)}</ul>}
      {assistant.focus.length > 0 && <ul className="assistant-chips" aria-label="這次會附上的檢查結果">{assistant.focus.map(entry => {
        const key = focusKey(entry), label = focusLabel(entry, assistant.focusNames[key]);
        return <li key={key} className="assistant-chip" title={label}>
          <Paperclip size={14} aria-hidden="true" /><span>{label}</span>
          <button type="button" aria-label={`不要附上 ${label}`} onClick={() => detachFocus(key)}><X size={14} /></button>
        </li>;
      })}</ul>}
      <textarea ref={input} value={draft} rows={3} maxLength={limit} placeholder="輸入問題" aria-label={`問${current.label}`}
        onChange={event => setDraft(event.target.value)} onKeyDown={composeKeys} onPaste={paste} />
      <div className="assistant-compose-row">
        <input ref={picker} type="file" accept="image/png,image/jpeg,image/webp,image/gif" multiple hidden
          onChange={event => { const files = [...(event.target.files ?? [])]; event.target.value = ''; void addImages(files); }} />
        <button type="button" className="icon-button" aria-label="附上圖片" title="附上圖片" disabled={assistant.busy}
          onClick={() => picker.current?.click()}><ImagePlus size={20} /></button>
        {selection.size > 0 && ([...selection].every(path => contextPaths.has(path))
          ? <span className="assistant-selection-status" role="status">已附加（{selection.size}）</span>
          : <button type="button" className="assistant-add-selection"
            onClick={() => attachGallerySelection(selection)}><ListPlus size={16} aria-hidden="true" />加入已選素材（{selection.size}）</button>)}
        {assistant.busy ? <Button style={{ marginInlineStart: 'auto' }} disabled={assistant.stopping} onClick={stop}><Square size={14} />停止</Button>
          : <Button type="submit" className="primary" style={{ marginInlineStart: 'auto' }} disabled={!draft.trim() || assistant.loading}><Send size={14} />送出</Button>}
      </div>
    </form>
  </aside>;
}
