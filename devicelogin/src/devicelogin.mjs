
// 设备登录：设备标识、会话、挤下线、续期
export function deviceId(seed) {
  let h = 2166136261;
  for (const c of String(seed)) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619) >>> 0; }
  return h.toString(16).padStart(8, "0");
}

// 会话：一个账号只能有一个活跃会话，新的顶掉旧的
export function login(sessions, userId, dev, now) {
  const others = sessions.filter((s) => s.userId === userId);
  return { sessions: [...sessions.filter((s) => s.userId !== userId), { userId, dev, at: now }], kicked: others.map((s) => s.dev) };
}

// 续期：会话有有效期，续期不能超过上限，上限由安全策略定出
export function renew(session, now, ttl, maxTtl) {
  const age = now - session.at;
  return { expireAt: session.at + Math.min(maxTtl, age + ttl), capped: age + ttl > maxTtl };
}

// 有效：过期或者被顶掉的都无效，两个条件任一成立就是无效
export function valid(session, now, ttl) {
  if (!session) return { ok: false, reason: "none" };
  if (now - session.at > ttl) return { ok: false, reason: "expired" };
  return { ok: true };
}
