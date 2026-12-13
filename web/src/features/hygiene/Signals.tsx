import { ChevronDown, CircleAlert, File, FileCheck2, FileClock, FileMinus2, Files, FileStack, Folder, FolderSymlink, HardDrive, HardDriveDownload, Images, Layers, Link2, Unlink2 } from 'lucide-react';
import type { Hygiene } from '@contract';
import { t } from '../../i18n';
import { bytes, number } from '../../shared/format';

const icons = {
  groups: Layers, copies: FileStack, reclaim: HardDriveDownload, space: HardDrive, file: File, directory: Folder,
  broken: Unlink2, files: Files, findings: CircleAlert, assets: Images, analysed: FileCheck2, skipped: FileMinus2,
  direct: Link2, indirect: FolderSymlink, process: FileClock,
};

export interface Measure { kind: keyof typeof icons; value: number; label: string }

export function Mark({ kind, value, label }: Measure) {
  const Icon = icons[kind];
  const size = kind === 'space' || kind === 'reclaim' || kind === 'file';
  return <span className="signal-mark" data-measure={kind} data-zero={value === 0 || undefined} role="img" aria-label={label}
    title={size ? t.hygiene.dynamic.bytes(value) : undefined}>
    <Icon size={20} aria-hidden="true" /><b aria-hidden="true">{kind === 'reclaim' && value > 0 && '≤\u2009'}{size ? bytes(value) : number.format(value)}</b>
  </span>;
}

export function Measures({ items, partial }: { items: Measure[]; partial: boolean }) {
  return <div className="signal-measures" data-pending={partial || undefined}>
    {items.map(item => <Mark key={item.kind} {...item} label={partial ? t.hygiene.dynamic.current(item.label) : item.label} />)}
  </div>;
}

const scopeReasons = { extension: t.hygiene.text.extensionUnset, too_large: t.hygiene.text.tooLarge } as const;
const total = (rows: { files: number }[]) => rows.reduce((sum, row) => sum + row.files, 0);

export function Coverage({ analysed, skipped }: Hygiene['ref_scope']) {
  const read = total(analysed), missed = total(skipped), all = read + missed;
  if (!all) return null;
  const share = 100 * read / all;
  const { dynamic: text } = t.hygiene;
  const covered = text.analyzed(text.shortFiles(read)), omitted = text.skipped(text.shortFiles(missed));
  const rowsByStatus: Array<Array<{ ext: string; files: number; reason?: keyof typeof scopeReasons }>> = [analysed, skipped];
  return <details className="radar-coverage">
    <summary aria-label={`${covered} · ${omitted}`}>
      <Mark kind="analysed" value={read} label={covered} />
      <span className="signal-bar" aria-hidden="true"><i style={{ width: `${share}%` }} /></span>
      <Mark kind="skipped" value={missed} label={omitted} />
      <ChevronDown size={16} className="signal-chevron" aria-hidden="true" />
    </summary>
    <div className="signal-breakdown">
      {rowsByStatus.map((rows, i) => rows.length > 0 && <ul key={i} aria-label={i ? omitted : covered}>
        {rows.map((row, j) => <li key={j}>
          {'reason' in row ? <FileMinus2 size={16} aria-hidden="true" /> : <FileCheck2 size={16} aria-hidden="true" />}
          <code>{row.ext || t.hygiene.text.noExtension}</code><b>{number.format(row.files)}</b>
          {row.reason && <span>{scopeReasons[row.reason]}</span>}
        </li>)}
      </ul>)}
    </div>
  </details>;
}
