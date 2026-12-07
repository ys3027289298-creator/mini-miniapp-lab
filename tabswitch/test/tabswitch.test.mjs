
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { keep, restore, shouldRefresh, direction } from '../src/tabswitch.mjs';

test('同一标签不重载', () => {
  assert.equal(keep('a', 'a').reload, false);
});
test('保活时不重载', () => {
  assert.equal(keep('a', 'b', { keepAlive: true }).reload, false);
});
test('不保活时重载', () => {
  assert.equal(keep('a', 'b', { keepAlive: false }).reload, true);
});
test('恢复滚动位置', () => {
  assert.equal(restore({ a: 100 }, 'a').top, 100);
});
test('没记录回到顶部', () => {
  assert.equal(restore({}, 'a').top, 0);
});
test('标记刷新的标签才刷', () => {
  assert.equal(shouldRefresh({}, { refreshOnShow: true }).refresh, true);
});
test('普通标签不刷', () => {
  assert.equal(shouldRefresh({}).refresh, false);
});
test('向后切从右进', () => {
  assert.equal(direction(0, 1).dir, 'left');
});
test('向前切从左进', () => {
  assert.equal(direction(1, 0).dir, 'right');
});
