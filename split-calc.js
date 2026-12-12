// 分帳計算:金額一律用「分」(整數,×100)計算,避免小數誤差
// members: [{id, name}],items: [{amount(分), payer, split:[memberId]}]

// 一筆項目的均分:除不盡的零頭依成員順序分給前面幾位
export function shares(amount, split, order) {
  var ids = order.filter(function (id) { return split.indexOf(id) >= 0; });
  var out = {};
  if (!ids.length) return out;
  var base = Math.floor(amount / ids.length), rest = amount - base * ids.length;
  ids.forEach(function (id, i) { out[id] = base + (i < rest ? 1 : 0); });
  return out;
}

// 每個人:墊付總額、應付總額、淨額(正數 = 該收回,負數 = 該付出)
export function balances(members, items) {
  var order = members.map(function (m) { return m.id; });
  var b = {};
  order.forEach(function (id) { b[id] = { paid: 0, owed: 0, net: 0 }; });
  items.forEach(function (it) {
    if (!b[it.payer]) return; // 墊付者不在名單內就略過
    b[it.payer].paid += it.amount;
    var s = shares(it.amount, it.split, order);
    Object.keys(s).forEach(function (id) { b[id].owed += s[id]; });
  });
  order.forEach(function (id) { b[id].net = b[id].paid - b[id].owed; });
  return b;
}

// 最少轉帳:每次讓「欠最多的人」付給「該收最多的人」
export function settle(members, items) {
  var b = balances(members, items);
  var cred = [], debt = [];
  members.forEach(function (m) {
    var n = b[m.id].net;
    if (n > 0) cred.push({ id: m.id, v: n });
    else if (n < 0) debt.push({ id: m.id, v: -n });
  });
  var out = [];
  while (cred.length && debt.length) {
    cred.sort(function (a, c) { return c.v - a.v; });
    debt.sort(function (a, c) { return c.v - a.v; });
    var c = cred[0], d = debt[0], v = Math.min(c.v, d.v);
    out.push({ from: d.id, to: c.id, amount: v });
    c.v -= v; d.v -= v;
    if (!c.v) cred.shift();
    if (!d.v) debt.shift();
  }
  return out;
}

// 金額字串 ⇄ 分
export function toCents(str) {
  var s = String(str).replace(/[,\s]/g, "");
  if (!/^\d+(\.\d{0,2})?$/.test(s)) return NaN;
  var p = s.split(".");
  return Number(p[0]) * 100 + Number(((p[1] || "") + "00").slice(0, 2));
}
export function fmt(cents) {
  var neg = cents < 0, v = Math.abs(cents);
  var s = Math.floor(v / 100).toLocaleString("en-US"), r = v % 100;
  if (r) s += "." + String(r).padStart(2, "0").replace(/0$/, "");
  return (neg ? "-" : "") + s;
}
