/** Keep only as many trailing components as it takes to tell sibling names apart. */
export function distinctTails(parts: string[][], separator: string): string[] {
  const counts = new Map<string, number>();
  for (const name of parts) {
    let tail = '';
    for (let i = name.length - 1; i >= 0; i--) {
      tail = tail ? `${name[i]}${separator}${tail}` : name[i];
      counts.set(tail, (counts.get(tail) ?? 0) + 1);
    }
  }
  return parts.map(name => {
    let tail = '';
    for (let i = name.length - 1; i >= 0; i--) {
      tail = tail ? `${name[i]}${separator}${tail}` : name[i];
      if (counts.get(tail) === 1) break;
    }
    return tail;
  });
}
