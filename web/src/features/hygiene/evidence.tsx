import type { ReactNode } from 'react';
import { ArrowLink, PanelHeading } from '../../design/ui';
import { href } from '../../routes';
import { number } from '../../shared/format';
import { radarHref } from './route';
import type { RadarRoute } from './route';

export const exactBytes = (value: number) => `${number.format(value)} 位元組`;

export function PathLabel({ path, noise }: { path: string; noise?: boolean }) {
  const i = path.lastIndexOf('/');
  return <span className="radar-path-label" title={path}>
    <code>{path.slice(i + 1) || '專案根目錄'}</code>
    <span className="radar-parent">{noise && <span className="radar-noise-tag">雜訊</span>}{i >= 0 ? <code>{path.slice(0, i + 1)}</code> : '專案根目錄'}</span>
  </span>;
}

/** Long file names wrap at `_ - . /` instead of mid-word. */
function breakable(text: string) {
  return text.split(/(?<=[_\-./])/).flatMap((part, i) => i ? [<wbr key={i} />, part] : [part]);
}

export function PathHeading({ path, label }: { path: string; label: string }) {
  const i = path.lastIndexOf('/'), name = path.slice(i + 1);
  return <><PanelHeading kicker={`檢視筆記 / ${label}`}><code>{name ? breakable(name) : '專案根目錄'}</code></PanelHeading>
    {i >= 0 ? <code className="radar-full-path">{breakable(path)}</code> : <span className="radar-full-path">專案根目錄</span>}</>;
}

export function Facts({ entries }: { entries: [string, ReactNode][] }) {
  return <dl className="radar-facts">{entries.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>;
}

export function PathLinks({ path, noise = false, asset = false }: { path: string; noise?: boolean; asset?: boolean }) {
  return <div className="radar-links"><ArrowLink to={href('tree', { path, noise: noise ? 1 : null })}>在專案結構檢視</ArrowLink>
    {asset && <ArrowLink to={href('assets', { path })}>在資產畫廊檢視</ArrowLink>}</div>;
}

export function NoiseToggle({ route, count, unit }: { route: RadarRoute; count: number; unit: string }) {
  return <label className="radar-noise-control"><input type="checkbox" data-radar-noise checked={route.noise}
    onChange={event => { window.location.hash = radarHref(route, { noise: event.target.checked }); }} />
    含過程檔與第三方（{number.format(count)} {unit}）</label>;
}

export function DetailHeading({ children, count }: { children: ReactNode; count?: string }) {
  return <h3 className="radar-detail-heading">{children}{count && <small>{count}</small>}</h3>;
}
