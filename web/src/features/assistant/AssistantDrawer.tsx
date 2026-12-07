import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { KeyboardEvent } from 'react';
import { FileText, LoaderCircle, Paperclip, RotateCcw, Send, Sparkles, Square, X } from 'lucide-react';
import type { AssistantLink, Meta } from '@contract';
import { Button } from '../../design/ui';
import { href, parseHash } from '../../routes';
import { routeVisit } from '../../shared/recentVisits';
import { StagedProposalCard } from '../../shared/StagedProposalCard';
import { finishSharedMediaCovering, sharedMediaCovering } from '../../shared/sharedMediaTransition';
import type { Message } from '../../shared/assistantStore';
import { choose, closeAssistant, configure, detach, resetConversation, send, stop, useAssistant } from '../../shared/assistantStore';
import './assistant.css';

const limit = 20_000;
const revealOpacity = 0.22;
const focusOpacity = 0.05;
const flightClearance = 0.90;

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

function linkLabel(link: AssistantLink) {
  return link.line ? `${baseName(link.path)}:${link.line}` : baseName(link.path);
}

function Turn({ message, readOnly }: { message: Message; readOnly: boolean }) {
  if (message.role === 'note') return <p className="assistant-note">{message.text}</p>;
  if (message.role === 'user') return <div className="assistant-turn" data-role="user">
    <p className="assistant-text">{message.text}</p>
    {message.paths.length > 0 && <ul className="assistant-chips" aria-label="附上的檔案">{message.paths.map(path =>
      <li key={path} className="assistant-chip" title={path}><FileText size={14} aria-hidden="true" /><span>{baseName(path)}</span></li>)}</ul>}
  </div>;
  const empty = !message.text && !message.links.length && !message.proposals.length && !message.error;
  return <div className="assistant-turn" data-role="assistant">
    {message.text && <p className="assistant-text">{message.text}</p>}
    {message.links.length > 0 && <ul className="assistant-chips" aria-label="依據">{message.links.map(link =>
      <li key={`${link.path}:${link.line ?? ''}`}><a className="assistant-chip" href={href('tree', { path: link.path, line: link.line })} title={link.line ? `${link.path} 第 ${link.line} 行` : link.path}>
        <FileText size={14} aria-hidden="true" /><span>{linkLabel(link)}</span></a></li>)}</ul>}
    {message.proposals.map(plan => <StagedProposalCard key={plan.plan_id ?? plan.label} plan={plan} variant="inline" readOnly={readOnly} />)}
    {message.error && <p className="assistant-error" role="alert">{message.error}</p>}
    {message.cancelled && !message.error && <p className="assistant-note">已停止回答。</p>}
    {empty && !message.streaming && !message.cancelled && <p className="assistant-note">助理沒有回覆內容。</p>}
  </div>;
}

export function AssistantDrawer({ meta }: { meta: Meta }) {
  const assistant = useAssistant();
  const hash = useSyncExternalStore(subscribeHash, currentHash, currentHash);
  const page = pagePath(hash);
  const [skipped, setSkipped] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [shown, setShown] = useState(false);
  const drawer = useRef<HTMLElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  useEffect(() => configure(meta.assistants), [meta.assistants]);
  useEffect(() => {
    if (!assistant.open) { setShown(false); return; }
    return afterModals(drawer.current, revealOpacity, () => setShown(true));
  }, [assistant.open]);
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
  useLayoutEffect(() => {
    const element = log.current;
    if (element && pinned.current) element.scrollTop = element.scrollHeight;
  }, [assistant.messages, assistant.status]);
  if (!assistant.assistants.length) return null;
  const current = assistant.assistants.find(item => item.plugin === assistant.plugin) ?? assistant.assistants[0]!;
  const pageChip = page && page !== skipped && !assistant.attached.includes(page) ? page : null;
  const context = pageChip ? [...assistant.attached, pageChip] : assistant.attached;
  function submit() {
    if (assistant.busy || !draft.trim()) return;
    pinned.current = true;
    void send(draft, pageChip ? [pageChip] : []);
    setDraft('');
  }
  function keys(event: KeyboardEvent<HTMLElement>) {
    if (event.key !== 'Escape' || event.defaultPrevented || event.nativeEvent.isComposing) return;
    event.preventDefault();
    closeAssistant();
  }
  function composeKeys(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    submit();
  }
  return <aside id="assistant-drawer" className="assistant-drawer" ref={drawer} data-open={shown || undefined} data-opening={assistant.open && !shown ? '' : undefined} data-overlay inert={!shown}
    aria-label={current.label} onKeyDown={keys}>
    <header className="assistant-head">
      <Sparkles size={20} aria-hidden="true" />
      {assistant.assistants.length > 1 ? <select className="assistant-pick" aria-label="選擇助理" value={current.plugin} onChange={event => choose(event.target.value)}>
        {assistant.assistants.map(item => <option key={item.plugin} value={item.plugin}>{item.label}</option>)}
      </select> : <h2>{current.label}</h2>}
      <button type="button" className="icon-button" aria-label="開始新對話" title="開始新對話" disabled={!assistant.messages.length}
        onClick={resetConversation}><RotateCcw size={20} /></button>
      <button type="button" className="icon-button" aria-label="關閉助理" title="關閉助理（Esc）" onClick={closeAssistant}><X size={20} /></button>
    </header>
    <div className="assistant-log" ref={log} role="log" aria-busy={assistant.busy} tabIndex={-1}
      onScroll={event => { const element = event.currentTarget; pinned.current = element.scrollHeight - element.scrollTop - element.clientHeight < 32; }}>
      {assistant.messages.length ? assistant.messages.map(message => <Turn key={message.id} message={message} readOnly={meta.read_only} />)
        : <div className="assistant-empty"><strong>問問這個專案</strong>
          <p>助理會讀專案裡的檔案來回答，並列出它參考了哪些檔案。需要改檔案時，它只會先給你看修改預覽，由你決定要不要套用。</p>
          {meta.read_only && <p>目前為唯讀模式，可以提問，但修改預覽無法套用。</p>}</div>}
      {assistant.busy && <p className="assistant-status" role="status"><LoaderCircle size={14} className="spinning" aria-hidden="true" />
        {assistant.stopping ? '正在停止…' : assistant.status || '正在思考…'}</p>}
    </div>
    <form className="assistant-compose" onSubmit={event => { event.preventDefault(); submit(); }}>
      {context.length > 0 && <ul className="assistant-chips" aria-label="這次會附上的檔案">{context.map(path => <li key={path} className="assistant-chip" title={path}>
        <Paperclip size={14} aria-hidden="true" /><span>{path === pageChip ? `目前頁面：${baseName(path)}` : baseName(path)}</span>
        <button type="button" aria-label={`不要附上 ${path}`} onClick={() => path === pageChip ? setSkipped(path) : detach(path)}><X size={14} /></button>
      </li>)}</ul>}
      <textarea ref={input} value={draft} rows={3} maxLength={limit} placeholder="輸入問題，Enter 送出，Shift+Enter 換行" aria-label={`問${current.label}`}
        onChange={event => setDraft(event.target.value)} onKeyDown={composeKeys} />
      <div className="assistant-compose-row">
        <small>{assistant.busy ? '回答完成前可以按停止。' : '助理看得到附上的檔案和專案結構。'}</small>
        {assistant.busy ? <Button disabled={assistant.stopping} onClick={stop}><Square size={14} />停止</Button>
          : <Button type="submit" className="primary" disabled={!draft.trim()}><Send size={14} />送出</Button>}
      </div>
    </form>
  </aside>;
}
