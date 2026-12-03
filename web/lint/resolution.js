import { existsSync } from 'node:fs';
import { createRequire, isBuiltin } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { loadConfigFromFile } from 'vite';

// Vite aliases match the first entry; TS paths prefer an exact key, then the longest prefix.
function viteAliases(alias = {}) {
  return Array.isArray(alias) ? alias : Object.entries(alias).map(([find, replacement]) => ({ find, replacement }));
}

function pathMappings(options, root) {
  const base = options.baseUrl ?? options.pathsBasePath ?? root;
  const mappings = Object.entries(options.paths ?? {}).map(([key, paths]) => {
    const [prefix, suffix] = key.split('*');
    return { prefix, suffix, paths };
  }).sort((a, b) => Number(a.suffix !== undefined) - Number(b.suffix !== undefined) || b.prefix.length - a.prefix.length);
  return id => {
    for (const { prefix, suffix, paths } of mappings) {
      if (suffix === undefined ? id !== prefix : !id.startsWith(prefix) || !id.endsWith(suffix) || id.length < prefix.length + suffix.length) continue;
      const star = suffix === undefined ? '' : id.slice(prefix.length, id.length - suffix.length);
      return paths.map(target => path.resolve(base, target.replace('*', () => star)));
    }
    return [];
  };
}

function installedPackage(id, importer) {
  if (isBuiltin(id)) return true;
  const name = /^(?:@[^/]+\/[^/]+|[^@./#][^/]*)/.exec(id)?.[0];
  if (!name || id.split('/').includes('..')) return false;
  // Some packages export only browser/import conditions, or styles/fonts instead of JS.
  return createRequire(importer).resolve.paths(name)?.some(dir => existsSync(path.join(dir, name, 'package.json')));
}

export async function projectResolver(root) {
  const vite = await loadConfigFromFile({ command: 'serve', mode: 'development' }, undefined, root, 'silent', undefined, 'runner');
  const aliases = viteAliases(vite?.config.resolve?.alias);
  const parsed = ts.getParsedCommandLineOfConfigFile(path.join(root, 'tsconfig.json'), {}, {
    ...ts.sys, onUnRecoverableConfigFileDiagnostic(error) { throw new Error(ts.flattenDiagnosticMessageText(error.messageText, '\n')); },
  });
  const options = parsed.options;
  const cache = ts.createModuleResolutionCache(root, file => file, options);
  const mappedPaths = pathMappings(options, root);

  // null = external; undefined = unresolved, NOT external. Absolute paths go to the layer policy.
  return function resolve(source, importer, { css = false, glob = false, typeOnly = false, base = path.dirname(importer) } = {}) {
    // Vite suffixes (?raw, ?url, #fragment) are not part of the filename. '?' in a glob is a wildcard.
    let id = glob ? source : source.replace(/\?.*|(?<=.)#.*$/s, '');
    if (!id || id.includes('\0')) return undefined;
    for (const { find, replacement, customResolver } of aliases) {
      if (!(typeof find === 'string' ? id === find || id.startsWith(`${find}/`) : find.test(id))) continue;
      // A purely erased edge follows TS's destination, not a different runtime implementation.
      if (typeOnly) {
        const module = ts.resolveModuleName(id, importer, options, ts.sys, cache).resolvedModule;
        if (module && !module.isExternalLibraryImport) return module.resolvedFileName;
      }
      if (customResolver) return undefined; // Don't approve a destination chosen by arbitrary plugin code.
      id = id.replace(find, replacement);
      if (path.isAbsolute(id)) return path.normalize(id);
      break;
    }
    if (/^(?:https?:|data:|blob:|\/\/)/i.test(id)) return null;
    if (id.startsWith('file:')) return fileURLToPath(id);
    if (id.startsWith('/@fs/')) return path.resolve('/', id.slice(5));
    if (id.startsWith('/')) return path.resolve(root, `.${id}`);
    if (/^\.{1,2}(?:\/|$)/.test(id)) return path.resolve(base, id);
    if (glob && id.startsWith('**')) return path.resolve(root, id);
    if (css && existsSync(path.resolve(base, id))) return path.resolve(base, id);

    const candidates = mappedPaths(id);
    if (!glob) {
      // TS resolves extensionless modules, baseUrl, package imports/exports and paths fallbacks.
      const module = ts.resolveModuleName(id, importer, options, ts.sys, cache).resolvedModule;
      if (module && !module.isExternalLibraryImport) return module.resolvedFileName;
      const asset = candidates.find(candidate => existsSync(candidate));
      if (asset) return asset; // CSS and media don't need a TS declaration.
      if (module) return null;
    }
    if (candidates.length) return candidates.length === 1 ? candidates[0] : undefined;
    return installedPackage(id, importer) ? null : undefined;
  };
}
