
// 小程序登录：静默登录、会话续期、多端绑定
export function session(code, now, { ttlMs = 7200000 } = {}) {
  if (!code) return { ok: false, reason: "no_code" };
  return { ok: true, token: "tk_" + code, expiresAt: now + ttlMs };
}

// 续期：临近过期才续，每次请求都续会让会话永不过期，安全上不可接受
export function shouldRenew(s, now, { aheadMs = 300000 } = {}) {
  if (!s.expiresAt) return { renew: false, reason: "no_expiry" };
  const left = s.expiresAt - now;
  return { renew: left > 0 && left <= aheadMs, left };
}

// 绑定：同一个 openid 换设备登录，旧会话要失效
export function bind(accounts, openid, deviceId) {
  const other = accounts.filter((a) => a.openid === openid && a.deviceId !== deviceId);
  return { revoked: other.map((a) => a.deviceId), current: deviceId };
}
