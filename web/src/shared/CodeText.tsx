import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, Ref } from 'react';
import { spring } from '../design/motion';
import type { SyntaxLanguage, SyntaxRequest, SyntaxResult } from './syntax';
import { codePages, syntaxMarkup } from './syntaxMarkup';
import type { HighlightedCode } from './syntaxMarkup';

const highlightLimit = 512 * 1024;
const waitBudget = 350;
const cache = new Map<string, { language: SyntaxLanguage; value: HighlightedCode }>();
const receivers = new Map<number, (value: HighlightedCode | null) => void>();
let worker: Worker | undefined;
let sequence = 0;

function syntaxWorker() {
  if (!worker) {
    const thread = new Worker(new URL('./syntax.worker.ts', import.meta.url), { type: 'module' });
    thread.onmessage = ({ data }: MessageEvent<SyntaxResult>) => {
      const receive = receivers.get(data.id);
      receivers.delete(data.id);
      receive?.(data.highlighted);
    };
    thread.onerror = () => {
      thread.terminate();
      worker = undefined;
      for (const receive of receivers.values()) receive(null);
      receivers.clear();
    };
    worker = thread;
  }
  return worker;
}

export function warmSyntax(language: SyntaxLanguage) {
  if (typeof Worker !== 'undefined') syntaxWorker().postMessage({ language } satisfies SyntaxRequest);
}

function requestSyntax(content: string, language: SyntaxLanguage, receive: (value: HighlightedCode | null) => void) {
  const id = ++sequence;
  receivers.set(id, receive);
  syntaxWorker().postMessage({ id, content, language } satisfies SyntaxRequest);
  return () => { receivers.delete(id); };
}

export function syntaxLimitNotice(content: string, language: SyntaxLanguage | null) {
  return language !== null && content.length > highlightLimit ? `程式碼超過 ${highlightLimit.toLocaleString('zh-TW')} 字元，以純文字顯示。` : null;
}

export interface SyntaxPreview {
  highlighted: HighlightedCode | null;
  pending: boolean;
  late: boolean;
}

export function useSyntax(content: string, language: SyntaxLanguage | null): SyntaxPreview {
  const enabled = !!content && language !== null && content.length <= highlightLimit && typeof Worker !== 'undefined';
  const remembered = enabled ? cache.get(content) : undefined;
  const [result, setResult] = useState<{ content: string; language: SyntaxLanguage; value: HighlightedCode | null } | null>(null);
  const [expired, setExpired] = useState<{ content: string; language: SyntaxLanguage } | null>(null);
  const settled = result?.content === content && result.language === language;
  const cached = remembered?.language === language ? remembered.value : null;
  const late = expired?.content === content && expired.language === language;
  useEffect(() => {
    if (!enabled || !language || cached) return;
    const timeout = window.setTimeout(() => setExpired({ content, language }), waitBudget);
    const cancel = requestSyntax(content, language, value => {
      window.clearTimeout(timeout);
      if (value) {
        if (cache.size === 6) cache.delete(cache.keys().next().value!);
        cache.set(content, { language, value });
      }
      setResult({ content, language, value });
    });
    return () => { window.clearTimeout(timeout); cancel(); };
  }, [content, language, enabled, cached]);
  return {
    highlighted: settled ? result.value : cached,
    pending: enabled && !settled && !cached && !late,
    late: !!late,
  };
}

function lineStart(content: string, line: number) {
  if (line < 1) return null;
  let at = 0;
  for (let i = 1; i < line; i++) {
    at = content.indexOf('\n', at) + 1;
    if (!at) return null;
  }
  return at;
}

export function CodeText({ content, highlighted = null, line = null, marked, className, late = false }: {
  content: string; highlighted?: HighlightedCode | null; line?: number | null; marked?: Ref<HTMLSpanElement>; className?: string; late?: boolean;
}) {
  const code = useRef<HTMLElement>(null);
  const plain = useMemo(() => highlighted ? null : codePages(content), [content, highlighted]);
  const chunks = highlighted?.chunks ?? plain!.pages;
  const paged = chunks.length > 1;
  const sample = paged ? highlighted?.sample ?? plain!.sample : undefined;
  useLayoutEffect(() => {
    if (highlighted && late && code.current) {
      const reveal = code.current.animate([{ '--code-tint': '0%' }, { '--code-tint': '100%' }], spring('snappy'));
      return () => reveal.cancel();
    }
  }, [highlighted, late]);
  function slice(start: number, end: number, html?: string) {
    if (start === end) return null;
    if (!highlighted) return <span>{content.slice(start, end)}</span>;
    return <span dangerouslySetInnerHTML={{ __html: html ?? syntaxMarkup(content, highlighted.runs, start, end) }} />;
  }
  const classes = className ? `source-code ${className}` : 'source-code';
  const start = line === null ? null : lineStart(content, line);
  const newline = start === null ? -1 : content.indexOf('\n', start);
  const end = newline === -1 ? content.length : start !== null && newline > start && content[newline - 1] === '\r' ? newline - 1 : newline;
  return <code ref={code} className={classes} data-width-sample={sample}>{chunks.map((chunk, index) => {
    const inside = start !== null && start >= chunk.start && (start < chunk.end || index === chunks.length - 1);
    const children = inside ? <>{slice(chunk.start, start)}<span ref={marked} className="code-marked" data-marked>{slice(start, end)}</span>{slice(end, chunk.end)}</>
      : slice(chunk.start, chunk.end, highlighted?.chunks[index].html);
    return paged ? <span key={chunk.start} className="code-page" style={{ '--code-page-lines': chunk.lines } as CSSProperties}>{children}</span> : <span key={chunk.start}>{children}</span>;
  })}</code>;
}

export function MarkdownCode({ className, content, language }: { className?: string; content: string; language: SyntaxLanguage }) {
  const { highlighted, pending, late } = useSyntax(content, language);
  const notice = syntaxLimitNotice(content, language);
  if (pending) return <code className={`code-fence-skeleton ${className ?? ''}`} aria-busy="true" aria-label="準備程式碼…">
    <span aria-hidden="true">{content}</span><span className="skeleton-block" aria-hidden="true" />
  </code>;
  return <>{notice && <span className="code-size-note" role="note">{notice}</span>}
    <CodeText className={className} content={content} highlighted={highlighted} late={late} /></>;
}
