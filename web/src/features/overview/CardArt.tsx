import { useId } from 'react';
import { Folder } from 'lucide-react';
import type { CoverPreview, Overview, Taxonomy } from '@contract';
import { thumbUrl } from '../../api';
import { number } from '../../i18n';
import type { CoreJumpItem } from './modules';

export function UnitDistribution({ amounts }: { amounts: number[] }) {
  return amounts.some(Boolean) ? <span className="ov-split" aria-hidden="true">
    {amounts.map((value, index) => <i key={index} style={{ flexGrow: value }} hidden={!value} />)}
  </span> : null;
}

function album(data: Overview, taxonomy: Taxonomy | null, count: number) {
  const covers: CoverPreview[] = [];
  for (const group of [data.zones, taxonomy?.assets ?? []]) {
    for (const { cover } of group) {
      if (cover && !covers.some(other => other.path === cover.path)) covers.push(cover);
      if (covers.length === count) return covers;
    }
  }
  return covers;
}

function Content({ kind, data, taxonomy }: ArtProps) {
  if (kind === 'assets') {
    const covers = album(data, taxonomy, 4);
    if (!covers.length) return <CardIllustration kind={kind} />;
    return <span className="ov-album">{covers.map(cover => <img key={cover.path} alt="" draggable={false}
      src={thumbUrl(cover.path, 640, cover.mtime)} />)}</span>;
  }
  if (kind === 'docs') {
    const first = data.project.key_docs.find(doc => doc.exists);
    return first ? <span className="ov-paper"><b>{first.title}</b><small>{first.path}</small></span> : <CardIllustration kind={kind} />;
  }
  if (kind === 'tree') {
    const roots = data.zones.filter(zone => zone.files > 0).slice(0, 3);
    return roots.length ? <span className="ov-roots">{roots.map(zone => <span key={zone.id}>
      <Folder size={14} /><b>{zone.paths[0] || zone.label}</b><small>{number.format(zone.files)}</small>
    </span>)}</span> : <CardIllustration kind={kind} />;
  }
  return null;
}

interface ArtProps {
  kind: CoreJumpItem['id'];
  data: Overview;
  taxonomy: Taxonomy | null;
}

export function DestinationArt(props: ArtProps) {
  return <span className="ov-art" aria-hidden="true"><Content {...props} /></span>;
}

export function CardIllustration({ kind }: { kind: CoreJumpItem['id'] | 'assistant' }) {
  if (kind === 'tree') return <TreeIllustration />;
  return <svg className="ov-object ov-symbol" viewBox="0 0 88 64" aria-hidden="true" fill="currentColor" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round">
    {kind === 'docs' && <>
      <path stroke="currentColor" fillOpacity=".15" d="M16 12H24Q26 12 26 14V52Q26 54 24 54H16Q14 54 14 52V14Q14 12 16 12Z
        M33 8H42Q44 8 44 10V52Q44 54 42 54H33Q31 54 31 52V10Q31 8 33 8Z
        M50.5 17L59 14Q61 13.3 61.7 15.3L74 49Q74.7 51 72.7 51.7L64.2 54.7Q62.2 55.4 61.5 53.4L49.2 19.7Q48.5 17.7 50.5 17Z" />
      <path fillOpacity=".86" d="M32 17H43V23H32Z M14 42H26V46H14Z M60 46L72 41.5L73.5 45.5L61.5 50Z" />
      <path stroke="currentColor" strokeWidth="1.9" d="M36 44H39M14 21H26M52 25L63 21" />
    </>}
    {kind === 'assets' && <>
      <path stroke="currentColor" fill="none" d="M18 16H57Q63 16 63 22V48Q63 54 57 54H18Q12 54 12 48V22Q12 16 18 16Z" />
      <path fillOpacity=".89" d="M17 44L29 31Q30.5 29.3 32 31L43 43L50 36Q51.4 34.6 53 36L58 41V47Q58 49 56 49H19Q17 49 17 47Z" />
      <circle cx="46" cy="27" r="3.6" />
      <path fillOpacity=".44" d="M23 11Q24 6 30 6H69Q75 6 75 12V38Q75 44 69 44H68V22Q68 11 57 11Z" />
    </>}
    {kind === 'assistant' && <>
      <path stroke="currentColor" fillOpacity=".14" d="M20 9H49Q58 9 58 18V32Q58 41 49 41H30L19 49V41Q11 41 11 33V18Q11 9 20 9Z" />
      <path fillOpacity=".48" d="M63 22H68Q77 22 77 31V41Q77 49 69 49H68V55Q68 57 66.5 56L56 49H43Q38 49 36 45H50Q63 45 63 32Z" />
      <path stroke="currentColor" strokeWidth="2.6" d="M23 22H46M23 29H38" />
    </>}
  </svg>;
}

function TreeIllustration() {
  const id = useId();
  const enamel = `url(#${id})`;
  return <svg className="ov-object" viewBox="0 0 132 96" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" strokeLinecap="round">
    <defs><linearGradient id={id} x1="0" x2="0.55" y1="0" y2="1">
      <stop stopColor="currentColor" stopOpacity=".7" /><stop offset="1" stopColor="currentColor" stopOpacity=".15" />
    </linearGradient></defs>
    <path d="M66 34V52M23 66V51H109V66M66 51V66" strokeWidth="2.6" />
    {[23,66,109].map(x => <g key={x} transform={`translate(${x - 16} 62)`}>
      <path d="M0 22V1H12L16 5H32V22Z" fill="var(--raised-solid)" /><path d="M0 22 3 8H35L32 22Z" fill={enamel} />
    </g>)}
    <path d="M39 40V7H59L66 14H92V40Z" fill="var(--raised-solid)" />
    <path d="M39 40 44 19H97L92 40Z" fill={enamel} /><path d="M50 26h15" />
  </svg>;
}
