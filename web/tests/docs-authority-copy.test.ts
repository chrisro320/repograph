import assert from 'node:assert/strict';
import test from 'node:test';
import { docs as en } from '../src/i18n/messages/en/docs';
import { docs as tw } from '../src/i18n/messages/zh-TW/docs';
import { docs as cn } from '../src/i18n/messages/zh-CN/docs';
import { overview as enOverview } from '../src/i18n/messages/en/overview';
import { overview as twOverview } from '../src/i18n/messages/zh-TW/overview';
import { overview as cnOverview } from '../src/i18n/messages/zh-CN/overview';

test('replacement copy names the document being replaced and pinning is described independently', () => {
  assert.equal(tw.makeCurrent, '指定新版…');
  assert.equal(tw.chooseReplacement('舊稿'), '選擇取代「舊稿」的文件');
  assert.equal(tw.pinCore, '釘選到總覽');
  assert.equal(tw.unpinCore, '取消總覽釘選');
  assert.equal(cn.chooseReplacement('旧稿'), '选择替代“旧稿”的文档');
  assert.match(cn.makeCurrent, /指定新版/);
  assert.match(cn.pinCore, /总览/);
  assert.equal(en.chooseReplacement('Old'), 'Choose a document that replaces “Old”');
  assert.match(en.makeCurrent, /newer version/i);
  assert.equal(en.pinCore, 'Pin to overview');
  assert.equal(en.unpinCore, 'Unpin from overview');
  for (const labels of [enOverview, twOverview, cnOverview]) {
    assert.ok(labels.keyDocArchived);
    assert.ok(labels.keyDocNewer);
    assert.ok(labels.keyDocNewerMissing);
    assert.notEqual(labels.keyDocNewer, labels.keyDocNewerMissing);
  }
});
