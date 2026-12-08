import { highlightCode, loadSyntax, syntaxRuns } from './syntax';
import type { SyntaxRequest, SyntaxResult } from './syntax';

self.addEventListener('message', async ({ data }: MessageEvent<SyntaxRequest>) => {
  const { id, content, language } = data;
  if (id === undefined) {
    await loadSyntax(language).catch(() => {});
    return;
  }
  const runs = await highlightCode(content, language).then(syntaxRuns).catch(() => null);
  self.postMessage({ id, runs } satisfies SyntaxResult, runs ? { transfer: [runs.buffer] } : undefined);
});
