
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { permission, accuracy, timeout, fresh } from '../src/location.mjs';

test('拒绝就不可用', () => {
  assert.equal(permission('denied', 'coarse').reason, 'denied');
});
test('粗定位不能给精确', () => {
  assert.equal(permission('granted', 'precise').ok, true);
});
test('未授权要精确被拒', () => {
  assert.equal(permission('prompt', 'precise').reason, 'coarse_only');
});
test('精度达标', () => {
  assert.equal(accuracy(50).ok, true);
});
test('精度不达标', () => {
  assert.equal(accuracy(500).ok, false);
});
test('自定义需求', () => {
  assert.equal(accuracy(80, 50).ok, false);
});
test('超时前等待', () => {
  assert.equal(timeout(0, 50, 100, null).status, 'waiting');
});
test('超时后降级', () => {
  assert.equal(timeout(0, 200, 100, { x: 1 }).status, 'fallback');
});
test('降级带回上次位置', () => {
  assert.deepEqual(timeout(0, 200, 100, { x: 1 }).at, { x: 1 });
});
test('缓存新鲜', () => {
  assert.equal(fresh({ at: 0 }, 1000, 5000).fresh, true);
});
test('缓存过期', () => {
  assert.equal(fresh({ at: 0 }, 9000, 5000).fresh, false);
});
test('没有缓存不新鲜', () => {
  assert.equal(fresh(null, 1000).fresh, false);
});
