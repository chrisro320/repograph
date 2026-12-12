import type { GitLog } from '@contract';
import { advanceGitLanes } from '../../api';

const colors = ['var(--syntax-function)', 'var(--syntax-attribute)', 'var(--syntax-type)', 'var(--syntax-number)', 'var(--syntax-keyword)'];
const color = (lane: number) => colors[lane % colors.length];
const x = (lane: number) => 10 + lane * 15;

export function commitGraph({ lanes, commits }: GitLog) {
  if (!lanes) return null;
  const active = [...lanes];
  let columns = active.length;
  const rows = commits.map(commit => {
    const row = advanceGitLanes(active, commit);
    columns = Math.max(columns, active.length, row.lane + 1);
    return row;
  });
  const width = x(columns - 1) + 10;
  return rows.map(({ lane, incoming, through, parents }) => {
    const cx = x(lane);
    return <span className="git-lanes" style={{ width }} data-git-lane={lane} aria-hidden="true">
      <svg width={width} height="100%" fill="none" strokeWidth={2}>
        {through.map(i => <line key={i} x1={x(i)} x2={x(i)} y1="0" y2="100%" stroke={color(i)} />)}
        {incoming && <line x1={cx} x2={cx} y1="0" y2="50%" stroke={color(lane)} />}
        <svg viewBox={`0 0 ${width} 64`} preserveAspectRatio="none" width="100%" height="100%">
          {parents.map((to, index) => <path key={index} data-git-parent-lane={to} stroke={color(through.includes(to) ? lane : to)}
            vectorEffect="non-scaling-stroke" d={`M${cx} 32 C${cx} 48 ${x(to)} 48 ${x(to)} 64`} />)}
        </svg>
        <circle cx={cx} cy="50%" r={parents.length > 1 ? 5 : 4} stroke={color(lane)} fill={parents.length > 1 ? 'var(--paper)' : color(lane)} />
        {parents.length > 1 && <circle cx={cx} cy="50%" r={2} fill={color(lane)} />}
      </svg>
    </span>;
  });
}
