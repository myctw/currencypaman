// 分帳頁面:入口(建立/加入/我的計畫)與計畫頁(項目/結算/成員)
import { firebaseConfig } from "./split-config.js";
import { balances, settle, toCents, fmt } from "./split-calc.js";
import { PLAN_DAYS, KEEP_DAYS, MAX_MEMBERS, normCode, validCode } from "./split-store-util.js";

var app = document.getElementById("app");
var store, user, stopWatch = null, view = null, tab = "items", tickTimer = null;
var DAY = 864e5;

function esc(s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }
function say(msg, ms) { if (window.toast) window.toast(msg, ms); }
function planUrl(code) { var u = new URL(location.pathname, location.origin); u.searchParams.set("code", code); return u.toString(); }
function codeFromUrl() { return normCode(new URLSearchParams(location.search).get("code")); }
function go(code) {
  var u = new URL(location.href);
  u.search = ""; if (code) u.searchParams.set("code", code);
  var demo = new URLSearchParams(location.search).get("demoUser");
  if (demo) u.searchParams.set("demoUser", demo);
  history.pushState(null, "", u); route();
}
addEventListener("popstate", route);

function left(plan) { return plan.createdAt + PLAN_DAYS * DAY - Date.now(); }
function leftText(ms) {
  if (ms <= 0) return "已結束";
  var h = Math.floor(ms / 36e5), d = Math.floor(h / 24);
  if (d) return "剩 " + d + " 天 " + (h % 24) + " 小時";
  if (h) return "剩 " + h + " 小時";
  return "剩 " + Math.max(1, Math.ceil(ms / 6e4)) + " 分鐘";
}
function statusChip(plan) { var l = left(plan); return '<span class="chip' + (l <= 0 ? " end" : "") + '">' + leftText(l) + "</span>"; }
function pinOk(p) { return /^\d{4}$/.test(p); }

async function share(code, name) {
  var url = planUrl(code);
  if (navigator.share && matchMedia("(pointer:coarse)").matches) {
    try { await navigator.share({ title: "分帳:" + name, text: "邀請碼 " + code, url: url }); return; }
    catch (e) { if (e.name === "AbortError") return; }
  }
  try { await navigator.clipboard.writeText(url); say("已複製邀請連結"); }
  catch (e) { prompt("複製這個連結分享給朋友", url); }
}

// ---------- 帳號(匿名 / Google)----------
function accountHtml() {
  if (store.mode === "demo") return "";
  if (user && user.google) return '<p class="small muted">已綁定 Google:' + esc(user.google) + ",換裝置用同一個帳號登入就能回到你的計畫。</p>";
  return '<div class="banner">目前是<b>未綁定</b>的臨時身分,換手機或清除瀏覽器資料就會遺失。' +
    '<div class="btns" style="margin-top:8px"><button type="button" class="btn small" data-act="google">綁定 / 登入 Google</button></div>' +
    '<p class="hint">在新裝置上按這個,登入之前綁定過的 Google 帳號,就會回到原本的計畫。</p></div>';
}
async function doGoogle() {
  try {
    var r = await store.linkGoogle();
    if (!r) return;
    user = r.me;
    say(r.switched ? "已登入 Google 帳號" : "已綁定 Google,換裝置也能用");
    route();
  } catch (e) { say(e.message, 4000); }
}

