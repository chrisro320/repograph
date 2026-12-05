import { useCallback } from 'react';
import { ArrowUpRight, Check } from 'lucide-react';
import { useRead } from '../../api/hooks';
import { Button, Empty, Loading, Panel, PanelHeading } from '../../design/ui';
import { href } from '../../routes';
import { MarkdownPreview } from '../../shared/MarkdownPreview';
import type { CategoryIndex } from '../../shared/taxonomy';
import { Failure } from '../../shared/ui';
import { docTitle, proposal } from './inboxItems';
import type { Decision } from './inboxItems';

export function InboxDocPanel({ path, categories, disabled, onDecide, onClose }: {
  path: string; categories: CategoryIndex; disabled: boolean; onDecide: (action: Decision, title: string) => void; onClose: () => void;
}) {
  const { resource, retry } = useRead('doc', [path]);
  const doc = resource.state === 'ready' ? resource.data : null;
  const documentHref = useCallback((target: string, heading: string, directory: boolean) =>
    !directory && /\.(md|markdown)$/i.test(target) ? href('docs', { path: target, heading }) : href('tree', { path: target, heading }), []);
  return <Panel className="inbox-doc" label="文件建議">
    <PanelHeading kicker="待處理收件匣 / 文件建議" onClose={onClose}>{doc ? docTitle(doc) : path.split('/').at(-1)}</PanelHeading>
    <code className="panel-path">{path}</code>
    {resource.state === 'error' ? <Failure error={resource.error} retry={retry} /> : !doc ? <Loading>讀取文件…</Loading> : <>
      {doc.suggestion ? <section className="inbox-doc-suggestion" aria-label="待確認建議">
        <strong>{proposal(doc.suggestion, categories)}</strong>
        {doc.suggestion.reason && <p>{doc.suggestion.reason}</p>}
        <div className="inbox-doc-actions">
          <Button className="primary" disabled={disabled} onClick={() => onDecide('accept', docTitle(doc))}><Check size={14} />接受建議</Button>
          <Button className="quiet" disabled={disabled} onClick={() => onDecide('dismiss', docTitle(doc))}>忽略</Button>
          <a href={href('docs', { path })}>在文件閱覽開啟<ArrowUpRight size={13} aria-hidden="true" /></a>
        </div>
      </section> : <p className="inbox-doc-settled">這份文件已沒有待確認建議。</p>}
      <div className="inbox-doc-body">{/\S/.test(doc.markdown) ? <MarkdownPreview path={doc.path} text={doc.markdown} linkHref={documentHref} />
        : <Empty title="這份文件沒有內文" />}</div>
    </>}
  </Panel>;
}
