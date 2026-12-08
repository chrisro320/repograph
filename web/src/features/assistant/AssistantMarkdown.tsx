import Markdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import '../../shared/previews.css';

const plugins = [remarkGfm];
const hidden = ['img'];
const web = /^https?:\/\//i;
const components: Components = {
  a: ({ href, children }) => href && web.test(href) ? <a href={href} target="_blank" rel="noreferrer">{children}</a> : <>{children}</>,
  table: ({ children }) => <div className="assistant-table"><table>{children}</table></div>,
};

export default function AssistantMarkdown({ text }: { text: string }) {
  return <div className="markdown assistant-markdown">
    <Markdown remarkPlugins={plugins} disallowedElements={hidden} unwrapDisallowed components={components}>{text}</Markdown>
  </div>;
}
