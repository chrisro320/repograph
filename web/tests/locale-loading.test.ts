import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';

for (const choice of ['en', 'zh-CN', 'zh-TW']) {
  test(`only the active ${choice} catalog loads before translation reads`, () => {
    const script = `
      import assert from 'node:assert/strict';
      import { registerHooks } from 'node:module';
      const loaded = new Set();
      registerHooks({ resolve(specifier, context, next) {
        if (specifier.startsWith('./messages/')) loaded.add(specifier);
        return next(specifier, context);
      } });
      const i18n = await import('./src/i18n/index.ts');
      assert.equal(i18n.locale, process.env.REPOGRAPH_LOCALE);
      assert.equal(i18n.t, undefined);
      const first = i18n.loadActiveCatalog();
      assert.equal(i18n.loadActiveCatalog(), first);
      const messages = await first;
      assert.equal(i18n.t, messages);
      assert.equal(typeof i18n.t.app.documentTitle, 'string');
      assert.deepEqual([...loaded], ['./messages/' + process.env.REPOGRAPH_LOCALE]);
      const reasons = await i18n.loadDisputeReasons();
      assert.deepEqual([...reasons], ['No suitable category', '没有合适的类别', '沒有合適的類別']);
      assert.deepEqual([...loaded].sort(), [
        './messages/' + process.env.REPOGRAPH_LOCALE,
        './messages/en/assets',
        './messages/zh-CN/assets',
        './messages/zh-TW/assets',
      ].sort());
    `;
    const child = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script], {
      cwd: new URL('..', import.meta.url), env: { ...process.env, REPOGRAPH_LOCALE: choice }, encoding: 'utf8',
    });
    assert.equal(child.status, 0, child.stderr || child.stdout);
  });
}
