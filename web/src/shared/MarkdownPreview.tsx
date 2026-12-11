import { t } from '../i18n';
import { Children, cloneElement, createContext, isValidElement, memo, useContext, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ComponentProps, MouseEvent, ReactNode } from 'react';
import Markdown, { defaultUrlTransform, type Components, type ExtraProps } from 'react-markdown';
import { Expand } from 'lucide-react';
import type { Element, Root as HtmlRoot } from 'hast';
import type { Root } from 'mdast';
import remarkGfm from 'remark-gfm';
import type { Ref } from '@contract';
import { fileUrl } from '../api';
import { getScanVersion, useScanVersion } from '../api/hooks';
import { Button, Dialog } from '../design/ui';
import { MarkdownCode } from './CodeText';
import { MermaidPreview } from './MermaidPreview';
import { imageState, prepareImage } from './imagePreparation';
import { syntaxLanguage } from './syntaxLanguage';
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

const MarkdownLinks = createContext<(Omit<MarkdownProps, 'text'> & { version: number }) | null>(null);

const frontmatter = /^---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/;
const markdownText = (text: string) => text.replace(frontmatter, block => block.replace(/[^\r\n]/g, ''));
const markdownPlugins = (annotations?: MarkdownAnnotations) => annotations ? [remarkGfm, annotations.plugin] : [remarkGfm];
const footnotes = { footnoteLabel: t.shared.markdownPreview.footnotes, footnoteBackLabel: t.shared.markdownPreview.backToFootnote };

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

function MarkdownBlock({ node, ...attrs }: ComponentProps<'pre'> & ExtraProps) {
  const source = mermaidSource(node);
  return source === undefined ? <pre {...attrs} /> : <MermaidPreview source={source} />;
}

function MarkdownCodeSpan({ node, className, children, ...attrs }: ComponentProps<'code'> & ExtraProps) {
  const label = className?.match(/(?:^|\s)language-(\S+)/)?.[1];
  const language = label ? syntaxLanguage(label) : null;
  return language && typeof children === 'string' ? <MarkdownCode className={className} content={children} language={language} />
    : <code className={className} {...attrs}>{children}</code>;
}

function copyWithoutIds(children: ReactNode): ReactNode {
  return Children.map(children, child => {
    if (!isValidElement<{ id?: string; children?: ReactNode }>(child)) return child;
    const { id, children } = child.props;
    if (id === undefined && children == null) return child;
    return cloneElement(child, id === undefined ? undefined : { id: undefined }, copyWithoutIds(children));
  });
}

function followsLink(event: MouseEvent) {
  return event.button === 0 && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey && !event.defaultPrevented;
}

function TableRegion({ node, ...props }: ComponentProps<'table'> & ExtraProps) {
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
      }}><Expand size={14} aria-hidden="true" />{t.shared.markdownPreview.wideView}</Button>
    </div>}
    <div ref={scroller} className="markdown-table-scroll" tabIndex={overflowing ? 0 : undefined} role={overflowing ? 'region' : undefined}
      aria-label={overflowing ? t.shared.markdownPreview.scrollableTable : undefined}><table {...props} /></div>
    {wide && <Dialog title={t.shared.markdownPreview.wideTable} open onClose={close} onKeyDown={event => {
      event.stopPropagation();
      if (event.key === 'Escape' && !event.defaultPrevented) { event.preventDefault(); close(); }
    }}>
      <div className="markdown-table-wide" tabIndex={0} role="region" aria-label={t.shared.markdownPreview.fullScrollableTable}
        onClick={event => {
          if (followsLink(event) && event.target instanceof HTMLElement && event.target.closest('a[href]:not([target])')) close();
        }}><table {...props} id={undefined}>{copyWithoutIds(props.children)}</table></div>
    </Dialog>}
  </div>;
}

function MarkdownLink({ node, href: target, children, ...attrs }: ComponentProps<'a'> & ExtraProps) {
  const { path, annotations, linkHref } = useContext(MarkdownLinks)!;
  if (!target) return <span>{children}</span>;
  const resolved = resolveRelative(target, path, annotations?.referenceOf(node));
  if (resolved) {
    const note = node?.properties.dataFootnoteRef !== undefined || node?.properties.dataFootnoteBackref !== undefined;
    return <a {...attrs} data-markdown-note={note ? resolved.hash : undefined}
      href={linkHref(resolved.path, resolved.hash, resolved.directory)}>{children}</a>;
  }
  return externalUrl.test(target) ? <a {...attrs} href={target} target="_blank" rel="noreferrer">{children}</a> : <span>{children}</span>;
}

function MarkdownImage({ node, src, alt, title }: ComponentProps<'img'> & ExtraProps) {
  const { path, annotations, version } = useContext(MarkdownLinks)!;
  const source = imageSrc(src, path, version, annotations?.referenceOf(node));
  if (!source) return <span>{alt}</span>;
  const prepared = imageState(source) === 'ready';
  return <img src={source} alt={alt ?? ''} title={title} loading={prepared ? undefined : 'lazy'} decoding={prepared ? 'sync' : undefined} />;
}

const components = { a: MarkdownLink, code: MarkdownCodeSpan, img: MarkdownImage, pre: MarkdownBlock, table: TableRegion } satisfies Components;

function followFootnote(event: MouseEvent<HTMLDivElement>) {
  if (!followsLink(event) || !(event.target instanceof HTMLElement)) return;
  const id = event.target.closest<HTMLAnchorElement>('a[data-markdown-note]')?.dataset.markdownNote;
  const note = id ? event.currentTarget.querySelector<HTMLElement>(`#${CSS.escape(id)}`) : null;
  if (!note) return;
  event.preventDefault();
  requestAnimationFrame(() => {
    if (!note.hasAttribute('tabindex')) note.tabIndex = -1;
    note.scrollIntoView({ block: 'nearest' });
    note.focus({ preventScroll: true });
  });
}

export const MarkdownPreview = memo(function MarkdownPreview({ text, path, linkHref, annotations }: MarkdownProps) {
  const version = useScanVersion();
  const links = useMemo(() => ({ path, linkHref, annotations, version }), [path, linkHref, annotations, version]);
  const content = useMemo(() => <Markdown key={path} skipHtml remarkPlugins={markdownPlugins(annotations)}
    remarkRehypeOptions={footnotes} components={components}>{markdownText(text)}</Markdown>, [path, text, annotations]);
  return <MarkdownLinks.Provider value={links}>
    <div className="markdown" onClick={followFootnote}>{content}</div>
  </MarkdownLinks.Provider>;
});