// ---------- 入口 ----------
async function renderHome() {
  view = "home";
  var demo = store.mode === "demo" ? '<div class="banner"><b>示範模式</b>:還沒設定 Firebase,資料只存在這台裝置,朋友看不到。設定好之後就能多人一起用。</div>' : "";
  app.innerHTML = demo +
    '<section class="card panel"><h2>開始分帳</h2>' +
    '<div class="btns full"><button type="button" class="btn primary" data-act="show-create">建立計畫</button>' +
    '<button type="button" class="btn" data-act="show-join">輸入邀請碼加入</button></div>' +
    '<form id="createForm" class="hidden" style="margin-top:18px">' +
      '<p class="err hidden"></p>' +
      '<label class="f"><span class="lbl">計畫名稱</span><input name="name" maxlength="40" required placeholder="例如:宜蘭三天兩夜"></label>' +
      '<label class="f"><span class="lbl">你的暱稱</span><input name="nick" maxlength="20" required placeholder="朋友看得到的名字"></label>' +
      '<label class="f"><span class="lbl">4 位數 PIN</span><input name="pin" inputmode="numeric" pattern="\\d{4}" maxlength="4" required placeholder="換手機時用來認回身分" autocomplete="off"></label>' +
      '<label class="switch"><input type="checkbox" name="public"><span>允許非成員用連結瀏覽<br><span class="small muted">只能看,不能編輯</span></span></label>' +
      '<p class="hint" style="margin:-4px 0 14px">計畫從建立起 ' + PLAN_DAYS + ' 天內可以記帳,之後只能查看,' + KEEP_DAYS + ' 天後自動刪除。最多 ' + MAX_MEMBERS + ' 人。</p>' +
      '<button class="btn primary" style="width:100%">建立並取得邀請碼</button></form>' +
    '<form id="joinForm" class="hidden" style="margin-top:18px">' +
      '<p class="err hidden"></p>' +
      '<label class="f"><span class="lbl">邀請碼</span><input name="code" class="code" maxlength="6" required placeholder="ABC123" autocomplete="off" autocapitalize="characters"></label>' +
      '<button class="btn primary" style="width:100%">下一步</button></form>' +
    '</section>' +
    '<section class="card panel"><h2>我的計畫</h2><div class="list" id="mine"><div class="empty">讀取中…</div></div></section>' +
    accountHtml();

  var cf = document.getElementById("createForm"), jf = document.getElementById("joinForm");
  cf.addEventListener("submit", async function (e) {
    e.preventDefault();
    var d = new FormData(cf), err = cf.querySelector(".err");
    var o = { name: d.get("name").trim(), nick: d.get("nick").trim(), pin: d.get("pin"), public: !!d.get("public") };
    if (!o.name || !o.nick) return showErr(err, "請填寫計畫名稱和暱稱");
    if (!pinOk(o.pin)) return showErr(err, "PIN 要是 4 位數字");
    busy(cf, true);
    try { var code = await store.createPlan(o); go(code); say("計畫建立好了,把邀請碼分享給朋友吧"); }
    catch (x) { showErr(err, x.message); busy(cf, false); }
  });
  jf.addEventListener("submit", function (e) {
    e.preventDefault();
    var c = normCode(new FormData(jf).get("code"));
    if (!validCode(c)) return showErr(jf.querySelector(".err"), "邀請碼是 6 個英數字");
    go(c);
  });

  try {
    var mine = await store.myPlans();
    var box = document.getElementById("mine");
    if (!box) return;
    box.innerHTML = mine.length ? mine.map(function (p) {
      return '<a class="li" href="?code=' + p.code + '" data-code="' + p.code + '"><div class="main"><b>' + esc(p.name) + '</b><span class="small muted">邀請碼 ' + p.code + "</span></div>" + statusChip(p) + "</a>";
    }).join("") : '<div class="empty">還沒有計畫。建立一個,或用朋友給的邀請碼加入。</div>';
  } catch (x) { document.getElementById("mine").innerHTML = '<div class="empty">' + esc(x.message) + "</div>"; }
}
function showErr(el, msg) { el.textContent = msg; el.classList.remove("hidden"); }
function busy(form, on) { form.querySelectorAll("button,input").forEach(function (b) { b.disabled = on; }); }

