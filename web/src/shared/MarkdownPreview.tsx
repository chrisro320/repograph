import { memo, useLayoutEffect, useRef, useState } from 'react';
import type { ComponentProps } from 'react';
import Markdown, { defaultUrlTransform, type ExtraProps } from 'react-markdown';
import { Expand } from 'lucide-react';
import type { Element, Root as HtmlRoot } from 'hast';
import type { Root } from 'mdast';
import remarkGfm from 'remark-gfm';
import type { Ref } from '@contract';
import { fileUrl } from '../api';
import { getScanVersion, useScanVersion } from '../api/hooks';
import { Button, Dialog } from '../design/ui';
import { MermaidPreview } from './MermaidPreview';
import { imageState, prepareImage } from './imagePreparation';
import './previews.css';

const externalUrl = /^(?:\/\/|[a-z][a-z0-9+.-]*:)/i;

function resolveRelative(url: string, path: string, reference?: Ref) {
  if (!url || externalUrl.test(url)) return null;
  const [location, fragment = ''] = url.split(/#(.*)/s);
  let hash = fragment;
  try { hash = decodeURIComponent(fragment); } catch {}
  if (reference) return reference.target === null ? null : { path: reference.target, hash, directory: reference.target_type === 'dir' };
  let destination: string;
  try { destination = decodeURIComponent(location.split('?')[0]); } catch { return null; }
  if (!destination) return { path, hash, directory: false };
  if (destination.includes('\\') || destination.includes('\0')) return null;
  const parts = destination.startsWith('/') ? [] : path.split('/').slice(0, -1);
  for (const part of destination.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') { if (parts.pop() === undefined) return null; }
    else parts.push(part);
  }
  return { path: parts.join('/'), hash, directory: destination.endsWith('/') };
}

export interface MarkdownAnnotations {
  plugin: () => (root: Root) => void;
  referenceOf: (node: ExtraProps['node']) => Ref | undefined;
}

interface MarkdownProps {
  text: string;
  path: string;
  linkHref: (path: string, heading: string, directory: boolean) => string;
  annotations?: MarkdownAnnotations;
}

const frontmatter = /^---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/;
const markdownText = (text: string) => text.replace(frontmatter, block => block.replace(/[^\r\n]/g, ''));
const markdownPlugins = (annotations?: MarkdownAnnotations) => annotations ? [remarkGfm, annotations.plugin] : [remarkGfm];
const footnotes = { footnoteLabel: '註腳', footnoteBackLabel: '返回註記' };

function imageSrc(src: unknown, path: string, version: number, ref?: Ref) {
  const resolved = typeof src === 'string' && resolveRelative(src, path, ref);
  return resolved && !resolved.directory && !ref?.broken ? fileUrl(resolved.path, version) : undefined;
}

export async function prepareMarkdownImages(text: string, path: string, signal: AbortSignal, annotations?: MarkdownAnnotations) {
  if (signal.aborted || !text.includes('![')) return;
  const version = getScanVersion();
  const pending: Promise<void>[] = [];
  function collect({ children }: HtmlRoot | Element) {
    for (const node of children) {
      if (signal.aborted) return;
      if (node.type !== 'element') continue;
      if (node.tagName !== 'img') collect(node);
      else {
        const src = imageSrc(defaultUrlTransform(String(node.properties.src || '')), path, version, annotations?.referenceOf(node));
        if (src) pending.push(prepareImage(src));
      }
    }
  }
  Markdown({ children: markdownText(text), remarkPlugins: markdownPlugins(annotations), remarkRehypeOptions: footnotes, skipHtml: true,
    rehypePlugins: [() => (tree: HtmlRoot) => { collect(tree); tree.children.length = 0; }] });
  await Promise.allSettled(pending);
}

function mermaidSource(node?: Element) {
  const code = node?.children[0];
  if (code?.type !== 'element' || code.tagName !== 'code') return;
  const classes = code.properties.className;
  if (!Array.isArray(classes) || !classes.some(name => String(name).toLowerCase() === 'language-mermaid')) return;
  const content = code.children[0];
  return content?.type === 'text' ? content.value.replace(/\n$/, '') : '';
}

function TableRegion(props: ComponentProps<'table'>) {
  const scroller = useRef<HTMLDivElement>(null);
  const [overflowing, setOverflowing] = useState(false);
  const [wide, setWide] = useState(false);
  useLayoutEffect(() => {
    const element = scroller.current!;
    const measure = () => setOverflowing(element.scrollWidth > element.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    observer.observe(element.firstElementChild!);
    return () => observer.disconnect();
  }, []);
  const close = () => setWide(false);
  return <div className="markdown-table">
    {overflowing && <div className="markdown-table-tools">
      <Button className="markdown-table-expand" aria-haspopup="dialog" onClick={event => {
        event.currentTarget.focus({ preventScroll: true });
        setWide(true);
      }}><Expand size={14} aria-hidden="true" />寬讀</Button>
    </div>}
    <div ref={scroller} className="markdown-table-scroll" tabIndex={overflowing ? 0 : undefined} role={overflowing ? 'region' : undefined}
      aria-label={overflowing ? '表格，可左右捲動' : undefined}><table {...props} /></div>
    {wide && <Dialog title="表格寬讀" open onClose={close} onKeyDown={event => {
      event.stopPropagation();
      if (event.key === 'Escape' && !event.defaultPrevented) { event.preventDefault(); close(); }
    }}>
      <div className="markdown-table-wide" tabIndex={0} role="region" aria-label="完整表格，可橫向及直向捲動"
        onClick={event => {
          if (!event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey && !event.defaultPrevented
            && event.target instanceof HTMLElement && event.target.closest('a[href]:not([target])')) close();
        }}><table {...props} /></div>
    </Dialog>}
  </div>;
}

export const MarkdownPreview = memo(function MarkdownPreview({ text, path, linkHref, annotations }: MarkdownProps) {
  const version = useScanVersion();
  return <div className="markdown">
    <Markdown skipHtml remarkPlugins={markdownPlugins(annotations)} remarkRehypeOptions={footnotes} components={{
      a: ({ node, href: target, children, ...attrs }) => {
        if (!target) return <span>{children}</span>;
        const resolved = resolveRelative(target, path, annotations?.referenceOf(node));
        if (resolved) {
          return <a {...attrs} href={linkHref(resolved.path, resolved.hash, resolved.directory)}>{children}</a>;
        }
        return externalUrl.test(target) ? <a {...attrs} href={target} target="_blank" rel="noreferrer">{children}</a> : <span>{children}</span>;
      },
      img: ({ node, src, alt, title }) => {
        const source = imageSrc(src, path, version, annotations?.referenceOf(node));
        if (!source) return <span>{alt}</span>;
        const prepared = imageState(source) === 'ready';
        return <img src={source} alt={alt ?? ''} title={title} loading={prepared ? undefined : 'lazy'} decoding={prepared ? 'sync' : undefined} />;
      },
      pre: ({ node, ...attrs }) => {
        const source = mermaidSource(node);
        return source === undefined ? <pre {...attrs} /> : <MermaidPreview source={source} />;
      },
      table: ({ node, ...attrs }) => <TableRegion {...attrs} />,
    }}>{markdownText(text)}</Markdown>
  </div>;
});
