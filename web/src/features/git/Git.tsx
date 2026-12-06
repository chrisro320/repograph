import { useLayoutEffect, useRef } from 'react';
import type { Meta } from '@contract';
import { switchIn } from '../../design/motion';
import { PageHeading } from '../../design/ui';
import { parseHash } from '../../routes';
import { useHoverIntent } from '../../shared/hoverIntent';
import { prepareGit } from './gitPreparation';
import { Unavailable } from './GitState';
import { readGitLocation } from './gitRoutes';
import { History } from './History';
import { Revision } from './Revision';
import './git.css';
import './comparison.css';

const hoverSignal = new AbortController().signal;

export default function Git({ params, meta }: { params: URLSearchParams; meta: Meta }) {
  useHoverIntent('a[data-git="commit"][data-sha]', element => {
    const { params } = parseHash(element.getAttribute('href')!);
    void prepareGit(params, meta.repo_root, hoverSignal);
  });
  const route = readGitLocation(params);
  const content = useRef<HTMLDivElement>(null);
  const comparing = !!route.rev;
  const previous = useRef(comparing);
  useLayoutEffect(() => {
    if (previous.current === comparing) return;
    previous.current = comparing;
    for (const element of content.current?.querySelectorAll<HTMLElement>(':scope > .work-main, :scope > .git-panel > .panel-content') ?? []) switchIn(element, comparing ? 1 : -1);
  }, [comparing]);
  if (!meta.git_available) return <section className="work-main git-view" id="git-start">
    <PageHeading name="版本索引" title="Git 變更" /><Unavailable /></section>;
  return <div ref={content} className="git-screen">{route.rev ? <Revision route={route} /> : <History skip={route.skip} />}</div>;
}
