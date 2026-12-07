
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { timeout, retryable, pool, message } from '../src/cloudcall.mjs';

test('超时受上限约束', () => {
  assert.equal(timeout(99999), 10000);
});
test('小于上限原样返回', () => {
  assert.equal(timeout(100), 100);
});
test('超时可重试', () => {
  assert.equal(retryable({ type: 'timeout' }).retry, true);
});
test('业务错误不重试', () => {
  assert.equal(retryable({ type: 'invalid' }).retry, false);
});
test('按并发数分批', () => {
  assert.equal(pool(new Array(12), { limit: 5 }).batches, 3);
});
test('已知错误码有文案', () => {
  assert.equal(message('40001').text, '登录已失效');
});
test('未知错误码有兜底', () => {
  assert.equal(message('999').text, '未知错误');
});
