import { useState, type ReactNode } from 'react';
import { ArrowDownLeft, ArrowUpRight, CircleAlert } from 'lucide-react';
import type { Ref, RefHit } from '@contract';
import { Button } from '../design/ui';
import { refMatches } from './format';
import './refs.css';

interface RefSectionProps {
  refs: Array<Ref | RefHit>;
  direction: 'inbound' | 'outbound';
  sourceHref: (ref: Ref) => string;
  targetHref?: (ref: Ref) => string | null;
  footer?: ReactNode;
}

export function RefSection({ refs, direction, sourceHref, targetHref, footer }: RefSectionProps) {
  const [limit, setLimit] = useState(18);
  const inbound = direction === 'inbound';
  return <section className="ref-section">
    <h3>{inbound ? <ArrowDownLeft size={16} aria-hidden="true" /> : <ArrowUpRight size={16} aria-hidden="true" />}{inbound ? '入站引用' : '出站引用'}<span>{refs.length}</span></h3>
    {refs.length ? <ul className="ref-list">{refs.slice(0, limit).map((ref, i) => {
      const target = targetHref?.(ref);
      return <li key={`${ref.from}:${ref.line}:${ref.col}:${i}`}>
        <a className="ref-source" href={sourceHref(ref)} title={`${ref.from}:${ref.line}`}>{ref.from}:{ref.line}</a>
        <div className="ref-detail">
          {ref.broken && <span className="broken"><CircleAlert size={14} aria-hidden="true" />斷鏈</span>}
          {'match' in ref && <span className="match-label">{refMatches[ref.match]}</span>}
          {target ? <a href={target} title={ref.target ?? ref.raw}><code>{ref.raw}</code></a>
            : <code title={ref.raw}>{ref.raw}</code>}
        </div>
      </li>;
    })}</ul> : <p className="muted ref-empty">{inbound ? '沒有檔案指向此路徑。' : '沒有指向其他路徑的引用。'}</p>}
    {limit < refs.length && <Button className="quiet" onClick={() => setLimit(n => n + 18)}>顯示更多 ({refs.length - limit})</Button>}
    {footer}
  </section>;
}
