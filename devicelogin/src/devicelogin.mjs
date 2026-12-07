
// 设备登录：设备标识、会话、挤下线、续期、绝对上限、新设备提醒
//
// 线上问题有两处：
// 1. 会话只有“有效期”没有“绝对上限”。续期没有次数限制，用户一直在用就一直续，
//    换了设备那条旧会话也一直活着。现在把上限写成式子：
//      绝对到期 = 首次登录时间 + 绝对上限
//      续期后到期 = min(绝对到期, 本次续期时间 + 有效期)
//    无论续多少次，到期时间都不会越过绝对到期；到了绝对到期必须重新登录。
// 2. 新设备登录的通知只看登录城市，同城换设备不提醒。设备是否见过要按设备标识判断，
//    和城市无关；异地登录仍然要提醒，两者取并集。

export const DAY_MS = 24 * 60 * 60 * 1000;

// 会话有效期：两个月，和线上一致
export const SESSION_TTL_MS = 60 * DAY_MS;

// 绝对上限示例值：一个季度。实际取值由业务对账号安全的容忍度定出，
// 调用时显式传入，这里只是默认值，不写死成业务策略
export const SESSION_MAX_LIFETIME_MS = 90 * DAY_MS;

// 设备标识：同一台设备的种子稳定映射到同一个标识
export function deviceId(seed) {
  let h = 2166136261;
  for (const c of String(seed)) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619) >>> 0; }
  return h.toString(16).padStart(8, "0");
}

// 会话：默认一个账号只能有一个活跃会话，新的顶掉旧的。
// 线上账号会同时挂在多台手机上，需要多端并存时传 multiDevice：
// 只替换同一台设备上的旧会话，其它设备的会话保留，由绝对上限兜底到期。
export function login(sessions, userId, dev, now, { multiDevice = false } = {}) {
  const mine = sessions.filter((s) => s.userId === userId);
  const others = sessions.filter((s) => s.userId !== userId);
  if (multiDevice) {
    const sameDevice = mine.filter((s) => s.dev === dev);
    const kept = mine.filter((s) => s.dev !== dev);
    return {
      sessions: [...others, ...kept, { userId, dev, at: now }],
      kicked: sameDevice.map((s) => s.dev),
    };
  }
  return { sessions: [...others, { userId, dev, at: now }], kicked: mine.map((s) => s.dev) };
}

// 续期：在有效期到期前可以一直续，但到期时间不能越过首次登录算起的绝对上限。
// 过期会话不再延长，expireAt 原样返回；续到绝对上限时 expireAt 封顶在上限、capped 为真。
// 返回值里的 expireAt 要回写到会话上，否则续期不会生效。
export function renew(session, now, ttl = SESSION_TTL_MS, maxTtl = SESSION_MAX_LIFETIME_MS) {
  if (!session) return { expireAt: null, capped: false };
  const absoluteExpireAt = session.at + maxTtl;
  const current = session.expireAt ?? session.at + ttl;
  // 过期会话不能续期，否则等于给已失效的会话续命
  if (now > current) return { expireAt: current, capped: false };
  const expireAt = Math.min(absoluteExpireAt, now + ttl);
  return { expireAt, capped: now + ttl > absoluteExpireAt };
}

// 能否续期：和 renew 同一组判据，单独给出原因码，方便调用方决定是否提示重新登录
export function canRenew(session, now, ttl = SESSION_TTL_MS, maxTtl = SESSION_MAX_LIFETIME_MS) {
  if (!session) return { ok: false, reason: "none" };
  const current = session.expireAt ?? session.at + ttl;
  if (now > current) return { ok: false, reason: "expired" };
  if (now >= session.at + maxTtl) return { ok: false, reason: "max_lifetime" };
  return { ok: true };
}

// 有效：过期、越过绝对上限、被顶掉的都无效，任一条件成立就是无效。
// 绝对上限按首次登录时间算，不按最近一次续期时间算。
export function valid(session, now, ttl = SESSION_TTL_MS, maxTtl = SESSION_MAX_LIFETIME_MS) {
  if (!session) return { ok: false, reason: "none" };
  if (now > session.at + maxTtl) return { ok: false, reason: "max_lifetime" };
  const expireAt = session.expireAt ?? session.at + ttl;
  if (now > expireAt) return { ok: false, reason: "expired" };
  return { ok: true };
}

// 账号当前登记过的设备：用于判断这次登录的设备是不是第一次见
export function devicesOf(sessions, userId) {
  return [...new Set((sessions ?? []).filter((s) => s.userId === userId).map((s) => s.dev))];
}

// 登记设备：新设备登录成功后把它记进账号的设备列表，下次就不再算新设备
export function rememberDevice(knownDevices, dev) {
  const known = knownDevices ?? [];
  return known.includes(dev) ? known : [...known, dev];
}

// 新设备/异地提醒：判据是设备标识和城市两个条件取并集。
// - 同城换设备：设备没见过，要提醒（旧逻辑漏掉的就是这一种）
// - 异地但设备见过：要提醒
// - 同城老设备：不提醒
// - 首次登录没有历史设备可比较，不发提醒
export function notify(knownDevices, dev, { city, homeCity } = {}) {
  const known = knownDevices ?? [];
  if (!known.length) return { notify: false, reason: "first_login", newDevice: false, remote: false };
  const newDevice = !known.includes(dev);
  const remote = city != null && homeCity != null
    && String(city).trim().toLowerCase() !== String(homeCity).trim().toLowerCase();
  const reasons = [];
  if (newDevice) reasons.push("new_device");
  if (remote) reasons.push("remote_location");
  return { notify: reasons.length > 0, reason: reasons[0] ?? "none", reasons, newDevice, remote };
}

// 取舍：绝对上限越短，账号被盗后的可用窗口越短，但用户重新登录越频繁。
// 返回一年内按上限到期需要重新登录的次数，便于按业务容忍度选值。
export function reloginsPerYear(maxTtl = SESSION_MAX_LIFETIME_MS) {
  return { perYear: (365 * DAY_MS) / maxTtl, days: maxTtl / DAY_MS };
}
