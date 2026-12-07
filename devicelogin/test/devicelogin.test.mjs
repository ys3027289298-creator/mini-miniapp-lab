
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DAY_MS, SESSION_TTL_MS, SESSION_MAX_LIFETIME_MS,
  deviceId, login, renew, canRenew, valid, devicesOf, rememberDevice, notify, reloginsPerYear,
} from '../src/devicelogin.mjs';

const MAX = 90 * DAY_MS; // 绝对上限示例：一个季度

test('设备标识稳定', () => {
  assert.equal(deviceId('a'), deviceId('a'));
});
test('不同种子不同标识', () => {
  assert.notEqual(deviceId('a'), deviceId('b'));
});
test('标识长度为八', () => {
  assert.equal(deviceId('abc').length, 8);
});
test('新登录顶掉旧会话', () => {
  const r = login([{ userId: 'u', dev: 'd1' }], 'u', 'd2', 0);
  assert.equal(r.sessions.length, 1);
  assert.equal(r.sessions[0].dev, 'd2');
});
test('被顶掉的能列出', () => {
  assert.deepEqual(login([{ userId: 'u', dev: 'd1' }], 'u', 'd2', 0).kicked, ['d1']);
});
test('别的账号不受影响', () => {
  assert.equal(login([{ userId: 'x', dev: 'd0' }], 'u', 'd2', 0).sessions.length, 2);
});
test('多端并存时只顶掉同一台设备的旧会话', () => {
  const r = login(
    [{ userId: 'u', dev: 'd1', at: 1 }, { userId: 'u', dev: 'd2', at: 2 }],
    'u', 'd1', 10, { multiDevice: true },
  );
  assert.deepEqual(r.sessions.map((s) => s.dev).sort(), ['d1', 'd2']);
  assert.deepEqual(r.kicked, ['d1']);
  assert.equal(r.sessions.find((s) => s.dev === 'd2').at, 2);
  assert.equal(r.sessions.find((s) => s.dev === 'd1').at, 10);
});

// 续期：从首次登录算起的绝对上限
test('续期不超过上限', () => {
  assert.equal(renew({ at: 0 }, 0, 100, 50).capped, true);
});
test('正常续期', () => {
  const r = renew({ at: 0 }, 0, 10, 100);
  assert.equal(r.capped, false);
  assert.equal(r.expireAt, 10);
});
test('无限续期也不能越过绝对上限', () => {
  // 每次续期都延长有效期，到期时间一直往前走，但封顶在首次登录 + 绝对上限
  let s = { at: 0 };
  let renewals = 0;
  for (let now = 0; now < MAX; now += 7 * DAY_MS) {
    const r = renew(s, now, SESSION_TTL_MS, MAX);
    assert.ok(r.expireAt <= MAX, `now=${now} 续期后 ${r.expireAt} 越过上限`);
    s = { ...s, expireAt: r.expireAt };
    renewals++;
  }
  assert.ok(renewals > 10);
  assert.equal(s.expireAt, MAX);
});
test('到了绝对上限不能再续', () => {
  const s = { at: 0, expireAt: MAX };
  assert.deepEqual(canRenew(s, MAX, SESSION_TTL_MS, MAX), { ok: false, reason: 'max_lifetime' });
});
test('过期会话不能再续', () => {
  const s = { at: 0, expireAt: 100 };
  assert.equal(canRenew(s, 200, SESSION_TTL_MS, MAX).reason, 'expired');
  // renew 也不能给过期会话续命
  assert.equal(renew(s, 200, SESSION_TTL_MS, MAX).expireAt, 100);
});
test('续期后到期时间要回写才生效', () => {
  // 首次登录后第 50 天续期，有效期再给两个月，续到第 110 天，被绝对上限截到第 90 天
  const s = { at: 0, expireAt: SESSION_TTL_MS };
  const r = renew(s, 50 * DAY_MS, SESSION_TTL_MS, MAX);
  assert.equal(r.expireAt, MAX);
  assert.equal(r.capped, true);
  assert.equal(valid({ ...s, expireAt: r.expireAt }, 89 * DAY_MS, SESSION_TTL_MS, MAX).ok, true);
  assert.equal(valid({ ...s, expireAt: r.expireAt }, MAX + 1, SESSION_TTL_MS, MAX).reason, 'max_lifetime');
});

