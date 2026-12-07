
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compare, force, gray, prompt } from '../src/versioncheck.mjs';

test('相同为零', () => {
  assert.equal(compare('1.2', '1.2'), 0);
});
test('低位小为负', () => {
  assert.equal(compare('1.2', '1.10'), -1);
});
test('高位大为正', () => {
  assert.equal(compare('2', '1.9'), 1);
});
test('缺位补零', () => {
  assert.equal(compare('1', '1.0'), 0);
});
test('低于最低版本强更', () => {
  assert.equal(force('1.0', '1.5').force, true);
});
test('达到最低不强更', () => {
  assert.equal(force('1.5', '1.5').force, false);
});
test('灰度全覆盖都进', () => {
  assert.equal(gray('dev', 100).in, true);
});
test('灰度零都不进', () => {
  assert.equal(gray('dev', 0).in, false);
});
test('灰度结果稳定', () => {
  assert.equal(gray('dev', 50).in, gray('dev', 50).in);
});
test('从没提示过要提示', () => {
  assert.equal(prompt(null, 0).show, true);
});
test('刚提示过不再提示', () => {
  assert.equal(prompt(0, 1000).show, false);
});
test('超过间隔再提示', () => {
  assert.equal(prompt(0, 90000000).show, true);
});
