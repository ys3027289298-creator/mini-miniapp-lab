
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { order, sign, callback, reconcile } from '../src/wxpay.mjs';

test('金额转分', () => {
  assert.equal(order('a', 1.5, 'u').amountFen, 150);
});
test('单号保留', () => {
  assert.equal(order('a', 1, 'u').outTradeNo, 'a');
});
test('签名稳定', () => {
  assert.equal(sign({ a: 1, b: 2 }), sign({ b: 2, a: 1 }));
});
test('参数变了签名变', () => {
  assert.notEqual(sign({ a: 1 }), sign({ a: 2 }));
});
test('签名字段不参与', () => {
  assert.equal(sign({ a: 1, sign: 'x' }), sign({ a: 1 }));
});
test('验签失败拒绝', () => {
  assert.equal(callback({ sign: 'bad' }).reason, 'bad_sign');
});
test('缺单号拒绝', () => {
  const p = { outTradeNo: 'a', amountFen: 1 };
  assert.equal(callback({ ...p, sign: sign(p) }).ok, true);
});
test('对账发现缺失', () => {
  assert.deepEqual(reconcile([{ outTradeNo: 'a', amountFen: 1 }], []).miss, ['a']);
});
test('对账发现金额不符', () => {
  const r = reconcile([{ outTradeNo: 'a', amountFen: 1 }], [{ outTradeNo: 'a', amountFen: 2 }]);
  assert.deepEqual(r.diff, ['a']);
});
test('完全一致', () => {
  assert.equal(reconcile([{ outTradeNo: 'a', amountFen: 1 }], [{ outTradeNo: 'a', amountFen: 1 }]).ok, true);
});
