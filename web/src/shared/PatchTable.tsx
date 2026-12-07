import type { PatchLine } from './patch';

export function PatchTable({ rows, label }: { rows: readonly PatchLine[]; label: string }) {
  return <div className="patch-scroll" tabIndex={0} role="region" aria-label={label}>
    <table className="patch-table"><caption className="visually-hidden">統一差異、變更前與變更後的行號</caption><thead><tr><th scope="col">前</th>
      <th scope="col">後</th><th scope="col">差異內容</th></tr></thead><tbody>{rows.map((row, i) => <tr key={i} data-line={row.kind}>
        <td>{row.before}</td><td>{row.after}</td><td><code>{row.text}</code></td></tr>)}</tbody></table>
  </div>;
}
