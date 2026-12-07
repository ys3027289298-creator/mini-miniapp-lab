
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { session, shouldRenew, bind } from '../src/wxauth.mjs';

test('有 code 能换会话', () => {
  assert.equal(session('c1', 0).ok, true);
});
test('无 code 被拒', () => {
  assert.equal(session('', 0).reason, 'no_code');
});
test('会话带过期时间', () => {
  assert.equal(session('c1', 0, { ttlMs: 1000 }).expiresAt, 1000);
});
test('临近过期要续', () => {
  assert.equal(shouldRenew({ expiresAt: 1000 }, 900).renew, true);
});
test('刚登录不续', () => {
  assert.equal(shouldRenew({ expiresAt: 999999 }, 0).renew, false);
});
test('已过期不续', () => {
  assert.equal(shouldRenew({ expiresAt: 100 }, 500).renew, false);
});
test('换设备旧会话失效', () => {
  const r = bind([{ openid: 'o', deviceId: 'd1' }], 'o', 'd2');
  assert.deepEqual(r.revoked, ['d1']);
});
test('同设备不失效', () => {
  assert.equal(bind([{ openid: 'o', deviceId: 'd1' }], 'o', 'd1').revoked.length, 0);
});
