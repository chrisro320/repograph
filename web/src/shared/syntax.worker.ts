import { highlightCode, loadSyntax, syntaxRuns } from './syntax';
import type { SyntaxRequest, SyntaxResult } from './syntax';
import { codeMarkup } from './syntaxMarkup';

self.addEventListener('message', async ({ data }: MessageEvent<SyntaxRequest>) => {
  const { id, content, language } = data;
  if (id === undefined) {
    await loadSyntax(language).catch(() => {});
    return;
  }
  const highlighted = await highlightCode(content, language).then(tree => codeMarkup(content, syntaxRuns(tree))).catch(() => null);
  self.postMessage({ id, highlighted } satisfies SyntaxResult, highlighted ? { transfer: [highlighted.runs.buffer] } : undefined);
});
