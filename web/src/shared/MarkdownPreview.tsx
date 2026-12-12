import { t } from '../i18n';
import { createContext, memo, useContext, useMemo } from 'react';
import type { ComponentProps, MouseEvent } from 'react';
import Markdown, { defaultUrlTransform, type Components, type ExtraProps, type Options } from 'react-markdown';
import type { Element, Root as HtmlRoot } from 'hast';
import type { Html, Root } from 'mdast';
import { markdownLineEnding } from 'micromark-util-character';
import type { Plugin } from 'unified';
import type {} from 'remark-parse';
import remarkCjkFriendly from 'remark-cjk-friendly/parseOnly';
import remarkGfm from 'remark-gfm';
import type { Ref } from '@contract';
import { fileUrl } from '../api';
import { getScanVersion, useScanVersion } from '../api/hooks';
import { MarkdownCode } from './CodeText';
import { followsLink, MarkdownWide } from './MarkdownWide';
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
const bareBreaks = ['<br>', '<br/>', '<br />'];
const standaloneBreaks: Plugin = function () {
  const data = this.data();
  (data.micromarkExtensions ??= []).push({
    flow: {
      ['<'.charCodeAt(0)]: {
        tokenize(effects, ok, nok) {
          if (this.interrupt) return nok;
          effects.enter('htmlFlow');
          effects.enter('htmlFlowData');
          let tag = '';
          return function next(code) {
            if (code === null || markdownLineEnding(code)) {
              if (!bareBreaks.includes(tag)) return nok(code);
              effects.exit('htmlFlowData');
              effects.exit('htmlFlow');
              return ok(code);
            }
            tag += String.fromCharCode(code);
            if (!bareBreaks.some(mark => mark.startsWith(tag))) return nok(code);
            effects.consume(code);
            return next;
          };
        },
      },
    },
  });
};
const plugins = [remarkGfm, remarkCjkFriendly, standaloneBreaks];
const remarkRehypeOptions: Options['remarkRehypeOptions'] = {
  footnoteLabel: t.shared.markdownPreview.footnotes,
  footnoteBackLabel: t.shared.markdownPreview.backToFootnote,
  handlers: {
    html(_state, node: Html) {
      if (bareBreaks.includes(node.value)) {
        return { type: 'element', tagName: 'br', properties: {}, children: [] };
      }
    },
  },
};

function markdownOptions(annotations?: MarkdownAnnotations) {
  const remarkPlugins = annotations ? [...plugins, annotations.plugin] : plugins;
  return { remarkPlugins, remarkRehypeOptions, skipHtml: true };
}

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
  Markdown({ children: markdownText(text), ...markdownOptions(annotations),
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

function TableRegion({ node, ...props }: ComponentProps<'table'> & ExtraProps) {
  return <MarkdownWide><table {...props} /></MarkdownWide>;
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

const documentLinks = { a: MarkdownLink, img: MarkdownImage };
const fences = { pre: MarkdownBlock, code: MarkdownCodeSpan };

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

export const MarkdownBody = memo(function MarkdownBody({ text, links, annotations, streaming }: {
  text: string; links: Required<Pick<Components, 'a' | 'img'>>; annotations?: MarkdownAnnotations; streaming?: boolean;
}) {
  const components = { ...links, table: TableRegion, ...(!streaming && fences) };
  return <div className="markdown" onClick={followFootnote}>
    <Markdown {...markdownOptions(annotations)} components={components}>{text}</Markdown>
  </div>;
});

export const MarkdownPreview = memo(function MarkdownPreview({ text, path, linkHref, annotations }: MarkdownProps) {
  const version = useScanVersion();
  const links = useMemo(() => ({ path, linkHref, annotations, version }), [path, linkHref, annotations, version]);
  return <MarkdownLinks.Provider value={links}>
    <MarkdownBody key={path} text={markdownText(text)} links={documentLinks} annotations={annotations} />
  </MarkdownLinks.Provider>;
});
