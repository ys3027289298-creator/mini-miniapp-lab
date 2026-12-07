
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encodedLength, fits, link, issue, ttl, resolve, landing } from '../src/sharelink.mjs';

test('长度按编码之后算', () => {
  // “活动”两个汉字编码后占 18 个字符，是原始长度的三倍
  assert.equal(encodedLength('/p', { t: '活动' }), '/p?t='.length + 18);
});
test('原始串不超长但编码后超长也算超', () => {
  assert.equal(fits('/p', { t: '活动' }, 10), false);
});
test('编码后不超长才算放得下', () => {
  assert.equal(fits('/p', { t: 'ab' }, 10), true);
});
test('空参数不参与长度', () => {
  assert.equal(encodedLength('/p', { a: null }), 2);
});
test('链接只带短编号', () => {
  assert.equal(link('/pages/act/index', 'k7x2'), '/pages/act/index?s=k7x2');
});
test('编号入库后能取回状态', () => {
  const store = new Map();
  issue(store, 'k7x2', { act: 'spring' }, { now: 1000, ttlMs: 5000 });
  assert.deepEqual(resolve(store, 'k7x2', 4000), { ok: true, state: { act: 'spring' } });
});
test('过了有效期算失效', () => {
  const store = new Map();
  issue(store, 'k7x2', { act: 'spring' }, { now: 1000, ttlMs: 5000 });
  assert.equal(resolve(store, 'k7x2', 7000).reason, 'expired');
});
test('编号不存在也算失效', () => {
  assert.equal(resolve(new Map(), 'nope', 0).reason, 'not_found');
});
test('有效期比传播周期长', () => {
  assert.ok(ttl(7) > 7 * 24 * 3600 * 1000);
});
test('命中时落到目标页', () => {
  assert.equal(landing({ ok: true, state: { act: 'spring' } }).at, 'target');
});
test('失效时给提示而不是白屏', () => {
  const r = landing({ ok: false, reason: 'expired' });
  assert.equal(r.at, 'expired');
  assert.ok(r.message.length > 0);
});
