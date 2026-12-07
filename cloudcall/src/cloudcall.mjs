
// 云函数调用：超时、重试、并发、错误映射
export function timeout(desired, { cap = 10000 } = {}) {
  return Math.min(desired, cap);
}

// 重试：只有网络类错误重试，业务错误重试没有意义
export function retryable(err) {
  return { retry: ["timeout", "network"].includes(err?.type) };
}

// 并发：多个云函数同时调用要限并发，否则会被平台限流
export function pool(tasks, { limit = 5 } = {}) {
  const chunks = [];
  for (let i = 0; i < tasks.length; i += limit) chunks.push(tasks.slice(i, i + limit));
  return { batches: chunks.length, size: limit };
}

// 错误映射：平台错误码要转成用户能看懂的文案，不能直接把码抛给用户
export function message(code) {
  const table = { "-1": "系统繁忙", "40001": "登录已失效", "45011": "操作太频繁" };
  return { text: table[String(code)] ?? "未知错误", code };
}
