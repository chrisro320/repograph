import type { Components } from 'react-markdown';
import { MarkdownBody } from '../../shared/MarkdownPreview';

const web = /^https?:\/\//i;
const links = {
  a: ({ href, children }) => href && web.test(href) ? <a href={href} target="_blank" rel="noreferrer">{children}</a> : <>{children}</>,
  img: () => null,
} satisfies Components;

export default function AssistantMarkdown({ text, streaming }: { text: string; streaming?: boolean }) {
  return <MarkdownBody text={text} links={links} streaming={streaming} />;
}
