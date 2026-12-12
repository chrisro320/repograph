import { useId } from 'react';
import { FileText, Folder, Image, Scale, Tags } from 'lucide-react';
import type { CoverPreview, Overview, Taxonomy } from '@contract';
import { thumbUrl } from '../../api';
import { number } from '../../i18n';
import type { CoreJumpItem } from './modules';

export function UnitDistribution({ amounts }: { amounts: number[] }) {
  return amounts.some(Boolean) ? <span className="ov-split" aria-hidden="true">
    {amounts.map((value, index) => <i key={index} style={{ flexGrow: value }} hidden={!value} />)}
  </span> : null;
}

export function SortingArt({ assets, docs }: { assets: number; docs: number }) {
  if (!assets && !docs) return null;
  return <div className="ov-flow" aria-hidden="true">
    <span>{assets > 0 && <Image size={20} />}{docs > 0 && <FileText size={20} />}</span>
    <i /><Scale size={24} /><i /><Tags size={24} />
  </div>;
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
  const id = useId();
  const enamel = `url(#${id})`;
  return <svg className="ov-object" viewBox="0 0 132 96" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" strokeLinecap="round">
    <defs><linearGradient id={id} x1="0" x2="0.55" y1="0" y2="1">
      <stop stopColor="currentColor" stopOpacity=".7" /><stop offset="1" stopColor="currentColor" stopOpacity=".15" />
    </linearGradient></defs>
    {kind === 'assets' && <>
      <rect x="17" y="16" width="73" height="58" rx="5" transform="rotate(-14 54 45)" fill={enamel} />
      <g transform="rotate(9 77 53)"><rect x="37" y="20" width="78" height="64" rx="5" fill="var(--raised-solid)" />
        <rect x="43" y="26" width="66" height="44" rx="2" fill={enamel} stroke="none" />
        <circle cx="91" cy="39" r="6" fill="currentColor" stroke="none" />
        <path d="M43 65L63 40 84 67 96 53 109 66V70H43Z" fill="currentColor" stroke="none" />
        <path d="M43 76h19" /></g></>}
    {kind === 'docs' && <g transform="rotate(-6 65 55)">
      <path d="M15 61 69 44 114 58V73L61 91 15 74Z" fill="var(--raised-solid)" />
      <path d="M15 61 61 77 114 58M61 77V91M68 82l39-13" />
      <path d="M23 40 76 26 120 40 119 54 64 71 23 55Z" fill={enamel} />
      <path d="M23 40 64 56 120 40M64 56V70" />
      <path d="M16 22 70 8 112 22V37L58 53 16 37Z" fill="var(--surface-solid)" />
      <path d="M16 22 58 37 112 22 70 8Z" fill={enamel} /><path d="M58 37V53M63 43l42-12M26 19l42 15" />
      <path d="M82 36 93 33V54L88 50 82 58Z" fill="currentColor" /></g>}
    {kind === 'tree' && <>
      <path d="M66 34V52M23 66V51H109V66M66 51V66" strokeWidth="2.6" />
      {[23,66,109].map(x => <g key={x} transform={`translate(${x - 16} 62)`}>
        <path d="M0 22V1H12L16 5H32V22Z" fill="var(--raised-solid)" /><path d="M0 22 3 8H35L32 22Z" fill={enamel} />
      </g>)}
      <path d="M39 40V7H59L66 14H92V40Z" fill="var(--raised-solid)" />
      <path d="M39 40 44 19H97L92 40Z" fill={enamel} /><path d="M50 26h15" /></>}
    {kind === 'assistant' && <>
      <path d="M64 31H103Q118 31 118 46V61Q118 75 104 75V88L87 75H64Q50 75 50 61V46Q50 31 64 31Z" fill={enamel} />
      <path d="M30 11H75Q90 11 90 26V44Q90 59 75 59H45L25 74V59Q12 57 12 44V26Q12 11 30 11Z" fill="var(--raised-solid)" />
      {[34,51,68].map(x => <circle key={x} cx={x} cy="35" r="3" fill="currentColor" />)}</>}
  </svg>;
}
