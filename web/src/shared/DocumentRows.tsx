import { t } from '../i18n';
import { ArrowRight, CircleAlert } from 'lucide-react';
import type { DocSummary, Maturity } from '@contract';
import { href } from '../routes';
import { maturityLabels } from './documentMaturity';
import type { MaturityKey } from './documentMaturity';
import { SlidingSelection } from './SlidingSelection';
import './documentRows.css';

export function MaturityBadge({ value }: { value: Maturity | null }) {
  return <span className="document-maturity" data-maturity={value ?? 'none'}>{maturityLabels[value ?? 'none']}</span>;
}

export function DocumentRows({ docs, maturity, shelf, view, linkParams, currentPath, compact = false }: {
  docs: DocSummary[]; maturity?: MaturityKey | null; shelf?: string; view?: string | null; currentPath?: string; compact?: boolean;
  linkParams?: { page?: number; all?: number };
}) {
  return <SlidingSelection options=".select-row"><ul className={`document-rows${compact ? ' compact' : ''}`}>{docs.map(doc => <li key={doc.path}>
    <a className="select-row" href={href('docs', { path: doc.path, maturity, shelf, view, ...linkParams })} aria-current={doc.path === currentPath ? 'page' : undefined}>
      <div className="document-name"><strong>{doc.title}</strong><div className="document-location"><code>{doc.path}</code>
        {!compact && !doc.broken && <small>{t.shared.documentRows.headingCount(doc.headings)}</small>}</div>
        {doc.category_unknown && <span className="document-warning"><CircleAlert size={14} aria-hidden="true" />{t.shared.documentRows.categoryRemoved(doc.category ?? '')}</span>}
        {doc.broken > 0 && <span className="document-warning"><CircleAlert size={14} aria-hidden="true" />{t.shared.documentRows.brokenLinkCount(doc.broken)}</span>}</div>
      <MaturityBadge value={doc.maturity} /><ArrowRight className="document-arrow" size={16} aria-hidden="true" />
    </a></li>)}</ul></SlidingSelection>;
}
