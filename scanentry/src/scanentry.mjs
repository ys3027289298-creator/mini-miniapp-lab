
// 扫码进入：场景值解析、参数提取、校验、回退
export function scene(qr) {
  const s = String(qr ?? "");
  const i = s.indexOf("?");
  if (i < 0) return { path: s, params: {} };
  const params = {};
  for (const kv of s.slice(i + 1).split("&")) {
    const [k, v = ""] = kv.split("=");
    if (k) params[decodeURIComponent(k)] = decodeURIComponent(v);
  }
  return { path: s.slice(0, i), params };
}

// 校验：场景值里的参数可能是伪造的，要能识别来源
export function trusted(params, { required = [] } = {}) {
  const missing = required.filter((k) => params[k] === undefined);
  return { ok: missing.length === 0, missing };
}

// 回退：参数不全时不能白屏，要能落到首页或者提示重新扫
export function fallback(result, home) {
  if (result.ok) return { at: "target" };
  return { at: home ?? "index", reason: "missing_params" };
}
