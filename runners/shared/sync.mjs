import { copyFileSync } from 'node:fs';

const source = new URL('./model-settings.mjs', import.meta.url);
for (const runner of ['decisions', 'pi-assistant']) {
  copyFileSync(source, new URL(`../${runner}/model-settings-shared.mjs`, import.meta.url));
}
