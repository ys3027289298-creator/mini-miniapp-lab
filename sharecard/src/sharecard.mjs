
// 分享卡片：路径拼装、参数编码、封面回退
export function path(base, params) {
  const q = Object.entries(params ?? {})
    .filter(([, v]) => v !== undefined && v !== null)
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join("&");
  return q ? `${base}?${q}` : base;
}

// 编码：小程序的路径长度有限，参数太多要截断并保留关键字段
export function fit(pathStr, keys, { maxLen = 1024 } = {}) {
  if (pathStr.length <= maxLen) return { path: pathStr, truncated: false };
  const [base, query = ""] = pathStr.split("?");
  const kept = query.split("&").filter((kv) => keys.some((k) => kv.startsWith(k + "=")));
  return { path: base + (kept.length ? "?" + kept.join("&") : ""), truncated: true };
}

// 封面：没有配图时用默认图，不能给空地址，否则卡片显示白块
export function cover(image, fallback) {
  return image || fallback || null;
}
