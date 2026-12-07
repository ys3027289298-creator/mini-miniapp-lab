
// 选择文件：类型过滤、大小限制、压缩、上传
export function accept(file, types) {
  const ext = String(file.name ?? "").split(".").pop().toLowerCase();
  return { ok: (types ?? []).includes(ext), ext };
}

// 大小：超过限制不能只提示，要在选之前就拦住
export function withinLimit(file, { maxBytes = 10 * 1024 * 1024 } = {}) {
  return { ok: file.size <= maxBytes, size: file.size, maxBytes };
}

// 压缩：图片压缩后要保留原始比例，尺寸取长边
export function compress(size, { maxEdge = 1280 } = {}) {
  const long = Math.max(size.width, size.height);
  if (long <= maxEdge) return { ...size, scaled: false };
  const r = maxEdge / long;
  return { width: Math.round(size.width * r), height: Math.round(size.height * r), scaled: true };
}

// 上传：多个文件要按序上传，失败的要能单独重试
export function queue(files) {
  return files.map((f, i) => ({ file: f, index: i, status: "pending" }));
}
