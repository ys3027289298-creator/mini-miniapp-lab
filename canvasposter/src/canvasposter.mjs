
// 海报绘制：布局、文字换行、层级、导出
export function layout(canvas, blocks) {
  let y = 0;
  return blocks.map((b) => {
    const box = { ...b, x: 0, y, width: canvas.width, height: b.height ?? 0 };
    y += box.height;
    return box;
  });
}

// 换行：中文按字断，英文按词断，混排时不能把一个词劈成两半
export function wrap(text, maxChars) {
  const out = [];
  let cur = "";
  for (const token of String(text ?? "").match(/[a-zA-Z0-9]+|\s|[^\s]/g) ?? []) {
    if (cur.length + token.length > maxChars && cur) { out.push(cur); cur = ""; }
    cur += token;
  }
  if (cur) out.push(cur);
  return out;
}

// 层级：后画的盖住先画的，背景必须第一个画
export function order(blocks) {
  return [...blocks].sort((a, b) => (a.z ?? 0) - (b.z ?? 0));
}

// 导出：导出前要确认所有资源都加载完，缺一张图就是半成品
export function ready(assets) {
  const missing = (assets ?? []).filter((a) => !a.loaded).map((a) => a.src);
  return { ok: missing.length === 0, missing };
}
