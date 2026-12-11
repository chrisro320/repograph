import { parseArgs } from 'node:util';
import { ToolError, models, publicConfig, readSettings, saveConfig, settingsPath } from './model-settings.mjs';
import { setLocale, text } from './i18n.mjs';

const description = () => ({ name: text('description'), version: '1.0', capabilities: ['settings', 'list_models', 'model_sources'] });

async function inputObject() {
  if (process.stdin.isTTY) return {};
  const chunks = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > 128 * 1024) throw new ToolError('invalid_request');
    chunks.push(chunk);
  }
  let input;
  try { input = JSON.parse(Buffer.concat(chunks).toString('utf8').trim() || '{}'); }
  catch { throw new ToolError('invalid_request'); }
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new ToolError('invalid_request');
  return input;
}

export async function toolCommand(command, args) {
  try {
    const verb = command === 'config' ? args.shift() : undefined;
    let values;
    try { ({ values } = parseArgs({ args, options: { settings: { type: 'string', default: settingsPath() } } })); }
    catch { throw new ToolError('invalid_request'); }
    const { locale, ...input } = await inputObject();
    setLocale(locale);
    const keys = Object.keys(input);
    if (command !== 'config' || verb !== 'set') {
      if (keys.length && !(command === 'models' && keys.length === 1 && keys[0] === 'source')) throw new ToolError('invalid_request');
    }
    let result;
    if (command === 'describe') result = description();
    else {
      const settings = readSettings(values.settings);
      if (command === 'config' && verb === 'get') result = publicConfig(settings);
      else if (command === 'config' && verb === 'set') result = saveConfig(settings, input);
      else if (command === 'models' && keys.length) result = await models(settings, input.source);
      else if (command === 'models') result = { models: [], catalog_status: 'complete' };
      else throw new ToolError('invalid_request');
    }
    process.stdout.write(`${JSON.stringify(result)}\n`);
  } catch (error) {
    process.stdout.write(`${JSON.stringify({ error: error instanceof ToolError ? error.message : 'invalid_config' })}\n`);
    process.exitCode = 1;
  }
}
