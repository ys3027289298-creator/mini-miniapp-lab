
// 键盘避让：偏移计算、输入框滚动、收起时机、安全区
export function offset(keyboardTop, viewport) {
  if (!keyboardTop || keyboardTop >= viewport.height) return { offset: 0 };
  return { offset: viewport.height - keyboardTop };
}

// 滚动：输入框被键盘挡住时要滚到可见区，留一点边距
export function scrollTo(field, keyboardTop, { margin = 16 } = {}) {
  const bottom = field.y + field.height;
  const limit = keyboardTop - margin;
  return { scroll: bottom > limit ? bottom - limit : 0 };
}

// 收起：点击空白或者滚动页面时收起键盘，不能一直挡着
export function shouldDismiss(event) {
  if (event.tapBlank) return { dismiss: true };
  if (event.scrolled && Math.abs(event.dy) > 10) return { dismiss: true };
  return { dismiss: false };
}

// 安全区：底部有手势条，输入框要多让出一段，否则会贴边
export function safeInset(inset, { extra = 0 } = {}) {
  return { bottom: (inset ?? 0) + extra };
}
