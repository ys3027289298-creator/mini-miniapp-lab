
// 订阅消息：授权模板、次数、发送窗口、去重
export function canRequest(template, granted, { max = 3 } = {}) {
  if (!template) return { ok: false, reason: "no_template" };
  if ((granted ?? 0) >= max) return { ok: false, reason: "over_limit", max };
  return { ok: true, left: max - (granted ?? 0) };
}

// 发送：订阅消息只能发一次，发过要扣次数，不能重复推
export function send(record, payload, now) {
  if ((record.sent ?? 0) >= (record.granted ?? 0)) return { ok: false, reason: "no_quota" };
  if (record.expiresAt && now > record.expiresAt) return { ok: false, reason: "expired" };
  return { ok: true, sent: (record.sent ?? 0) + 1 };
}

// 去重：同一次交互只能弹一次授权框，反复弹会被平台判违规
export function dedupe(popups, key) {
  return { show: !(popups ?? []).includes(key) };
}
