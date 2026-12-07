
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

// 三类资源互不代替：自定义字体、商品图、图标字体各自计数
const CLASSES = ["font", "image", "icon"];

// 清单：模板自己声明它引用了什么，人肉维护清单迟早漏项；
// 解析顺序由模板的加载顺序定出，同一份模板导出两次得到同一张图
export function manifest(templates) {
  const entries = [];
  for (const t of templates ?? []) {
    for (const cls of CLASSES) {
      for (const src of t?.refs?.[cls] ?? []) {
        const key = `${cls}:${src}`;
        if (!entries.some((e) => e.key === key)) {
          entries.push({ key, class: cls, src, template: t.id ?? null });
        }
      }
    }
  }
  return entries;
}

// 等待判据：三类资源的就绪计数都等于各自的引用计数，全等才开画；
// 少一个就往下走，那一块必然是空的——缺字体时标题会被安静地画成零个像素
export function complete(refs, settled) {
  const have = new Set(
    (settled ?? [])
      .filter((s) => (typeof s === "string" ? true : s?.loaded === true))
      .map((s) => (typeof s === "string" ? s : s?.key))
  );
  const entries = refs ?? [];
  const counts = {};
  const missing = [];
  for (const cls of CLASSES) {
    const ref = entries.filter((e) => e.class === cls);
    const done = ref.filter((e) => have.has(e.key));
    counts[cls] = { ref: ref.length, ready: done.length };
    if (done.length !== ref.length) missing.push(...ref.filter((e) => !have.has(e.key)).map((e) => e.key));
  }
  const ok = CLASSES.every((cls) => counts[cls].ready === counts[cls].ref);
  return { ok, counts, missing };
}

// 超时：等待要有上限，某张图永远拉不下来不能让整张海报永远出不来，到点按缺省图出片
export function deadline(elapsed, { maxMs = 3000 } = {}) {
  const reached = elapsed >= maxMs;
  return { proceed: reached, fallback: reached, elapsed };
}

// 导出锁：锁的粒度是整条绘制流程，只锁单个图层的话重绘照样能插进来，出去的还是半成品
export function lock(held, token, { scope = "paint" } = {}) {
  if (scope !== "paint") return { ok: false, scope, owner: held ?? null, reason: "layer" };
  if (held != null && held !== token) return { ok: false, scope, owner: held, reason: "busy" };
  return { ok: true, scope, owner: token };
}

// 释放：只允许持锁的那次流程释放，防止别的流程误放
export function unlock(held, token) {
  return { ok: held === token, owner: held === token ? null : held };
}

// 两条路：等齐再画，慢但不出空块；边画边补，快但容易出半成品，按能容忍的空块比例挑
export function strategy(blankRatio, { tolerable = 0 } = {}) {
  const wait = blankRatio > tolerable;
  return { wait, mode: wait ? "wait" : "paint" };
}