// ---------- 加入 / 認回身分 ----------
function joinHtml(info) {
  var p = info.plan, full = p.memberCount >= MAX_MEMBERS, ended = left(p) <= 0;
  var names = info.members.map(function (m) { return '<option value="' + m.id + '">' + esc(m.name) + "</option>"; }).join("");
  var newPart = full || ended
    ? '<p class="muted">' + (ended ? "計畫已結束,不能再加入新成員。" : "這個計畫已經滿 " + MAX_MEMBERS + " 人了。") + "</p>"
    : '<label class="f"><span class="lbl">你的暱稱</span><input name="nick" maxlength="20" placeholder="朋友看得到的名字"></label>' +
      '<label class="f"><span class="lbl">設定 4 位數 PIN</span><input name="pin" inputmode="numeric" maxlength="4" placeholder="換手機時用來認回身分" autocomplete="off"></label>' +
      '<button class="btn primary" style="width:100%" data-mode="new">加入計畫</button>';
  return '<section class="card panel" id="joinCard"><h2>加入「' + esc(p.name) + '」</h2>' +
    '<p class="small muted">' + p.memberCount + " / " + MAX_MEMBERS + " 人 · " + leftText(left(p)) + "</p>" +
    '<div class="seg"><button type="button" class="btn small" aria-pressed="true" data-seg="new">我是新成員</button>' +
    '<button type="button" class="btn small" aria-pressed="false" data-seg="old">我之前加入過</button></div>' +
    '<form id="jf"><p class="err hidden"></p>' +
      '<div data-part="new">' + newPart + "</div>" +
      '<div data-part="old" class="hidden">' +
        '<label class="f"><span class="lbl">我是</span><select name="mid">' + names + "</select></label>" +
        '<label class="f"><span class="lbl">當初設定的 PIN</span><input name="opin" inputmode="numeric" maxlength="4" autocomplete="off"></label>' +
        '<button class="btn primary" style="width:100%" data-mode="old">認回身分</button>' +
        '<p class="hint">換了手機或瀏覽器時用這個。也可以先回入口頁登入綁定過的 Google 帳號。</p></div>' +
    "</form></section>";
}
function bindJoin(code) {
  var card = document.getElementById("joinCard");
  if (!card) return;
  var form = card.querySelector("form"), err = form.querySelector(".err"), mode = "new";
  card.querySelectorAll("[data-seg]").forEach(function (b) {
    b.addEventListener("click", function () {
      mode = b.dataset.seg;
      card.querySelectorAll("[data-seg]").forEach(function (x) { x.setAttribute("aria-pressed", x === b); });
      form.querySelectorAll("[data-part]").forEach(function (x) { x.classList.toggle("hidden", x.dataset.part !== mode); });
      err.classList.add("hidden");
    });
  });
  form.addEventListener("submit", async function (e) {
    e.preventDefault();
    var d = new FormData(form);
    try {
      if (mode === "new") {
        var nick = (d.get("nick") || "").trim(), pin = d.get("pin") || "";
        if (!nick) return showErr(err, "請填暱稱");
        if (!pinOk(pin)) return showErr(err, "PIN 要是 4 位數字");
        busy(form, true); await store.join(code, { nick: nick, pin: pin }); say("加入成功");
      } else {
        if (!pinOk(d.get("opin") || "")) return showErr(err, "PIN 要是 4 位數字");
        busy(form, true); await store.reclaim(code, d.get("mid"), d.get("opin")); say("已認回身分");
      }
      route();
    } catch (x) { busy(form, false); showErr(err, x.message); }
  });
}

// ---------- 計畫頁 ----------
var cur = null; // 最新的計畫狀態
async function renderPlan(code) {
  view = "plan:" + code;
  app.innerHTML = '<div class="card panel muted">載入中…</div>';
  var info;
  try { info = await store.peek(code); }
  catch (x) { app.innerHTML = '<div class="card panel"><p class="err">' + esc(x.message) + '</p><a class="btn" href="split.html">回入口</a></div>'; return; }
  if (!info) { app.innerHTML = '<div class="card panel"><h2>找不到這個計畫</h2><p class="muted">邀請碼 ' + esc(code) + " 不存在,可能打錯了,或計畫已經過期刪除。</p><a class=\"btn\" href=\"split.html\">回入口</a></div>"; return; }
  // 不是成員、也不公開:只顯示加入畫面
  if (!info.myMemberId && !info.plan.public) {
    app.innerHTML = joinHtml(info) + '<p><a class="btn small" href="split.html">回入口</a></p>';
    bindJoin(code);
    return;
  }
  stopWatch = store.watch(code, function (st) {
    if (view !== "plan:" + code) return;
    cur = st;
    // 正在填加入表單時先不重畫,免得打到一半被清掉
    var ae = document.activeElement;
    if (ae && ae.closest && ae.closest("#joinCard")) return;
    drawPlan(code, st);
  });
  clearInterval(tickTimer);
  tickTimer = setInterval(function () { if (cur && view === "plan:" + code) drawPlan(code, cur); }, 60000);
}

