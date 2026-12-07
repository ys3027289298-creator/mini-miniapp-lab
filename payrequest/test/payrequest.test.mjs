
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { verify, toYuan, duplicated, onCallback } from '../src/payrequest.mjs';

test('参数齐全通过', () => {
  assert.equal(verify({ orderId: 'o', cents: 100 }).ok, true);
});
test('缺订单号被指出', () => {
  assert.deepEqual(verify({ cents: 100 }).errs, ['orderId']);
});
test('金额非整数被指出', () => {
  assert.deepEqual(verify({ orderId: 'o', cents: 1.5 }).errs, ['cents']);
});
test('金额为零被指出', () => {
  assert.deepEqual(verify({ orderId: 'o', cents: 0 }).errs, ['cents']);
});
test('分转元', () => {
  assert.equal(toYuan(1999).yuan, 19.99);
});
test('重复支付被识别', () => {
  assert.equal(duplicated(['o1'], 'o1').duplicated, true);
});
test('未支付过不算重复', () => {
  assert.equal(duplicated([], 'o1').duplicated, false);
});
test('已支付回调被忽略', () => {
  assert.equal(onCallback({ status: 'paid' }, {}).ignored, true);
});
test('成功回调改状态', () => {
  assert.equal(onCallback({ status: 'pending' }, { success: true }).status, 'paid');
});
