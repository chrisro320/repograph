import { isGlobCall } from './boundary.js';

const message = 'HTTP requests and endpoint URLs belong in api/.';
const globals = ['fetch', 'XMLHttpRequest', 'EventSource', 'WebSocket'];
export const networkRules = {
  'repograph/endpoint': 'error',
  'no-restricted-globals': ['error', ...globals.map(name => ({ name, message }))],
  'no-restricted-properties': ['error', ...['globalThis', 'self', 'window'].flatMap(object =>
    globals.map(property => ({ object, property, message }))), { object: 'navigator', property: 'sendBeacon', message }],
};

const endpoint = /^(?:(?:https?:)?\/\/[^/?#\s]+\/|\/|(?:\.{1,2}\/)+)?api(?:[/?#]|$)/i;
const isEndpoint = value => typeof value === 'string' && endpoint.test(value.trim());
const absoluteUrl = /^(?:https?:\/\/|\/)/i;

export const endpointRule = { meta: { type: 'problem', schema: [] }, create(context) {
  const report = node => context.report({ node, message });
  if (context.filename.endsWith('.css')) return {
    'Url, Atrule[name=/^import$/i] > AtrulePrelude > String, Function[name=/^(?:-webkit-)?image-set$/i] > String'(node) {
      if (!isEndpoint(node.value)) return;
      const prelude = context.sourceCode.getParent(node);
      if (prelude?.type !== 'AtrulePrelude' || context.sourceCode.getParent(prelude)?.name?.toLowerCase() !== 'import' || absoluteUrl.test(node.value)) report(node);
    },
    // Custom properties are unparsed CSS token streams, not Url nodes.
    Raw(node) {
      for (const match of node.value.matchAll(/\burl\(\s*['"]?([^'"\s)]+)/gi)) if (isEndpoint(match[1])) { report(node); break; }
    },
  };
  function check(node, isUrl) {
    if (!isUrl) return;
    const parent = node.parent;
    const source = node.type === 'TemplateLiteral' ? node.quasis[0].value.cooked : node.value;
    const argument = parent?.type === 'ArrayExpression' ? parent : node;
    const moduleSpecifier = parent?.source === node || parent?.type === 'TSExternalModuleReference' ||
      parent?.type === 'CallExpression' && parent.callee.name === 'require' ||
      isGlobCall(argument.parent) && argument.parent.arguments[0] === argument;
    // Relative/bare module IDs like '../api' or an 'api/hooks' alias are not HTTP requests.
    if (moduleSpecifier && !absoluteUrl.test(source)) return;
    report(node);
  }
  return {
    Literal(node) { check(node, isEndpoint(node.value)); },
    TemplateLiteral(node) {
      // Interpolations can be a whole origin/base, the hostname within an origin, or path parameters.
      const parts = node.quasis.map(q => q.value.cooked ?? q.value.raw);
      check(node, isEndpoint(parts.join('')) || isEndpoint(parts.join('x')));
    },
  };
} };