function nameOf(st, id) { var m = st.members.find(function (x) { return x.id === id; }); return m ? m.name : "(已離開)"; }

function drawPlan(code, st) {
  if (!st.plan) {
    app.innerHTML = '<div class="card panel"><h2>找不到這個計畫</h2><p class="muted">' + esc(st.error && st.error !== "notfound" ? st.error : "可能已經過期刪除。") + '</p><a class="btn" href="split.html">回入口</a></div>';
    return;
  }
  var p = st.plan, open = left(p) > 0, isOwner = st.me && st.me === p.owner;
  var keepScroll = scrollY;
  var head = '<section class="card panel"><div class="planhead"><h2>' + esc(p.name) + "</h2>" + statusChip(p) + (p.public ? '<span class="chip">公開瀏覽</span>' : "") + "</div>" +
    '<div class="codebox"><span class="small muted">邀請碼</span><span class="code">' + p.code + "</span>" +
    '<button type="button" class="share" data-act="share"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v12M7 8l5-5 5 5M5 13v6a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6"/></svg>分享連結</button></div>' +
    (!open ? '<p class="small muted" style="margin:10px 0 0">計畫已結束,只能查看。會在建立後 ' + (PLAN_DAYS + KEEP_DAYS) + " 天自動刪除。</p>" : "") +
    "</section>";
  var joinBox = !st.me ? '<div class="banner">你正在瀏覽公開的計畫。要記帳請先加入。</div>' + joinHtml({ plan: p, members: st.members }) : "";
  var tabs = '<div class="tabs" role="tablist">' +
    [["items", "項目"], ["settle", "結算"], ["members", "成員"]].map(function (t) {
      return '<button type="button" role="tab" data-tab="' + t[0] + '" aria-selected="' + (tab === t[0]) + '">' + t[1] + "</button>";
    }).join("") + "</div>";
  var body = "";
  if (!st.canRead) body = '<div class="card panel muted">這個計畫沒有開放瀏覽。</div>';
  else if (tab === "items") body = itemsHtml(st, open);
  else if (tab === "settle") body = settleHtml(st);
  else body = membersHtml(st, open, isOwner);

  app.innerHTML = head + joinBox + tabs + body + '<p><a class="btn small" href="split.html">回入口</a></p>';
  bindJoin(code);
  scrollTo(0, keepScroll);
}

function itemsHtml(st, open) {
  var add = st.me && open ? '<button type="button" class="btn primary" style="width:100%;margin-bottom:14px" data-act="add">+ 新增項目</button>' : "";
  var total = st.items.reduce(function (s, it) { return s + it.amount; }, 0);
  var rows = st.items.slice().reverse().map(function (it) {
    var canEdit = open && st.me && (it.createdBy === st.me || st.plan.owner === st.me);
    var whoSplit = it.split.length === st.members.length ? "全員 " + it.split.length + " 人" : it.split.map(function (id) { return nameOf(st, id); }).join("、");
    return '<div class="li"><div class="main"><b>' + esc(it.title) + '</b><span class="small muted">' + esc(nameOf(st, it.payer)) + " 墊 · 分攤:" + esc(whoSplit) + "</span></div>" +
      '<span class="amt">' + fmt(it.amount) + "</span>" +
      (canEdit ? '<span class="acts"><button type="button" class="btn small" data-act="edit" data-id="' + it.id + '">改</button></span>' : "") + "</div>";
  }).join("");
  return '<section class="card panel">' + add +
    (st.items.length ? '<p class="small muted" style="margin:0 0 10px">共 ' + st.items.length + " 筆,合計 " + fmt(total) + "</p>" : "") +
    '<div class="list">' + (rows || '<div class="empty">還沒有項目' + (st.me && left(st.plan) > 0 ? ",按上面的按鈕新增第一筆。" : "。") + "</div>") + "</div></section>";
}

