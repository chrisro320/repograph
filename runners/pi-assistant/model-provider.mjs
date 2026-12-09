import { readFileSync } from 'node:fs';

export default function modelProvider(pi) {
  const sourceFile = process.env.REPOGRAPH_PI_MODEL_FILE;
  const model = process.env.REPOGRAPH_PI_MODEL_ID;
  if (!sourceFile || !model) return;
  const source = JSON.parse(readFileSync(sourceFile, 'utf8'));
  const thinking = process.env.REPOGRAPH_PI_THINKING || process.env.PI_ASSISTANT_THINKING;
  pi.registerProvider(`repograph-${source.id}`, {
    baseUrl: source.base,
    apiKey: '$REPOGRAPH_ASSISTANT_KEY',
    api: 'openai-completions',
    models: [{
      id: model,
      name: model,
      reasoning: Boolean(thinking && thinking !== 'off'),
      input: ['text'],
      contextWindow: 128000,
      maxTokens: 4096,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    }],
  });
}
