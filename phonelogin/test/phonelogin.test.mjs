
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mask, exchange, valid, rebind } from '../src/phonelogin.mjs';

test('中间四位打码', () => {
  assert.equal(mask('13812345678'), '138****5678');
});
test('短号原样', () => {
  assert.equal(mask('123'), '123');
});
test('首次换取成功', () => {
  assert.equal(exchange([], 'c1').ok, true);
});
test('用过的码不能再用', () => {
  assert.equal(exchange(['c1'], 'c1').reason, 'code_used');
});
test('空码被拒', () => {
  assert.equal(exchange([], '').reason, 'no_code');
});
test('有效期内可用', () => {
  assert.equal(valid(0, 1000).ok, true);
});
test('过期不可用', () => {
  assert.equal(valid(0, 999999).ok, false);
});
test('未验证不能换绑', () => {
  assert.equal(rebind('a', 'b').reason, 'not_verified');
});
test('验证后可换绑', () => {
  assert.equal(rebind('a', 'b', { verified: true }).changed, true);
});
test('同号不算换绑', () => {
  assert.equal(rebind('a', 'a').changed, false);
});
