
// 版本检查：比较、强更、灰度、提示
export function compare(a, b) {
  const pa = String(a).split(".").map(Number), pb = String(b).split(".").map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] ?? 0, y = pb[i] ?? 0;
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

// 强更：最低支持版本以下必须升，判据是版本比较为负
export function force(current, minVersion) {
  return { force: compare(current, minVersion) < 0 };
}

// 灰度：按设备标识的哈希分桶，桶号在比例内就推
export function gray(deviceId, percent) {
  let h = 0;
  for (const c of String(deviceId)) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return { in: h % 100 < percent, percent };
}

// 提示：非强更只提示一次，记在本地，记的时间由提示频率定出
export function prompt(lastAt, now, intervalMs = 86400000) {
  if (lastAt === null || lastAt === undefined) return { show: true };
  return { show: now - lastAt >= intervalMs };
}
