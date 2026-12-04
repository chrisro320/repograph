import { memo } from 'react';
import Markdown, { type ExtraProps } from 'react-markdown';
import type { Root } from 'mdast';
import remarkGfm from 'remark-gfm';
import type { Ref } from '@contract';
import { fileUrl } from '../api';
import { useScanVersion } from '../api/hooks';
import './previews.css';

const externalUrl = /^(?:\/\/|[a-z][a-z0-9+.-]*:)/i;

function resolveRelative(url: string, path: string, reference?: Ref) {
  if (!url || externalUrl.test(url)) return null;
  const [location, fragment = ''] = url.split(/#(.*)/s);
  let hash = fragment;
  try { hash = decodeURIComponent(fragment); } catch { /* Keep a literal percent in an anchor. */ }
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

export const MarkdownPreview = memo(function MarkdownPreview({ text, path, linkHref, annotations }: MarkdownProps) {
  const version = useScanVersion();
  const plugins = annotations ? [remarkGfm, annotations.plugin] : [remarkGfm];
  return <div className="markdown">
    <Markdown skipHtml remarkPlugins={plugins} remarkRehypeOptions={{ footnoteLabel: '註腳', footnoteBackLabel: '返回註記' }} components={{
      a: ({ node, href: target, children, ...attrs }) => {
        // react-markdown's default URL transform has already stripped unsafe schemes.
        if (!target) return <span>{children}</span>;
        const resolved = resolveRelative(target, path, annotations?.referenceOf(node));
        if (resolved) {
          return <a {...attrs} href={linkHref(resolved.path, resolved.hash, resolved.directory)}>{children}</a>;
        }
        return externalUrl.test(target) ? <a {...attrs} href={target} target="_blank" rel="noreferrer">{children}</a> : <span>{children}</span>;
      },
      img: ({ node, src, alt, title }) => {
        const ref = annotations?.referenceOf(node);
        const resolved = typeof src === 'string' && resolveRelative(src, path, ref);
        return resolved && !resolved.directory && !ref?.broken ? <img src={fileUrl(resolved.path, version)} alt={alt ?? ''} title={title} loading="lazy" /> : <span>{alt}</span>;
      },
    }}>{text}</Markdown>
  </div>;
});
