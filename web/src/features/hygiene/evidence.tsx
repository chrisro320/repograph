import { useId } from 'react';
import { t } from '../../i18n';
import type { ReactNode } from 'react';
import type { FileKind } from '@contract';
import { SlidersHorizontal } from 'lucide-react';
import { ArrowLink, Button, PanelHeading } from '../../design/ui';
import { href } from '../../routes';
import { RadarFileVisual } from './RadarMedia';
import { radarHref } from './route';
import type { RadarRoute } from './route';

export const exactBytes = (value: number) => t.hygiene.dynamic.bytes(value);

export function PathLabel({ path, noise, kind, directory, name, secondary, thumbnail }: {
  path: string; noise?: boolean; kind?: FileKind; directory?: boolean; name?: string; secondary?: ReactNode; thumbnail?: boolean;
}) {
  const i = path.lastIndexOf('/');
  const filename = path.slice(i + 1) || t.hygiene.text.projectRoot;
  return <span className="radar-path-label">
    <RadarFileVisual path={path} kind={kind} directory={directory} thumbnail={thumbnail} />
    <span className="radar-path-text">
      <code>{name ?? `${filename}${directory ? '/' : ''}`}</code>
      <span className="radar-parent">{noise && <span className="radar-noise-tag">{t.hygiene.text.noise}</span>}
        {name ? <code>{path}</code> : i >= 0 ? <code>{path.slice(0, i + 1)}</code> : t.hygiene.text.projectRoot}{secondary && <> · {secondary}</>}</span>
    </span>
  </span>;
}

function breakable(text: string) {
  return text.split(/(?<=[_\-./])/).flatMap((part, i) => i ? [<wbr key={i} />, part] : [part]);
}

export function PathHeading({ path, label }: { path: string; label: string }) {
  const i = path.lastIndexOf('/'), name = path.slice(i + 1);
  return <PanelHeading><span className="visually-hidden">{label} </span><span className="radar-path-pair">
    {i >= 0 && <code className="radar-full-path">{breakable(path.slice(0, i + 1))}</code>}
    <code>{name ? breakable(name) : t.hygiene.text.projectRoot}</code>
  </span></PanelHeading>;
}

export function Facts({ entries }: { entries: [string, ReactNode][] }) {
  return <dl className="radar-facts">{entries.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>;
}

export function PathLinks({ path, noise = false, asset = false }: { path: string; noise?: boolean; asset?: boolean }) {
  return <div className="radar-links"><ArrowLink to={href('tree', { path, noise: noise ? 1 : null })}>{t.hygiene.text.openProjectLocation}</ArrowLink>
    {asset && <ArrowLink to={href('assets', { path, preview: 1 })}>{t.hygiene.text.openAssetReview}</ArrowLink>}</div>;
}

export function NoiseToggle({ route, count, unit }: { route: RadarRoute; count: number; unit: (n: number) => string }) {
  const id = useId();
  return <>
    <Button className="quiet radar-display-trigger" popoverTarget={id}><SlidersHorizontal size={16} aria-hidden="true" />{t.hygiene.text.show}</Button>
    <div className="radar-display-menu" id={id} popover="auto" aria-label={t.hygiene.text.displayOptions}>
      <label className="radar-noise-control"><input type="checkbox" data-radar-noise checked={route.noise}
        onChange={event => { window.location.hash = radarHref(route, { noise: event.target.checked }); }} />
        <span>{t.hygiene.text.includeWorking}</span><small>{unit(count)}</small>
      </label>
    </div>
  </>;
}

export function DetailHeading({ children, count }: { children: ReactNode; count?: string }) {
  return <h3 className="radar-detail-heading">{children}{count && <b>{count}</b>}</h3>;
}
