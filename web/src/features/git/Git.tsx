import { t } from '../../i18n';
import { useLayoutEffect, useRef } from 'react';
import type { Meta } from '@contract';
import { switchIn } from '../../design/motion';
import { PageHeading } from '../../design/ui';
import { parseHash } from '../../routes';
import { useHoverIntent } from '../../shared/hoverIntent';
import { prepareGit } from './gitPreparation';
import { Unavailable } from './GitState';
import { readGitLocation } from './gitRoutes';
import { History, historyReturn } from './History';
import type { HistoryReturn } from './History';
import { Revision } from './Revision';
import './git.css';
import './comparison.css';
import '../../shared/patch.css';

const hoverSignal = new AbortController().signal;

export default function Git({ params, meta }: { params: URLSearchParams; meta: Meta }) {
  useHoverIntent('a[data-git="commit"][data-sha], a[data-git="tip"]', element => {
    const { params } = parseHash(element.getAttribute('href')!);
    void prepareGit(params, meta.repo_root, hoverSignal);
  });
  const route = readGitLocation(params);
  const content = useRef<HTMLDivElement>(null);
  const comparing = !!route.rev;
  const previous = useRef(comparing);
  const returnPoint = useRef<HistoryReturn | null>(null);
  useLayoutEffect(() => {
    if (previous.current === comparing) return;
    previous.current = comparing;
    for (const element of content.current?.querySelectorAll<HTMLElement>(':scope > .work-main, :scope > .git-panel > .panel-content') ?? []) switchIn(element);
  }, [comparing]);
  if (!meta.git_available) return <section className="work-main git-view" id="git-start">
    <PageHeading name={t.git.versionIndex} title={t.git.title} /><Unavailable /></section>;
  return <div ref={content} className="git-screen" onClickCapture={route.rev ? undefined : event => {
    returnPoint.current = historyReturn(event.target) ?? returnPoint.current;
  }}>{route.rev ? <Revision route={route} /> : <History skip={route.skip} returnPoint={returnPoint} />}</div>;
}
