
// 定位：权限、精度、超时、降级
export function permission(state, requested) {
  if (state === "denied") return { ok: false, reason: "denied" };
  if (requested === "precise" && state !== "granted") return { ok: false, reason: "coarse_only" };
  return { ok: true };
}

// 精度：返回的半径越小越准，精度不够要做二次采样
export function accuracy(radius, need = 100) {
  return { ok: radius <= need, radius, need };
}

// 超时：定位可能在室内失败，超时要有降级到上次位置的路径
export function timeout(start, now, budget, last) {
  if (now - start < budget) return { status: "waiting" };
  return { status: "fallback", at: last ?? null };
}

// 缓存：位置有有效期，有效期由位置变化的速度定出
export function fresh(cached, now, ttl = 60000) {
  if (!cached) return { fresh: false };
  return { fresh: now - cached.at < ttl, at: cached.at };
}
