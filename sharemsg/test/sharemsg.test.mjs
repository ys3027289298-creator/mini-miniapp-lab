
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build, trim, receipt, merge } from '../src/sharemsg.mjs';

test('卡片分享', () => {
  assert.equal(build('card', { title: 't' }).type, 'card');
});
test('图片分享', () => {
  assert.equal(build('image', { url: 'u' }).type, 'image');
});
test('链接没标题用路径', () => {
  assert.equal(build('link', { path: '/p' }).title, '/p');
});
test('群聊不带图片地址', () => {
  assert.equal('url' in trim({ type: 'image', url: 'u', title: 't' }, 'group'), false);
});
test('好友带图片地址', () => {
  assert.equal('url' in trim({ type: 'image', url: 'u' }, 'friend'), true);
});
test('未知渠道只留类型', () => {
  assert.deepEqual(Object.keys(trim({ type: 'a', title: 'b' }, 'zzz')), ['type']);
});
test('回执带渠道前缀', () => {
  assert.ok(receipt('friend', { path: '/p' }).key.startsWith('friend:'));
});
test('短时间内合并', () => {
  assert.equal(merge([{ key: '/p', at: 100 }], { path: '/p' }, 200).merged, true);
});
test('超过窗口不合并', () => {
  assert.equal(merge([{ key: '/p', at: 100 }], { path: '/p' }, 5000).merged, false);
});
test('不同内容不合并', () => {
  assert.equal(merge([{ key: '/a', at: 100 }], { path: '/b' }, 200).merged, false);
});
