import { t, number } from '../i18n';
import { useContext, useState, type ReactNode } from 'react';
import { ArrowDownLeft, ArrowUpRight, CircleAlert } from 'lucide-react';
import type { Ref, RefHit } from '@contract';
import { Button } from '../design/ui';
import { refMatches } from './format';
import { referenceGroups, referenceHref } from './referenceGroups';
import { SourceContext } from './SourceLink';
import './refs.css';

interface Links {
  targetHref?: (ref: Ref) => string | null;
}

type RefSectionProps = Links & { footer?: ReactNode } & (
  { direction: 'inbound'; refs: RefHit[] } | { direction: 'outbound'; refs: Ref[] }
);

function Locations({ refs, targetHref, group = 'primary' }: Links & { refs: Ref[]; group?: string }) {
  const saved = useContext(SourceContext)?.place?.refs?.[group] ?? 0;
  const [limit, setLimit] = useState(Math.max(18, saved));
  return <><ul className="ref-list">{refs.slice(0, limit).map((ref, i) => {
    const target = targetHref?.(ref);
    return <li key={`${ref.from}:${ref.line}:${ref.col}:${i}`}>
      <a className="ref-source" href={referenceHref(ref)} title={`${ref.from}:${ref.line}`}>{ref.from}:{ref.line}</a>
      <div className="ref-detail">
        {ref.broken && <span className="broken"><CircleAlert size={14} aria-hidden="true" />{t.shared.refSection.brokenLink}</span>}
        {target ? <a href={target} title={ref.target ?? ref.raw}><code>{ref.raw}</code></a>
          : <code title={ref.raw}>{ref.raw}</code>}
      </div>
    </li>;
  })}</ul>
    {limit < refs.length && <Button className="quiet" onClick={() => setLimit(n => n + 18)}>{t.shared.refSection.showMoreCount(refs.length - limit)}</Button>}
  </>;
}

export function RefSection(props: RefSectionProps) {
  const groups = props.direction === 'inbound' ? referenceGroups(props.refs) : null;
  const primary = groups?.exact ?? props.refs;
  return <section className="ref-section">
    <h3>{groups ? <ArrowDownLeft size={16} aria-hidden="true" /> : <ArrowUpRight size={16} aria-hidden="true" />}
      {groups ? refMatches.exact : t.shared.refSection.outboundRefs}<span>{number.format(primary.length)}</span></h3>
    {primary.length ? <Locations {...props} refs={primary} /> : <p className="muted ref-empty">{groups ? t.shared.refSection.noInboundRefs : t.shared.refSection.noOutboundRefs}</p>}
    {groups && (['process', 'via_dir', 'inside'] as const).map(group => groups[group].length > 0 && <details key={group} className="ref-clues" data-reference={group}>
      <summary>{group === 'process' ? t.shared.refSection.processRefs : refMatches[group]} <span>{number.format(groups[group].length)}</span></summary>
      <Locations {...props} refs={groups[group]} group={group} />
    </details>)}
    {props.footer}
  </section>;
}
