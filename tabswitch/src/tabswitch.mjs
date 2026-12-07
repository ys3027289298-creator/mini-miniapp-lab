
// 标签切换：保活、滚动位置、刷新时机、动画
export function keep(page, next, { keepAlive = true } = {}) {
  if (page === next) return { reload: false };
  return { reload: !keepAlive, keep: keepAlive };
}

// 滚动位置：切回来要回到原位，否则用户每次都要重新找
export function restore(saved, page) {
  return { top: (saved ?? {})[page] ?? 0 };
}

// 刷新：只有需要实时数据的标签才在切回时刷新，全刷会很卡
export function shouldRefresh(tab, { refreshOnShow = false } = {}) {
  return { refresh: !!refreshOnShow };
}

// 动画：切换时的位移方向由标签顺序定出，不能都从右边进
export function direction(from, to) {
  if (from === to) return { dir: "none" };
  return { dir: to > from ? "left" : "right" };
}
