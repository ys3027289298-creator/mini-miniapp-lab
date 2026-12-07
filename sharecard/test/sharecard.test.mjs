
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { path, fit, cover } from '../src/sharecard.mjs';

test('拼装参数', () => {
  assert.equal(path('/p', { a: 1 }), '/p?a=1');
});
test('无参数不加问号', () => {
  assert.equal(path('/p', {}), '/p');
});
test('值被编码', () => {
  assert.ok(path('/p', { a: 'x y' }).includes('x%20y'));
});
test('空值被跳过', () => {
  assert.equal(path('/p', { a: null }), '/p');
});
test('未超长不截断', () => {
  assert.equal(fit('/p?a=1', ['a']).truncated, false);
});
test('超长时保留关键字段', () => {
  const r = fit('/p?a=1&b=' + 'x'.repeat(100), ['a'], { maxLen: 20 });
  assert.ok(r.path.includes('a=1'));
});
test('超长标记截断', () => {
  assert.equal(fit('/p?a=' + 'x'.repeat(100), ['a'], { maxLen: 20 }).truncated, true);
});
test('有图用图', () => {
  assert.equal(cover('a.png', 'b.png'), 'a.png');
});
test('无图用兜底', () => {
  assert.equal(cover('', 'b.png'), 'b.png');
});
