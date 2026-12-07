
// 支付：下单、签名、回调、对账
export function order(outTradeNo, amount, openid) {
  return { outTradeNo, amountFen: Math.round(amount * 100), openid };
}

// 签名：参数按键名排序拼接再算，顺序一变签名就变
export function sign(params) {
  const keys = Object.keys(params).filter((k) => k !== "sign").sort();
  const text = keys.map((k) => `${k}=${params[k]}`).join("&");
  let h = 0;
  for (const c of text) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return h.toString(16).padStart(8, "0");
}

// 回调：要验签，验不过的直接拒，不能进业务
export function callback(payload) {
  const expect = sign(payload);
  if (payload.sign !== expect) return { ok: false, reason: "bad_sign" };
  if (!payload.outTradeNo) return { ok: false, reason: "no_order" };
  return { ok: true, outTradeNo: payload.outTradeNo, amountFen: payload.amountFen };
}

// 对账：本地单数和渠道单数要相等，差额要能定位到单号
export function reconcile(local, remote) {
  const miss = local.filter((l) => !remote.some((r) => r.outTradeNo === l.outTradeNo));
  const diff = local.filter((l) => {
    const r = remote.find((x) => x.outTradeNo === l.outTradeNo);
    return r && r.amountFen !== l.amountFen;
  });
  return { ok: !miss.length && !diff.length, miss: miss.map((m) => m.outTradeNo), diff: diff.map((d) => d.outTradeNo) };
}
