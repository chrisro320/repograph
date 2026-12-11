import { readFileSync, statSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { DEFAULT_SETTINGS, ToolError, publicConfig, readSettings, saveConfig, sourceId } from './model-settings.mjs';
import { discoverModels } from './work-models.mjs';
import { setLocale, text } from './i18n.mjs';

const description = () => ({ name: text('description'), version: '1.4', capabilities: ['settings', 'model_sources', 'list_models', 'test_connection', 'rehome', 'estimate', 'classify', 'draft_taxonomy', 'rerank'], settings_schema: { model_order: 'ordered_model_ids' } });
async function inputObject() {
  if (process.stdin.isTTY) return {};
  let bytes = 0;
  const chunks = [];
  for await (const chunk of process.stdin) {
    bytes += chunk.length;
    if (bytes > 128 * 1024) throw new ToolError('invalid_request');
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString('utf8').trim();
  try {
    const input = text ? JSON.parse(text) : {};
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error();
    return input;
  } catch { throw new ToolError('invalid_request'); }
}
export function imageUrl(file) {
  try {
    const stat = statSync(file);
    if (!stat.isFile() || stat.size > 8 * 1024 * 1024) throw new Error();
    const bytes = readFileSync(file);
    const mime = bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) ? 'image/png'
      : bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff ? 'image/jpeg'
      : bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP' ? 'image/webp' : null;
    if (!mime) throw new Error();
    return `data:${mime};base64,${bytes.toString('base64')}`;
  } catch { throw new ToolError('invalid_image'); }
}
export async function toolCommand(command, args, testConnection) {
  try {
    const verb = command === 'config' ? args.shift() : undefined;
    let values;
    try {
      ({ values } = parseArgs({ args, options: { settings: { type: 'string', default: DEFAULT_SETTINGS }, ...(command === 'test' && { image: { type: 'string' } }) } }));
    } catch { throw new ToolError('invalid_request'); }
    const { locale, ...input } = await inputObject();
    setLocale(locale);
    const oneSource = command === 'models' && Object.keys(input).length === 1 && sourceId(input.source);
    if (verb !== 'set' && Object.keys(input).length && !oneSource) throw new ToolError('invalid_request');
    let result;
    if (command === 'describe') result = description();
    else {
      const settings = readSettings(values.settings);
      if (command === 'models' && oneSource) {
        const discovery = await discoverModels(settings, undefined, input.source);
        const status = discovery.source_status?.[input.source] === 'complete' ? 'complete' : 'failed';
        result = { status, models: discovery.models.map(({ id, ...model }) => ({ ...model, id: id.slice(input.source.length + 1) })),
          ...(status === 'failed' && { error: text('modelListFailed') }) };
      }
      else if (command === 'models') result = await discoverModels(settings);
      else if (command === 'config' && verb === 'get') result = publicConfig(settings);
      else if (command === 'config' && verb === 'set') result = await saveConfig(settings, input, discoverModels);
      else if (command === 'test' && values.image) result = await testConnection(settings.active[0], values.image);
      else throw new ToolError('invalid_request');
    }
    console.log(JSON.stringify(result));
  } catch (e) {
    console.log(JSON.stringify({ error: e instanceof ToolError ? e.message : 'invalid_config' }));
    process.exitCode = 1;
  }
}
