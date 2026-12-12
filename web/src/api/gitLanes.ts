import type { GitLogEntry } from '@contract';

export function advanceGitLanes(lanes: (string | null)[], commit: Pick<GitLogEntry, 'sha' | 'parents'>) {
  function free() {
    const slot = lanes.indexOf(null);
    return slot < 0 ? lanes.length : slot;
  }
  const incoming = lanes.indexOf(commit.sha);
  const lane = incoming < 0 ? free() : incoming;
  const through = lanes.flatMap((sha, i) => sha && i !== lane ? [i] : []);
  lanes[lane] = null;
  const parents = commit.parents.map((sha, i) => {
    const existing = lanes.indexOf(sha);
    if (existing >= 0) return existing;
    const slot = i === 0 ? lane : free();
    lanes[slot] = sha;
    return slot;
  });
  while (lanes.at(-1) === null) lanes.pop();
  return { lane, incoming: incoming >= 0, through, parents };
}
