
// 分享链接：短编号、有效期、失效提示
// 根子在三个地方：拼多长、存多久、失效了给什么。三处不定，转发的人永远不知道点开是不是那个页面

// 拼多长：长度要按编码之后估，中文和特殊字符编码后变成原来的三倍，按原始串算会漏
export function encodedLength(base, params) {
  const q = Object.entries(params ?? {})
    .filter(([, v]) => v !== undefined && v !== null)
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join("&");
  return (q ? `${base}?${q}` : base).length;
}

// 平台对路径有长度上限，超了会被截断，截断位置不固定，常常恰好切掉活动编号
export function fits(base, params, maxLen) {
  return encodedLength(base, params) <= maxLen;
}

// 最稳的控长方式：状态存服务端，链接只带一个短编号，不再被截断
export function link(base, code) {
  return `${base}?s=${encodeURIComponent(code)}`;
}

// 入库：编号对应的状态存表里，带上过期时间。代价是多一张表
export function issue(store, code, state, { now, ttlMs }) {
  store.set(code, { state, expireAt: now + ttlMs });
  return code;
}

// 存多久：有效期按分享的传播周期定，宁可长一点，用户可能隔了几天才点开
export function ttl(propagationDays, { margin = 2 } = {}) {
  return propagationDays * margin * 24 * 3600 * 1000;
}

// 打开：按编号取状态，不存在或过了有效期都算失效
export function resolve(store, code, now) {
  const rec = store.get(code);
  if (!rec) return { ok: false, reason: "not_found" };
  if (now > rec.expireAt) return { ok: false, reason: "expired" };
  return { ok: true, state: rec.state };
}

// 失效了给什么：要能看懂的提示，不能白屏，也不能默默落首页
export function landing(result) {
  if (result.ok) return { at: "target", state: result.state };
  return { at: "expired", message: "链接已失效，请让分享的人重新发一次" };
}
