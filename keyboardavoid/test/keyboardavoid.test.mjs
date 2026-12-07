
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { offset, scrollTo, shouldDismiss, safeInset } from '../src/keyboardavoid.mjs';

test('键盘弹出产生偏移', () => {
  assert.equal(offset(500, { height: 800 }).offset, 300);
});
test('键盘没弹出无偏移', () => {
  assert.equal(offset(null, { height: 800 }).offset, 0);
});
test('输入框被挡住要滚动', () => {
  assert.ok(scrollTo({ y: 700, height: 50 }, 500).scroll > 0);
});
test('输入框可见不滚动', () => {
  assert.equal(scrollTo({ y: 100, height: 50 }, 500).scroll, 0);
});
test('点空白收起', () => {
  assert.equal(shouldDismiss({ tapBlank: true }).dismiss, true);
});
test('滚动收起', () => {
  assert.equal(shouldDismiss({ scrolled: true, dy: 50 }).dismiss, true);
});
test('小幅滚动不收起', () => {
  assert.equal(shouldDismiss({ scrolled: true, dy: 2 }).dismiss, false);
});
test('安全区累加', () => {
  assert.equal(safeInset(34, { extra: 8 }).bottom, 42);
});
