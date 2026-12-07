
// 导航菜单：项数上限、选中、路径、红点
export function show(items, max = 5) {
  return { visible: items.slice(0, max), more: items.slice(max) };
}

// 选中：按路径匹配，前缀命中即可，长前缀优先
export function current(items, path) {
  const hit = items.filter((i) => path === i.path || path.startsWith(i.path + "/"));
  if (!hit.length) return { path: null };
  return { path: hit.sort((a, b) => b.path.length - a.path.length)[0].path };
}

// 路径：切换要先关掉中间页再看还剩几层，剩的层数超过一时用跳转
export function depth(path) {
  return { depth: String(path).split("/").filter(Boolean).length };
}

// 红点：数字超过上限就显示点，不显示数字
export function dot(count, max = 99) {
  if (count <= 0) return { show: false };
  return { show: true, text: count > max ? "" : String(count), dot: count > max };
}
