import { useEffect, useRef, useState } from 'react';
import type { CSSProperties, Ref } from 'react';
import { paintSyntax } from './paintSyntax';
import type { SyntaxLanguage, SyntaxRequest, SyntaxResult } from './syntax';

const highlightLimit = 512 * 1024;
const plainNotice = `程式碼超過 ${highlightLimit.toLocaleString('zh-TW')} 字元，以純文字顯示。`;
const receivers = new Map<number, (runs: SyntaxResult['runs']) => void>();
let worker: Worker | undefined;
let sequence = 0;

function syntaxWorker() {
  if (!worker) {
    const thread = new Worker(new URL('./syntax.worker.ts', import.meta.url), { type: 'module' });
    thread.onmessage = ({ data }: MessageEvent<SyntaxResult>) => {
      const receive = receivers.get(data.id);
      receivers.delete(data.id);
      receive?.(data.runs);
    };
    thread.onerror = () => {
      thread.terminate();
      worker = undefined;
      receivers.clear();
    };
    worker = thread;
  }
  return worker;
}

export function warmSyntax(language: SyntaxLanguage) {
  if (typeof Highlight !== 'undefined' && CSS.highlights) syntaxWorker().postMessage({ language } satisfies SyntaxRequest);
}

function requestSyntax(content: string, language: SyntaxLanguage, receive: (runs: SyntaxResult['runs']) => void) {
  const id = ++sequence;
  receivers.set(id, receive);
  syntaxWorker().postMessage({ id, content, language } satisfies SyntaxRequest);
  return () => { receivers.delete(id); };
}

export function useSyntax(content: string, language: SyntaxLanguage | null) {
  const skipped = language !== null && content.length > highlightLimit;
  const [result, setResult] = useState<{ content: string; language: SyntaxLanguage; runs: Uint32Array } | null>(null);
  useEffect(() => {
    if (language === null || !content || skipped || typeof Highlight === 'undefined' || !CSS.highlights) return;
    return requestSyntax(content, language, runs => { if (runs) setResult({ content, language, runs }); });
  }, [content, language, skipped]);
  return {
    runs: result?.content === content && result.language === language ? result.runs : null,
    notice: skipped ? plainNotice : null,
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

export function CodeText({ content, runs, line = null, marked, className }: {
  content: string; runs: Uint32Array | null; line?: number | null; marked?: Ref<HTMLSpanElement>; className?: string;
}) {
  const code = useRef<HTMLElement>(null);
  const start = line === null ? null : lineStart(content, line);
  useEffect(() => {
    if (runs && code.current) return paintSyntax(code.current, runs, content);
  }, [content, runs, start]);
  if (line === null || start === null) return <code ref={code} className={className}>{content}</code>;
  const newline = content.indexOf('\n', start);
  const end = newline === -1 ? content.length : newline > start && content[newline - 1] === '\r' ? newline - 1 : newline;
  return <code ref={code} className={className} style={{ '--code-marked-offset': line - 1 } as CSSProperties}>
    {content.slice(0, start)}<span ref={marked} className="code-marked" data-marked>{content.slice(start, end)}</span>{content.slice(end)}
  </code>;
}

export function MarkdownCode({ className, content, language }: { className?: string; content: string; language: SyntaxLanguage }) {
  const { runs, notice } = useSyntax(content, language);
  return <>{notice && <span className="code-size-note" role="note">{notice}</span>}
    <CodeText className={className} content={content} runs={runs} /></>;
}