// 有效：看续期后的到期时间，同时守住绝对上限
test('过期无效', () => {
  assert.deepEqual(valid({ at: 0 }, 200, 100, MAX), { ok: false, reason: 'expired' });
});
test('未过期有效', () => {
  assert.equal(valid({ at: 0 }, 50, 100, MAX).ok, true);
});
test('没有会话无效', () => {
  assert.deepEqual(valid(null, 0, 100), { ok: false, reason: 'none' });
});
test('超过绝对上限无效，即使刚续过期', () => {
  // at=0，续期把 expireAt 拖到了 200，但 200 已经越过绝对上限 150
  assert.deepEqual(valid({ at: 0, expireAt: 200 }, 160, 100, 150), { ok: false, reason: 'max_lifetime' });
});
test('旧设备换机后会话在有效期内仍有效', () => {
  // 换设备不会立刻踢掉旧会话，旧会话按自己的到期时间和绝对上限失效
  assert.equal(valid({ at: 0, expireAt: 100 }, 50, 100, MAX).ok, true);
});
test('旧会话到了绝对上限就失效', () => {
  assert.equal(valid({ at: 0, expireAt: MAX }, MAX + 1, SESSION_TTL_MS, MAX).reason, 'max_lifetime');
});

// 通知：新设备 / 异地
test('新设备同城也要提醒', () => {
  const r = notify(['d1'], 'd2', { city: 'hangzhou', homeCity: 'hangzhou' });
  assert.equal(r.notify, true);
  assert.equal(r.newDevice, true);
  assert.equal(r.remote, false);
  assert.equal(r.reason, 'new_device');
});
test('老设备异地要提醒', () => {
  const r = notify(['d1'], 'd1', { city: 'shanghai', homeCity: 'hangzhou' });
  assert.equal(r.notify, true);
  assert.equal(r.remote, true);
  assert.equal(r.reason, 'remote_location');
});
test('新设备同时异地，两个原因都记上', () => {
  const r = notify(['d1'], 'd2', { city: 'shanghai', homeCity: 'hangzhou' });
  assert.deepEqual(r.reasons, ['new_device', 'remote_location']);
});
test('老设备同城不提醒', () => {
  assert.equal(notify(['d1'], 'd1', { city: 'hangzhou', homeCity: 'hangzhou' }).notify, false);
});
test('没有任何设备记录视为首次登录不提醒', () => {
  assert.equal(notify([], 'd1').notify, false);
  assert.equal(notify([], 'd1').reason, 'first_login');
});
test('城市大小写和空白不影响判定', () => {
  assert.equal(notify(['d1'], 'd1', { city: ' Hangzhou ', homeCity: 'hangzhou' }).notify, false);
});
test('登记过的设备不再算新设备', () => {
  const known = rememberDevice(['d1'], 'd2');
  assert.deepEqual(known, ['d1', 'd2']);
  assert.deepEqual(rememberDevice(known, 'd2'), known);
  assert.equal(notify(known, 'd2', { city: 'hangzhou', homeCity: 'hangzhou' }).notify, false);
});
test('设备列表按账号汇总去重', () => {
  const sessions = [
    { userId: 'u', dev: 'd1' }, { userId: 'u', dev: 'd1' },
    { userId: 'u', dev: 'd2' }, { userId: 'x', dev: 'd3' },
  ];
  assert.deepEqual(devicesOf(sessions, 'u'), ['d1', 'd2']);
});

// 取舍：上限短则安全但用户频繁登录
test('上限越短重新登录越频繁', () => {
  const short = reloginsPerYear(30 * DAY_MS);
  const long = reloginsPerYear(90 * DAY_MS);
  assert.equal(short.days, 30);
  assert.ok(short.perYear > long.perYear);
  assert.ok(Math.abs(long.perYear - 365 / 90) < 1e-9);
});
test('默认值：有效期两个月，上限一个季度', () => {
  assert.equal(SESSION_TTL_MS, 60 * DAY_MS);
  assert.equal(SESSION_MAX_LIFETIME_MS, MAX);
});
