
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canRequest, send, dedupe } from '../src/subscribe.mjs';

test('有模板可申请', () => {
  assert.equal(canRequest('t', 0).ok, true);
});
test('无模板被拒', () => {
  assert.equal(canRequest('', 0).reason, 'no_template');
});
test('超过次数被拒', () => {
  assert.equal(canRequest('t', 3, { max: 3 }).reason, 'over_limit');
});
test('剩余次数', () => {
  assert.equal(canRequest('t', 1, { max: 3 }).left, 2);
});
test('有额度能发', () => {
  assert.equal(send({ granted: 1, sent: 0 }, {}, 0).ok, true);
});
test('额度用完不能发', () => {
  assert.equal(send({ granted: 1, sent: 1 }, {}, 0).reason, 'no_quota');
});
test('过期不能发', () => {
  assert.equal(send({ granted: 1, sent: 0, expiresAt: 10 }, {}, 100).reason, 'expired');
});
test('首次弹窗', () => {
  assert.equal(dedupe([], 'k').show, true);
});
test('已弹过不再弹', () => {
  assert.equal(dedupe(['k'], 'k').show, false);
});
