import { useEffect, useRef } from 'react';
import { t } from '../../i18n';
import type { ReactNode } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import type { Hygiene } from '@contract';
import { useSwitchMotion } from '../../design/motion';
import { Empty, Panel, PanelHeading } from '../../design/ui';
import { SlidingSelection } from '../../shared/SlidingSelection';
import { selectPage } from './model';
import { radarHref } from './route';
import type { RadarRoute } from './route';

export interface SectionProps { header: ReactNode; report: Hygiene; route: RadarRoute; zones: ReadonlyMap<string, string> }

interface PagerProps { page: number; pages: number; label: string; link: (page: number) => string }
export function Pager({ page, pages, label, link }: PagerProps) {
  if (pages <= 1) return null;
  return <nav className="radar-paging" aria-label={label}>
    {page > 1 ? <a aria-label={t.hygiene.dynamic.previousPage(label)} href={link(page - 1)}><ChevronLeft size={16} /></a> : <span aria-hidden="true"><ChevronLeft size={16} /></span>}
    <form onSubmit={event => {
      event.preventDefault();
      const input = event.currentTarget.elements.namedItem('page') as HTMLInputElement;
      if (input.validity.valid) window.location.hash = link(input.valueAsNumber);
    }}>
      <input key={`${page}:${pages}`} type="number" name="page" min={1} max={pages} step={1} required defaultValue={page}
        aria-label={t.hygiene.dynamic.enterPage(label)} title={t.hygiene.text.enterPage} />
      <span>{t.hygiene.dynamic.pages(pages)}</span>
    </form>
    {page < pages ? <a aria-label={t.hygiene.dynamic.nextPage(label)} href={link(page + 1)}><ChevronRight size={16} /></a> : <span aria-hidden="true"><ChevronRight size={16} /></span>}
  </nav>;
}

interface ListProps<T> extends SectionProps {
  items: readonly T[];
  identify: (item: T) => string;
  title: string;
  count: string;
  note?: ReactNode;
  filters?: ReactNode;
  visuals?: (route: RadarRoute) => ReactNode;
  columns: [string, string, string];
  empty: string;
  row: (item: T) => ReactNode;
  detail: (item: T, route: RadarRoute, position: number | undefined) => ReactNode;
  detailMotion?: boolean;
}

export function RadarSection<T>({ header, report, route, items, identify, title, count, note, filters, visuals, columns, empty, row, detail, detailMotion = true }: ListProps<T>) {
  const list = selectPage(items, identify, route);
  const current = { ...route, page: list.page };
  const selected = list.selection === undefined ? null : identify(list.selection);
  const folder = route.section === 'hotspots';
  const file = !folder && route.section !== 'duplicates';
  const listContent = useRef<HTMLDivElement>(null);
  const panelTop = useRef<HTMLDivElement>(null);
  const position = list.selection === undefined ? undefined : list.start + list.items.indexOf(list.selection);
  useSwitchMotion(listContent, `${route.orphan}:${route.noise}:${list.page}`);
  useSwitchMotion(panelTop, detailMotion ? selected !== null ? `item:${selected}` : route.selected ? `missing:${route.selected}` : null : undefined);
  useEffect(() => {
    if (route.selected && window.matchMedia('(max-width: 780px)').matches) panelTop.current?.focus();
  }, [route.selected]);
  return <>
    <section className="work-main radar-page" aria-label={t.hygiene.text.healthRadar}>
      {header}
      <div className="radar-section-body">
      <div className="radar-section-head"><div><h2>{title}</h2><span className="radar-count">{report.state !== 'ready' ? t.hygiene.dynamic.current(count) : count}</span></div>
        <div className="radar-toolbar">{filters}<Pager {...list} label={t.hygiene.text.cluePages} link={page => radarHref(current, { page })} /></div></div>
      {note && <p className="radar-note">{note}</p>}
      {report.state === 'ready' && visuals?.({ ...current, selected })}
      <div ref={listContent}>
      {!list.items.length ? <Empty title={report.state === 'ready' ? empty : t.hygiene.text.noSectionResults}>
        {report.state === 'error' ? t.hygiene.text.healthStopped : report.state !== 'ready' ? t.hygiene.text.healthRunning : undefined}
      </Empty> : <SlidingSelection className="radar-table" data-radar-list={route.section} options=".select-row">
        <div className="radar-grid radar-columns" aria-hidden="true"><span>{t.hygiene.text.order}</span>{columns.map(col => <span key={col}>{col}</span>)}<span /></div>
        <ol start={list.start + 1} aria-label={title}>
          {list.items.map((item, i) => {
            const key = identify(item);
            return <li key={key}><a className="radar-grid radar-row select-row" href={radarHref(current, { selected: key })} aria-current={key === selected ? 'true' : undefined}
              data-file-path={file ? key : undefined} data-folder-path={folder ? key : undefined}
              aria-controls="radar-inspector" data-radar-row={key}>
              <span className="radar-number" aria-hidden="true">{String(list.start + i + 1).padStart(2, '0')}</span>{row(item)}<ChevronRight className="radar-chevron" size={16} aria-hidden="true" />
            </a></li>;
          })}
        </ol>
      </SlidingSelection>}
      </div>
      </div>
    </section>
    <Panel label={t.hygiene.text.checkDetails} className="radar-panel">
      <div id="radar-inspector" data-radar-inspect={selected ?? ''} ref={panelTop} tabIndex={-1}
        data-file-path={file ? selected ?? undefined : undefined} data-folder-path={folder ? selected ?? undefined : undefined}>
        {list.selection !== undefined ? detail(list.selection, { ...current, selected }, position) : <>
          <PanelHeading kicker={t.hygiene.text.projectHealth}>{t.hygiene.text.checkDetails}</PanelHeading>
          {route.selected && <Empty title={t.hygiene.text.missingClue}><code>{route.selected}</code><br />
            <a className="arrow-link" href={radarHref(current, { selected: null })}>{t.hygiene.text.backToList}</a></Empty>}
        </>}
      </div>
    </Panel>
  </>;
}
