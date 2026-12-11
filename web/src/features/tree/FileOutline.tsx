import { useMemo } from 'react';
import type { ExtractSymbol, FileExtracts } from '@contract';
import { t } from '../../i18n';

export function FileOutline({ extracts, line, lineHref, onCurrentLine }: {
  extracts: FileExtracts | null; line: number | null; lineHref: (line: number) => string | null; onCurrentLine: () => void;
}) {
  const symbols = useMemo(() => {
    const unique = new Map<string, ExtractSymbol>();
    for (const { symbols } of extracts?.contributions ?? []) {
      for (const symbol of symbols) unique.set(JSON.stringify([symbol.name, symbol.line, symbol.scope, symbol.kind]), symbol);
    }
    return [...unique].sort(([, a], [, b]) => (a.line ?? Infinity) - (b.line ?? Infinity));
  }, [extracts]);
  if (!symbols.length) return null;
  return <nav className="file-outline" aria-label={t.tree.declarationsNav}>
    <div className="file-outline-heading"><h3>{t.tree.declarations}</h3><small>{t.tree.symbolCount(symbols.length)}</small></div>
    <ol>{symbols.map(([key, symbol]) => {
      const target = symbol.line !== null ? lineHref(symbol.line) : null;
      const label = <><code>{symbol.name}</code><span>{[symbol.scope, symbol.kind, symbol.line === null ? null : t.tree.line(symbol.line)].filter(Boolean).join(' · ')}</span></>;
      return <li key={key}>{target ? <a className="select-row" href={target} aria-current={line === symbol.line ? 'location' : undefined} onClick={event => {
        if (line === symbol.line && event.button === 0 && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
          event.preventDefault();
          onCurrentLine();
        }
      }}>{label}</a>
        : <span className="file-outline-symbol">{label}</span>}</li>;
    })}</ol>
  </nav>;
}
