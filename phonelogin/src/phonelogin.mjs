
// 手机号授权：授权码换取、脱敏、有效期、绑定
export function mask(phone) {
  const s = String(phone ?? "");
  if (s.length < 7) return s;
  return s.slice(0, 3) + "****" + s.slice(-4);
}

// 换取：授权码只能用一次，用过要作废
export function exchange(used, code) {
  if (!code) return { ok: false, reason: "no_code" };
  if ((used ?? []).includes(code)) return { ok: false, reason: "code_used" };
  return { ok: true };
}

// 有效期：授权码有时效，过期要重新获取
export function valid(issuedAt, now, { ttlMs = 300000 } = {}) {
  return { ok: now - issuedAt <= ttlMs, age: now - issuedAt };
}

// 绑定：手机号换绑要验证原号码，不能直接改
export function rebind(current, next, { verified = false } = {}) {
  if (current === next) return { ok: true, changed: false };
  if (!verified) return { ok: false, reason: "not_verified" };
  return { ok: true, changed: true };
}
