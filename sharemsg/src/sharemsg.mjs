
// 分享消息：组装、渠道、回执、重复
export function build(kind, data) {
  if (kind === "card") return { type: "card", title: data.title ?? "", path: data.path ?? "" };
  if (kind === "image") return { type: "image", url: data.url };
  return { type: "link", path: data.path ?? "", title: data.title ?? data.path ?? "" };
}

// 渠道：不同渠道能带的字段不同，带不了的要去掉
export function trim(content, channel) {
  const allow = { friend: ["type", "title", "path", "url"], group: ["type", "title", "path"], moments: ["type", "title", "url"] };
  const keys = allow[channel] ?? ["type"];
  const out = {};
  for (const k of keys) if (k in content) out[k] = content[k];
  return out;
}

// 回执：分享成功要有回调，回调的键由渠道加内容定出
export function receipt(channel, content) {
  return { key: `${channel}:${content.path ?? content.url ?? content.title}`, ok: true };
}

// 去重：同一内容短时间内重复分享要合并，窗口由用户操作节奏定出
export function merge(recent, content, now, windowMs = 2000) {
  const hit = recent.find((r) => r.key === (content.path ?? content.url) && now - r.at < windowMs);
  return { merged: Boolean(hit), recent: hit ? recent : [...recent, { key: content.path ?? content.url, at: now }] };
}
