
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { show, current, depth, dot } from '../src/navmenu.mjs';

test('不超过上限全显示', () => {
  assert.equal(show([1, 2], 5).visible.length, 2);
});
test('超过上限进更多', () => {
  assert.equal(show([1, 2, 3], 2).more.length, 1);
});
test('默认上限五', () => {
  assert.equal(show([1, 2, 3, 4, 5, 6]).more.length, 1);
});
test('前缀命中', () => {
  assert.equal(current([{ path: '/a' }], '/a/b').path, '/a');
});
test('长前缀优先', () => {
  assert.equal(current([{ path: '/a' }, { path: '/a/b' }], '/a/b/c').path, '/a/b');
});
test('不命中为空', () => {
  assert.equal(current([{ path: '/x' }], '/a').path, null);
});
test('深度按段数', () => {
  assert.equal(depth('/a/b/c').depth, 3);
});
test('根路径深度为零', () => {
  assert.equal(depth('/').depth, 0);
});
test('零不显示红点', () => {
  assert.equal(dot(0).show, false);
});
test('正常显示数字', () => {
  assert.equal(dot(5).text, '5');
});
test('超上限只显示点', () => {
  assert.equal(dot(150).dot, true);
});
test('超上限无数字', () => {
  assert.equal(dot(150).text, '');
});
