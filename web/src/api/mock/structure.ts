import type { StructureFile, StructureNode } from '@contract';
import { RequestError } from '../client';
import { missing, nodes, textFile } from './files';

function resolve(directory: string, value: string) {
  if (!value || /^(?:\/|[a-z]:)|[\\\0]/i.test(value)) return undefined;
  const parts = directory ? directory.split('/') : [];
  for (const part of value.split('/')) {
    if (part === '..') {
      if (!parts.length) return undefined;
      parts.pop();
    } else if (part && part !== '.') parts.push(part);
  }
  const path = parts.join('/');
  const type = nodes.get(path)?.type;
  return type && (type === 'dir' || !value.endsWith('/')) ? path : undefined;
}

export function structureFile(path: string): StructureFile {
  if (nodes.get(path)?.type !== 'file') return missing(path);
  if (!/\.(toml|json|ya?ml)$/i.test(path)) throw new RequestError(400, 'bad_request', '只有 TOML、JSON 與 YAML 檔案提供結構摘要。');
  const file = textFile(path);
  const truncated = { input: file.truncated, depth: false, nodes: false, links: false, parser: false };
  if (truncated.input) return { path, root: null, error: '檔案超過 512 KiB，無法顯示完整的結構摘要。', truncated };
  const directory = path.slice(0, Math.max(0, path.lastIndexOf('/')));
  let remaining = 2048;
  function children<T, U>(values: T[], depth: number, visit: (value: T) => U): U[] {
    if (values.length && depth === 24) {
      truncated.depth = true;
      return [];
    }
    const result: U[] = [];
    for (const value of values) {
      if (!remaining) {
        truncated.nodes = true;
        break;
      }
      result.push(visit(value));
    }
    return result;
  }
  function visit(value: unknown, depth: number): StructureNode {
    remaining--;
    if (value === null) return { kind: 'null' };
    if (typeof value === 'number') return { kind: 'number', value: String(value) };
    if (typeof value === 'boolean') return { kind: 'boolean', value };
    if (typeof value === 'string') {
      const target = resolve(directory, value) ?? resolve('', value);
      return { kind: 'string', value, paths: target === undefined ? [] : [target] };
    }
    if (Array.isArray(value)) return { kind: 'array', count: value.length, items: children(value, depth, item => visit(item, depth + 1)) };
    const fields = Object.entries(value as Record<string, unknown>);
    return { kind: 'object', count: fields.length, entries: children(fields, depth, ([key, field]) => ({ key, value: visit(field, depth + 1) })) };
  }
  let value: unknown;
  try {
    value = JSON.parse(file.content.replace(/^\ufeff/, ''));
  } catch (error) {
    const detail = error instanceof SyntaxError ? error.message : String(error);
    return { path, root: null, error: `無法解析 ${file.language.toUpperCase()}：${detail}`, truncated };
  }
  return { path, root: visit(value, 0), error: null, truncated };
}
