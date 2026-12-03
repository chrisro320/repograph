import path from 'node:path';
import { globSync } from 'tinyglobby';

const imports = {
  app: ['app', 'routes', 'api', 'design', 'shared', 'features'],
  routes: ['routes'],
  api: ['api'],
  design: ['design'],
  shared: ['shared', 'api', 'design', 'routes'],
  features: ['shared', 'api', 'design', 'routes'],
};
const publicApi = /^(?:index|hooks)(?:\.[cm]?[jt]sx?)?$/;
const within = (directory, file) => file === directory || file.startsWith(directory + path.sep);
const literal = node => node?.type === 'TemplateLiteral' && !node.expressions.length ? node.quasis[0].value.cooked : node?.value;
// With verbatimModuleSyntax, `import { type T }` emits a side-effectful `import {}`.
const isTypeOnly = node => node.importKind === 'type' || node.exportKind === 'type';

export function isGlobCall(node) {
  const callee = node?.callee;
  return node?.type === 'CallExpression' && callee.type === 'MemberExpression' &&
    callee.object.type === 'MetaProperty' && callee.object.meta.name === 'import' &&
    (callee.computed ? literal(callee.property) : callee.property.name) === 'glob';
}

function inspectGlob(node, root, importer, resolve, problem) {
  const [input, options] = node.arguments;
  const patterns = input?.type === 'ArrayExpression' ? input.elements.map(literal) : [literal(input)];
  let base = path.dirname(importer), exhaustive = false;
  if (options && options.type !== 'ObjectExpression') return 'Glob options must be a static object.';
  for (const prop of options?.properties ?? []) {
    const key = !prop.computed && prop.key?.type === 'Identifier' ? prop.key.name : literal(prop.key);
    if (typeof key !== 'string') return 'Glob options must use static keys.';
    if (key === 'base') {
      const value = literal(prop.value);
      if (typeof value !== 'string' || !/^(?:\/|\.{1,2}\/)/.test(value)) return 'Glob base must be a root-relative or relative literal.';
      base = value.startsWith('/') ? path.resolve(root, `.${value}`) : path.resolve(path.dirname(importer), value);
    } else if (key === 'exhaustive') {
      exhaustive = literal(prop.value);
      if (typeof exhaustive !== 'boolean') return 'Glob exhaustive must be a boolean literal.';
    }
  }
  const resolved = [];
  for (const pattern of patterns) {
    if (typeof pattern !== 'string') return 'Glob patterns must be string literals.';
    const negative = pattern.startsWith('!');
    const source = negative ? pattern.slice(1) : pattern;
    if (negative && source.startsWith('**')) { resolved.push(pattern); continue; }
    const dest = resolve(source, importer, { glob: true, base });
    if (dest === null) continue; // An installed dependency is not a project layer.
    if (typeof dest !== 'string') return `Cannot resolve glob ${source} to a project path.`;
    // Never walk an ancestor (or the host filesystem) to find out whether an import is legal.
    if (!negative && !within(root, dest)) return problem(dest) ?? 'Globs must stay inside the web project.';
    resolved.push(negative ? `!${dest}` : dest);
  }
  // Check Vite's actual imported files, after exclusions; a shared wildcard prefix isn't a layer.
  for (const file of globSync(resolved, { cwd: root, absolute: true, expandDirectories: false, dot: exhaustive,
    ignore: exhaustive ? [] : ['**/node_modules/**'] })) {
    if (file === importer) continue;
    const error = problem(file);
    if (error) return error;
  }
}

export function boundaryRule(root, resolve) {
  const src = path.join(root, 'src'), mock = path.join(root, 'mock');
  const contract = path.resolve(root, '../contract/api.ts');
  return { meta: { type: 'problem', schema: [] }, create(context) {
    const importer = context.filename;
    const [layer, feature] = path.relative(src, importer).split(path.sep);
    const css = importer.endsWith('.css');
    function problem(file, typeOnly = false) {
      if (file === contract || `${file}.ts` === contract) return typeOnly ? null : 'The @contract entry is type-only; use import type, export type, or a TS import() type.';
      if (within(path.join(root, 'node_modules'), file) || layer === 'api' && within(mock, file)) return null;
      const relative = path.relative(src, file);
      const [next, target, ...rest] = relative.split(path.sep);
      if (next === 'api' && layer !== 'api' && target && (!publicApi.test(target) || rest.length)) {
        return `Use the public api/index or api/hooks, not ${relative}.`;
      }
      if (Object.hasOwn(imports, layer) && imports[layer].includes(next) || layer === 'features' && next === 'features' && feature === target) return null;
      return `Forbidden ${layer === 'features' ? `features/${feature}` : layer} → ${relative}.`;
    }
    function inspect(node, source, typeOnly = false) {
      const dest = typeof source === 'string' ? resolve(source, importer, { css, typeOnly }) : undefined;
      const message = dest === undefined ? `Unresolved import: ${source ?? 'a literal destination is required'}.` : dest && problem(dest, typeOnly);
      if (message) context.report({ node, message });
    }
    if (css) return {
      'Atrule[name=/^import$/i]'(node) {
        const target = node.prelude?.children?.[0];
        inspect(target ?? node, target?.value);
      },
    };
    const declaration = node => { if (node.source) inspect(node.source, node.source.value, isTypeOnly(node)); };
    return {
      ImportDeclaration: declaration, ExportNamedDeclaration: declaration, ExportAllDeclaration: declaration,
      ImportExpression(node) { inspect(node, literal(node.source)); },
      TSImportType(node) { inspect(node.source, node.source.value, true); },
      TSExternalModuleReference(node) { inspect(node, literal(node.expression), node.parent.importKind === 'type'); },
      CallExpression(node) {
        const { callee } = node;
        if (callee.type === 'Identifier' && callee.name === 'require') inspect(node, literal(node.arguments[0]));
        if (isGlobCall(node)) {
          const message = inspectGlob(node, root, importer, resolve, problem);
          if (message) context.report({ node, message });
        }
      },
    };
  } };
}
