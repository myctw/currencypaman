// 分帳資料層共用的小工具與常數
export var PLAN_DAYS = 4;    // 計畫建立後可編輯的天數
export var KEEP_DAYS = 30;   // 結束後再保留幾天才刪除
export var MAX_MEMBERS = 8;

export class StoreError extends Error {
  constructor(kind, msg) { super(msg); this.kind = kind; }
}

// 6 碼邀請 code,去掉容易看錯的 0 O 1 I L
var ALPHA = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
export function newCode() {
  var a = new Uint8Array(6), s = "";
  crypto.getRandomValues(a);
  a.forEach(function (n) { s += ALPHA[n % ALPHA.length]; });
  return s;
}
export function normCode(s) { return String(s || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 6); }
export function validCode(s) { return /^[ABCDEFGHJKMNPQRSTUVWXYZ2-9]{6}$/.test(s); }

export function newId() {
  var a = new Uint8Array(10), s = "";
  crypto.getRandomValues(a);
  a.forEach(function (n) { s += n.toString(16).padStart(2, "0"); });
  return s;
}

export async function pinHash(code, mid, pin) {
  var buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("split:" + code + ":" + mid + ":" + pin));
  return Array.from(new Uint8Array(buf)).map(function (b) { return b.toString(16).padStart(2, "0"); }).join("");
}
