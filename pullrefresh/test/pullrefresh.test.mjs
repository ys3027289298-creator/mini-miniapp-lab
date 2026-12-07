
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { trigger, damped, transition, guard } from '../src/pullrefresh.mjs';

test('超过阈值触发', () => {
  assert.equal(trigger(100).trigger, true);
});
test('未到阈值不触发', () => {
  assert.equal(trigger(10).trigger, false);
});
test('进度按比例', () => {
  assert.equal(trigger(30, { threshold: 60 }).progress, 0.5);
});
test('进度不超过一', () => {
  assert.equal(trigger(999).progress, 1);
});
test('阻尼打折', () => {
  assert.equal(damped(100, { factor: 0.5 }), 50);
});
test('阻尼不为负', () => {
  assert.equal(damped(-10), 0);
});
test('拉到位可刷新', () => {
  assert.equal(transition('ready', 'refreshing').ok, true);
});
test('空闲不能直接刷新', () => {
  assert.equal(transition('idle', 'refreshing').ok, false);
});
test('超时结束', () => {
  assert.equal(guard(9999).stop, true);
});
test('未超时不结束', () => {
  assert.equal(guard(100).stop, false);
});
