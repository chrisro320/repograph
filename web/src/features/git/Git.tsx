import { useEffect } from 'react';
import type { Meta } from '@contract';
import { PageHeading } from '../../design/ui';
import { Unavailable } from './GitState';
import { readGitLocation } from './gitRoutes';
import { History } from './History';
import { Revision } from './Revision';
import './git.css';
import './comparison.css';

export default function Git({ params, meta }: { params: URLSearchParams; meta: Meta }) {
  const route = readGitLocation(params);
  useEffect(() => {
    document.getElementById('git-start')?.scrollIntoView({ block: 'start' });
  }, [route.rev, route.path, route.skip]);
  if (!meta.git_available) return <section className="work-main git-view" id="git-start">
    <PageHeading index="05" name="版本索引" title="Git 變更" /><Unavailable /></section>;
  return route.rev ? <Revision route={route} /> : <History skip={route.skip} />;
}
