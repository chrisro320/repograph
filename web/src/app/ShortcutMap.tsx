import { Dialog } from '../design/ui';
import { t } from '../i18n';
import type { ShortcutGroup } from '../shared/commandRegistry';

export function ShortcutMap({ open, groups, onClose }: { open: boolean; groups: readonly ShortcutGroup[]; onClose: () => void }) {
  return <Dialog title={t.app.shortcuts} open={open} onClose={onClose}>
    <div className="shortcut-map">{groups.map(group => <section key={group.title} aria-label={group.title}>
      <h3>{group.title}</h3>
      <dl>{group.shortcuts.map(shortcut => <div key={`${shortcut.keys.join()} ${shortcut.label}`}>
        <dt>{shortcut.keys.map(key => <kbd key={key}>{key}</kbd>)}</dt><dd>{shortcut.label}</dd>
      </div>)}</dl>
    </section>)}</div>
  </Dialog>;
}
