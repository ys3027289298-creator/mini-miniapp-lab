
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deviceId, login, renew, valid } from '../src/devicelogin.mjs';

test('设备标识稳定', () => {
  assert.equal(deviceId('a'), deviceId('a'));
});
test('不同种子不同标识', () => {
  assert.notEqual(deviceId('a'), deviceId('b'));
});
test('标识长度为八', () => {
  assert.equal(deviceId('abc').length, 8);
});
test('新登录顶掉旧会话', () => {
  assert.equal(login([{ userId: 'u', dev: 'd1' }], 'u', 'd2', 0).sessions.length, 1);
});
test('被顶掉的能列出', () => {
  assert.deepEqual(login([{ userId: 'u', dev: 'd1' }], 'u', 'd2', 0).kicked, ['d1']);
});
test('别的账号不受影响', () => {
  assert.equal(login([{ userId: 'x', dev: 'd0' }], 'u', 'd2', 0).sessions.length, 2);
});
test('续期不超过上限', () => {
  assert.equal(renew({ at: 0 }, 0, 100, 50).capped, true);
});
test('正常续期', () => {
  assert.equal(renew({ at: 0 }, 0, 10, 100).capped, false);
});
test('过期无效', () => {
  assert.equal(valid({ at: 0 }, 200, 100).reason, 'expired');
});
test('未过期有效', () => {
  assert.equal(valid({ at: 0 }, 50, 100).ok, true);
});
test('没有会话无效', () => {
  assert.equal(valid(null, 0, 100).reason, 'none');
});
