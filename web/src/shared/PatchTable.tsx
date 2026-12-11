import { t } from '../i18n';
import type { PatchLine } from './patch';

export function PatchTable({ rows, label }: { rows: readonly PatchLine[]; label: string }) {
  return <div className="patch-scroll" tabIndex={0} role="region" aria-label={label}>
    <table className="patch-table"><caption className="visually-hidden">{t.shared.patchTable.patchCaption}</caption><thead><tr><th scope="col">{t.shared.patchTable.before}</th>
      <th scope="col">{t.shared.patchTable.after}</th><th scope="col">{t.shared.patchTable.diffContent}</th></tr></thead><tbody>{rows.map((row, i) => <tr key={i} data-line={row.kind}>
        <td>{row.before}</td><td>{row.after}</td><td><code>{row.text}</code></td></tr>)}</tbody></table>
  </div>;
}
