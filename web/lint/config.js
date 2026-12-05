import css from '@eslint/css';
import tsParser from '@typescript-eslint/parser';
import { boundaryRule } from './boundary.js';
import { commentRule } from './comments.js';
import { endpointRule, networkRules } from './network.js';
import { projectResolver } from './resolution.js';

export async function layerConfig(root) {
  const scripts = ['src/**/*.{js,jsx,mjs,cjs,ts,tsx,mts,cts}'];
  const styles = ['src/**/*.css'];
  const rules = { boundary: boundaryRule(root, await projectResolver(root)), endpoint: endpointRule, 'no-comments': commentRule };
  return [
    { ignores: ['dist/**', 'mock/**', 'node_modules/**'] },
    { files: [...scripts, ...styles], plugins: { repograph: { rules } }, rules: { 'repograph/boundary': 'error', 'repograph/no-comments': 'error' } },
    { files: scripts, languageOptions: { parser: tsParser, ecmaVersion: 'latest', sourceType: 'module', parserOptions: { ecmaFeatures: { jsx: true } } } },
    { files: scripts, ignores: ['src/api/**'], rules: networkRules },
    { files: styles, plugins: { css }, language: 'css/css', languageOptions: { tolerant: true } },
    { files: styles, ignores: ['src/api/**'], rules: { 'repograph/endpoint': 'error' } },
  ];
}
