import { useSyncExternalStore } from 'react';
import type { Meta } from '@contract';
import { Basket } from './Basket';
import { cleanupLock, cleanupTab } from './model';
import { sessionFor } from './session';
import { Trash } from './Trash';
import './cleanup.css';

export default function Cleanup({ meta, params }: { meta: Meta; params: URLSearchParams }) {
  const session = sessionFor(meta.repo_root);
  const state = useSyncExternalStore(session.subscribe, session.getSnapshot);
  const lock = cleanupLock(meta);
  const room = { session, state, generation: meta.scan.version, lock };
  return cleanupTab(params) === 'trash' ? <Trash key={meta.repo_root} {...room} batchId={params.get('batch')} />
    : <Basket key={meta.repo_root} {...room} />;
}
