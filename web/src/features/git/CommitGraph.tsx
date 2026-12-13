import type { GitLog } from '@contract';
import { advanceGitLanes } from '../../api';

const colors = ['var(--syntax-function)', 'var(--syntax-attribute)', 'var(--syntax-type)', 'var(--syntax-number)', 'var(--syntax-keyword)'];
const color = (lane: number) => colors[lane % colors.length];
const x = (lane: number) => 8 + lane * 14;

export function commitGraph({ lanes, commits }: GitLog) {
  if (!lanes) return null;
  const active = [...lanes];
  let columns = active.length;
  const rows = commits.map(commit => {
    const row = advanceGitLanes(active, commit);
    columns = Math.max(columns, active.length, row.lane + 1);
    return row;
  });
  const width = x(Math.max(0, columns - 1)) + 8;
  return rows.map(({ lane, incoming, through, parents }) => {
    const cx = x(lane);
    const laneColor = color(lane);
    return { lane, color: laneColor, node: <span className="git-lanes" style={{ width }} data-git-lane={lane} aria-hidden="true">
      <svg width={width} height="100%" fill="none" strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round">
        {through.map(i => <line key={i} x1={x(i)} x2={x(i)} y1="0" y2="100%" stroke={color(i)} />)}
        {incoming && <line x1={cx} x2={cx} y1="0" y2="50%" stroke={laneColor} />}
        <svg viewBox={`0 0 ${width} 64`} preserveAspectRatio="none" width="100%" height="100%">
          {parents.map((to, index) => {
            const end = x(to), direction = Math.sign(end - cx), radius = Math.min(6, Math.abs(end - cx));
            const join = through.includes(to);
            const path = direction ? `M${cx} 32 H${end - direction * radius} Q${end} 32 ${end} ${32 + radius}${join ? '' : ' V64'}` : `M${cx} 32 V64`;
            return <path key={index} data-git-parent-lane={to} stroke={color(join ? lane : to)}
              vectorEffect="non-scaling-stroke" d={path} />;
          })}
        </svg>
        <circle data-git-node={parents.length > 1 ? 'merge' : 'commit'} cx={cx} cy="50%" r={parents.length > 1 ? 5 : 4}
          stroke={laneColor} fill={parents.length > 1 ? 'var(--surface-solid)' : laneColor} />
      </svg>
    </span> };
  });
}
