
// 下拉刷新：触发阈值、阻尼、状态机、超时
export function trigger(distance, { threshold = 60 } = {}) {
  return { trigger: distance >= threshold, progress: Math.min(1, distance / threshold) };
}

// 阻尼：下拉位移要打折扣，否则一拉就到底很生硬
export function damped(distance, { factor = 0.5 } = {}) {
  return Math.max(0, distance * factor);
}

const NEXT = { idle: ["pulling"], pulling: ["ready", "idle"], ready: ["refreshing", "idle"], refreshing: ["idle"] };
export function transition(from, to) {
  return { ok: (NEXT[from] ?? []).includes(to), from, to };
}

// 超时：刷新请求超过时限要主动结束，不能让用户一直转圈
export function guard(elapsed, { maxMs = 5000 } = {}) {
  return { stop: elapsed > maxMs, elapsed };
}