function settleHtml(st) {
  if (!st.items.length) return '<section class="card panel"><div class="empty">還沒有項目,沒有需要結算的金額。</div></section>';
  var b = balances(st.members, st.items), t = settle(st.members, st.items);
  var nets = st.members.map(function (m) {
    var x = b[m.id], cls = x.net > 0 ? "pos" : x.net < 0 ? "neg" : "";
    var label = x.net > 0 ? "該收回" : x.net < 0 ? "該付出" : "剛好";
    return '<div class="li"><div class="main"><b>' + esc(m.name) + (m.id === st.me ? ' <span class="chip">你</span>' : "") + '</b><span class="small muted">墊了 ' + fmt(x.paid) + " · 應分攤 " + fmt(x.owed) + "</span></div>" +
      '<span class="small muted">' + label + '</span><span class="amt ' + cls + '">' + fmt(Math.abs(x.net)) + "</span></div>";
  }).join("");
  var xfers = t.length ? t.map(function (x) {
    return '<div class="xfer"><b>' + esc(nameOf(st, x.from)) + '</b><span class="arrow">付給 →</span><b>' + esc(nameOf(st, x.to)) + '</b><span class="amt">' + fmt(x.amount) + "</span></div>";
  }).join("") : '<div class="empty">大家都剛好打平,不用轉帳。</div>';
  return '<section class="card panel"><h2>誰該付給誰</h2><div class="list">' + xfers + "</div>" +
    (t.length ? '<div class="btns" style="margin-top:12px"><button type="button" class="btn small" data-act="copy-settle">複製結算文字</button></div>' : "") +
    '</section><section class="card panel"><h2>每個人的收支</h2><div class="net">' + nets + "</div>" +
    '<p class="hint">每筆平均分給勾選的人,除不盡的零頭由成員名單前面的人多分 0.01。</p></section>';
}
function settleText(st) {
  var t = settle(st.members, st.items), total = st.items.reduce(function (s, it) { return s + it.amount; }, 0);
  return "【" + st.plan.name + "】分帳結算\n共 " + st.items.length + " 筆,合計 " + fmt(total) + "\n" +
    t.map(function (x) { return nameOf(st, x.from) + " → " + nameOf(st, x.to) + ":" + fmt(x.amount); }).join("\n") +
    "\n明細:" + planUrl(st.plan.code);
}

function membersHtml(st, open, isOwner) {
  var rows = st.members.map(function (m) {
    return '<div class="li"><div class="main"><b>' + esc(m.name) + "</b></div>" +
      (m.id === st.plan.owner ? '<span class="chip">建立者</span>' : "") + (m.id === st.me ? '<span class="chip">你</span>' : "") + "</div>";
  }).join("");
  var pub = isOwner && open
    ? '<label class="switch" style="margin:14px 0 0"><input type="checkbox" data-act="public"' + (st.plan.public ? " checked" : "") + '><span>允許非成員用連結瀏覽<br><span class="small muted">只能看,不能編輯</span></span></label>'
    : '<p class="small muted" style="margin:14px 0 0">公開瀏覽:' + (st.plan.public ? "開啟" : "關閉") + (isOwner ? "" : "(只有建立者能修改)") + "</p>";
  return '<section class="card panel"><h2>成員 ' + st.members.length + " / " + MAX_MEMBERS + '</h2><div class="list">' + rows + "</div>" + pub + "</section>" +
    (st.me ? accountHtml() : "");
}

