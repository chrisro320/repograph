const cssWide = new Set(['inherit', 'initial', 'unset', 'revert']);
const radiusProperty = /^(?:border-radius|border-.+-radius)$/;
const whitespace = /\s/;

function* splitTopLevel(value, separator) {
  let start = 0;
  let depth = 0;
  let quote;
  for (let i = 0; i < value.length; i++) {
    const char = value[i];
    if (char === '\\') i++;
    else if (quote) {
      if (char === quote) quote = undefined;
    } else if (char === '"' || char === "'") quote = char;
    else if (char === '(') depth++;
    else if (char === ')') depth--;
    else if (depth === 0 && separator.test(char)) {
      yield value.slice(start, i);
      start = i + 1;
    }
  }
  yield value.slice(start);
}

function allowsRadius(value) {
  for (const part of splitTopLevel(value, whitespace)) {
    if (!part || part === '0' || part === '50%' || cssWide.has(part.toLowerCase())) continue;
    if (/^var\(--.*\)$/s.test(part)) continue;
    if (part.startsWith('calc(') && part.endsWith(')') && part.includes('var(--')) continue;
    return false;
  }
  return true;
}

function allowsShadow(value) {
  const keyword = value.toLowerCase();
  if (keyword === 'none' || cssWide.has(keyword)) return true;
  for (const part of splitTopLevel(value, /,/)) {
    const layer = part.trim();
    if (/^inset(?:\s|$)/i.test(layer) || /^0\s+0\s+0\s/.test(layer)) continue;
    if (/var\(--(?:elevation-|card-shadow|float-shadow|bevel\))/.test(layer)) continue;
    return false;
  }
  return true;
}

export const cssTokensRule = {
  meta: {
    type: 'problem',
    schema: [],
    messages: {
      zIndex: 'Use a --z-* token for z-index.',
      radius: 'Use a radius token for {{property}}.',
      shadow: 'Use an elevation token for outer box shadows.',
    },
  },
  create(context) {
    const { filename, sourceCode } = context;
    if (!filename.endsWith('.css') || /(?:^|[/\\])design[/\\]tokens\.css$/.test(filename)) return {};
    return {
      Declaration(node) {
        const property = node.property.toLowerCase();
        if (property === 'z-index') {
          const value = sourceCode.getText(node.value).trim();
          const keyword = value.toLowerCase();
          if (keyword !== 'auto' && !cssWide.has(keyword) && !value.includes('var(--z-')) {
            context.report({ node, messageId: 'zIndex' });
          }
        } else if (radiusProperty.test(property)) {
          if (!allowsRadius(sourceCode.getText(node.value).trim())) {
            context.report({ node, messageId: 'radius', data: { property } });
          }
        } else if (property === 'box-shadow' && !allowsShadow(sourceCode.getText(node.value).trim())) {
          context.report({ node, messageId: 'shadow' });
        }
      },
    };
  },
};

export const ALLOWED_ICON_SIZES = [14, 16, 20, 24, 32];
export const ALLOWED_STROKE_WIDTHS = [1.5, 2, 2.5];

function numericLiteral(attributeValue) {
  const node = attributeValue?.type === 'JSXExpressionContainer' ? attributeValue.expression : attributeValue;
  if (node?.type !== 'Literal') return;
  if (typeof node.value === 'number') return node.value;
  if (typeof node.value === 'string' && node.value.trim()) {
    const number = Number(node.value);
    if (!Number.isNaN(number)) return number;
  }
}

export const iconSizeRule = {
  meta: {
    type: 'problem',
    schema: [],
    messages: { iconValue: 'Lucide {{attribute}} must be one of {{allowed}}.' },
  },
  create(context) {
    if (!/\.[jt]sx$/.test(context.filename)) return {};
    const iconNames = new Set();
    return {
      Program(node) {
        for (const statement of node.body) {
          if (statement.type !== 'ImportDeclaration' || statement.source.value !== 'lucide-react') continue;
          for (const specifier of statement.specifiers) {
            if (specifier.type === 'ImportSpecifier') iconNames.add(specifier.local.name);
          }
        }
      },
      JSXOpeningElement(node) {
        if (node.name.type !== 'JSXIdentifier') return;
        const tag = node.name.name;
        if (!iconNames.has(tag) && !(iconNames.size && /(?:^|[a-z])Icon$/.test(tag))) return;
        for (const attribute of node.attributes) {
          if (attribute.type !== 'JSXAttribute' || attribute.name.type !== 'JSXIdentifier') continue;
          const name = attribute.name.name;
          const allowed = name === 'size' ? ALLOWED_ICON_SIZES : name === 'strokeWidth' ? ALLOWED_STROKE_WIDTHS : undefined;
          if (!allowed) continue;
          const value = numericLiteral(attribute.value);
          if (value !== undefined && !allowed.includes(value)) {
            context.report({ node: attribute, messageId: 'iconValue', data: { attribute: name, allowed: allowed.join(', ') } });
          }
        }
      },
    };
  },
};

const activeTransformProperty = /^(?:transform|scale|translate|rotate)$/;

export const noActiveTransformRule = {
  meta: {
    type: 'problem',
    schema: [],
    messages: {
      activeTransform: 'Do not use {{property}} on :active selectors; moving anchors shift Chromium popovers.',
    },
  },
  create(context) {
    const { filename, sourceCode } = context;
    if (!filename.endsWith('.css')) return {};
    const activeStack = [];
    let activeDepth = 0;
    return {
      Rule(node) {
        const prelude = node.prelude ? sourceCode.getText(node.prelude) : '';
        const isActive = /:active\b/i.test(prelude);
        activeStack.push(isActive);
        if (isActive) activeDepth++;
      },
      'Rule:exit'() {
        if (activeStack.pop()) activeDepth--;
      },
      Declaration(node) {
        if (!activeDepth) return;
        const property = node.property.toLowerCase();
        if (!activeTransformProperty.test(property)) return;
        const value = sourceCode.getText(node.value).trim().toLowerCase();
        if (value === 'none' || cssWide.has(value)) return;
        context.report({ node, messageId: 'activeTransform', data: { property } });
      },
    };
  },
};
