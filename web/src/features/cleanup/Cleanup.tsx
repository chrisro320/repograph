import { useSyncExternalStore } from 'react';
import type { Meta } from '@contract';
import { useMeta } from '../../api/hooks';
import { Basket } from './Basket';
import { sessionFor } from './session';
import { Trash } from './Trash';
import './cleanup.css';

export default function Cleanup({ meta, params }: { meta: Meta; params: URLSearchParams }) {
  const session = sessionFor(meta.repo_root);
  const state = useSyncExternalStore(session.subscribe, session.getSnapshot);
  const { generation } = useMeta();
  const lock = meta.read_only ? '唯讀模式：可以核對清單，不能移動、還原或永久清除檔案，也不能變更清理籃。'
    : !meta.catalog_writable ? '圖錄無法寫入，清理與回收操作已停用。請檢查圖錄目錄的權限。' : null;
  const room = { session, state, generation, lock };
  return params.get('tab') === 'trash' ? <Trash key={meta.repo_root} {...room} batchId={params.get('batch')} />
    : <Basket key={meta.repo_root} {...room} />;
}
