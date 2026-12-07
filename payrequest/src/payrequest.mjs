
// 支付请求：参数校验、金额单位、回调验签、重复支付
export function verify(params) {
  const errs = [];
  if (!params.orderId) errs.push("orderId");
  if (!Number.isInteger(params.cents) || params.cents <= 0) errs.push("cents");
  return { ok: errs.length === 0, errs };
}

// 单位：小程序支付用分，前端展示用元，转换要显式，不能靠浮点
export function toYuan(cents) {
  return { yuan: Math.round(cents) / 100 };
}

// 重复：同一个订单号发起两次支付会扣两次钱，前端要拦住
export function duplicated(pending, orderId) {
  return { duplicated: (pending ?? []).includes(orderId) };
}

// 回调：回调可能重复到达，要用订单状态幂等处理
export function onCallback(order, result) {
  if (order.status === "paid") return { ok: true, ignored: true };
  return { ok: true, status: result.success ? "paid" : "failed" };
}
