import { useId } from 'react';
import type { ReactNode } from 'react';
import { SlidersHorizontal } from 'lucide-react';
import { ArrowLink, Button, PanelHeading } from '../../design/ui';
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

function breakable(text: string) {
  return text.split(/(?<=[_\-./])/).flatMap((part, i) => i ? [<wbr key={i} />, part] : [part]);
}

export function PathHeading({ path, label }: { path: string; label: string }) {
  const i = path.lastIndexOf('/'), name = path.slice(i + 1);
  return <><PanelHeading kicker={label}><code>{name ? breakable(name) : '專案根目錄'}</code></PanelHeading>
    {i >= 0 ? <code className="radar-full-path">{breakable(path)}</code> : <span className="radar-full-path">專案根目錄</span>}</>;
}

export function Facts({ entries }: { entries: [string, ReactNode][] }) {
  return <dl className="radar-facts">{entries.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>;
}

export function PathLinks({ path, noise = false, asset = false }: { path: string; noise?: boolean; asset?: boolean }) {
  return <div className="radar-links"><ArrowLink to={href('tree', { path, noise: noise ? 1 : null })}>開啟專案中的位置</ArrowLink>
    {asset && <ArrowLink to={href('assets', { path, preview: 1 })}>開啟素材審閱</ArrowLink>}</div>;
}

export function NoiseToggle({ route, count, unit }: { route: RadarRoute; count: number; unit: string }) {
  const id = useId();
  return <>
    <Button className="quiet radar-display-trigger" popoverTarget={id}><SlidersHorizontal size={16} aria-hidden="true" />顯示</Button>
    <div className="radar-display-menu" id={id} popover="auto" aria-label="顯示選項">
      <label className="radar-noise-control"><input type="checkbox" data-radar-noise checked={route.noise}
        onChange={event => { window.location.hash = radarHref(route, { noise: event.target.checked }); }} />
        <span>含過程檔與第三方</span><small>{number.format(count)} {unit}</small>
      </label>
    </div>
  </>;
}

export function DetailHeading({ children, count }: { children: ReactNode; count?: string }) {
  return <h3 className="radar-detail-heading">{children}{count && <small>{count}</small>}</h3>;
}
