import { AlertCircle } from 'lucide-react';
import type { ZoneRole } from '@contract';
import { errorMessage } from '../api/hooks';
import { Button, Tag } from '../design/ui';
import { roles } from './format';

export function Failure({ error, retry }: { error: unknown; retry?: () => void }) {
  return <div className="message failure" role="alert"><div><AlertCircle size={17} aria-hidden="true" /> <b>無法讀取</b></div>
    <p>{errorMessage(error)}</p>{retry && <Button onClick={retry}>重試</Button>}
  </div>;
}

const roleTones: Partial<Record<ZoneRole, string>> = { canonical: 'tag-accent', production: 'tag-good', experiment: 'tag-warm', code: 'tag-square' };
export function RoleLabel({ role }: { role: ZoneRole }) {
  return <Tag className={`role-label ${roleTones[role] ?? ''}`}>{roles[role]}</Tag>;
}
