import { useSyncExternalStore } from 'react';
import type { Meta } from '@contract';
import { cleanupLock } from './model';
import { CleanupRoom } from './RoomFrame';
import { sessionFor } from './session';
import { Trash } from './Trash';
import './cleanup.css';

export default function Cleanup({ meta, params }: { meta: Meta; params: URLSearchParams }) {
  const session = sessionFor(meta.repo_root);
  const state = useSyncExternalStore(session.subscribe, session.getSnapshot);
  const lock = cleanupLock(meta);
  return <CleanupRoom key={meta.repo_root}><Trash session={session} state={state} generation={meta.scan.version} lock={lock} batchId={params.get('batch')} /></CleanupRoom>;
}