// ---------- 新增 / 編輯項目 ----------
var dlg = document.getElementById("itemDlg"), form = document.getElementById("itemForm"), editing = null;
function openItem(it) {
  var st = cur; if (!st || !st.me) return;
  editing = it || null;
  document.getElementById("itemTitle").textContent = it ? "修改項目" : "新增項目";
  document.getElementById("itemErr").classList.add("hidden");
  form.title.value = it ? it.title : "";
  form.amount.value = it ? fmt(it.amount).replace(/,/g, "") : "";
  form.payer.innerHTML = st.members.map(function (m) { return '<option value="' + m.id + '">' + esc(m.name) + (m.id === st.me ? "(你)" : "") + "</option>"; }).join("");
  form.payer.value = it ? it.payer : st.me;
  var on = it ? it.split : st.members.map(function (m) { return m.id; });
  document.getElementById("splitWho").innerHTML = st.members.map(function (m) {
    return '<label><input type="checkbox" name="split" value="' + m.id + '"' + (on.indexOf(m.id) >= 0 ? " checked" : "") + ">" + esc(m.name) + "</label>";
  }).join("");
  var old = form.querySelector("[data-act=del]"); if (old) old.remove();
  if (it) {
    var del = document.createElement("button");
    del.type = "button"; del.className = "btn danger"; del.dataset.act = "del"; del.textContent = "刪除";
    form.querySelector(".btns").prepend(del);
  }
  dlg.showModal();
  if (!it) form.title.focus();
}
document.getElementById("itemCancel").addEventListener("click", function () { dlg.close(); });
document.getElementById("splitAll").addEventListener("click", function () {
  var boxes = form.querySelectorAll("[name=split]"), all = Array.prototype.every.call(boxes, function (b) { return b.checked; });
  boxes.forEach(function (b) { b.checked = !all; });
});
form.addEventListener("click", async function (e) {
  if (!e.target.closest("[data-act=del]") || !editing) return;
  if (!confirm("確定刪除「" + editing.title + "」?")) return;
  try { await store.deleteItem(cur.plan.code, editing.id); dlg.close(); say("已刪除"); }
  catch (x) { showErr(document.getElementById("itemErr"), x.message); }
});
form.addEventListener("submit", async function (e) {
  e.preventDefault();
  var err = document.getElementById("itemErr");
  var title = form.title.value.trim(), amount = toCents(form.amount.value);
  var split = Array.prototype.map.call(form.querySelectorAll("[name=split]:checked"), function (b) { return b.value; });
  if (!title) return showErr(err, "請填項目名稱");
  if (!(amount > 0)) return showErr(err, "金額要大於 0,最多兩位小數");
  if (!split.length) return showErr(err, "至少要勾一個人分攤");
  var it = { title: title, amount: amount, payer: form.payer.value, split: split };
  var btn = document.getElementById("itemSave"); btn.disabled = true;
  try {
    if (editing) await store.updateItem(cur.plan.code, editing.id, it);
    else await store.addItem(cur.plan.code, it, cur.me);
    dlg.close(); say(editing ? "已更新" : "已新增");
  } catch (x) { showErr(err, x.message); }
  btn.disabled = false;
});

// ---------- 事件 ----------
app.addEventListener("click", async function (e) {
  var a = e.target.closest("[data-act],[data-tab],a[data-code]");
  if (!a) return;
  if (a.dataset.code) { e.preventDefault(); return go(a.dataset.code); }
  if (a.dataset.tab) { tab = a.dataset.tab; return drawPlan(cur.plan.code, cur); }
  var act = a.dataset.act;
  if (act === "show-create" || act === "show-join") {
    document.getElementById("createForm").classList.toggle("hidden", act !== "show-create");
    document.getElementById("joinForm").classList.toggle("hidden", act !== "show-join");
    var f = document.getElementById(act === "show-create" ? "createForm" : "joinForm");
    f.querySelector("input").focus();
  }
  if (act === "google") doGoogle();
  if (act === "share") share(cur.plan.code, cur.plan.name);
  if (act === "add") openItem(null);
  if (act === "edit") openItem(cur.items.find(function (x) { return x.id === a.dataset.id; }));
  if (act === "copy-settle") {
    try { await navigator.clipboard.writeText(settleText(cur)); say("已複製,貼到群組就好"); }
    catch (x) { prompt("複製結算文字", settleText(cur)); }
  }
});
app.addEventListener("change", async function (e) {
  if (e.target.dataset.act !== "public") return;
  try { await store.setPublic(cur.plan.code, e.target.checked); say(e.target.checked ? "已開放瀏覽" : "已關閉公開瀏覽"); }
  catch (x) { e.target.checked = !e.target.checked; say(x.message, 4000); }
});

function route() {
  if (stopWatch) { stopWatch(); stopWatch = null; }
  clearInterval(tickTimer); cur = null; tab = "items";
  var code = codeFromUrl();
  if (code && validCode(code)) renderPlan(code); else renderHome();
}

(async function () {
  try {
    if (firebaseConfig.apiKey) {
      var m = await import("./split-store-firebase.js");
      store = m.createFirebaseStore(firebaseConfig);
    } else {
      store = (await import("./split-store-demo.js")).createDemoStore();
    }
    user = await store.start();
    route();
  } catch (x) {
    app.innerHTML = '<div class="card panel"><p class="err">無法啟動:' + esc(x.message) + "</p></div>";
  }
})();
