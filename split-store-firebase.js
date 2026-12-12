// 分帳資料層:Firebase 版(Auth 匿名登入 + 可綁定 Google、Firestore 即時同步)
// 資料結構(每份文件都帶 deleteAt,讓 Firestore 的 TTL 到期自動刪除):
//   plans/{code}                    計畫:name, createdAt, deleteAt, public, owner(成員 id), memberCount
//   plans/{code}/members/{mid}      成員:name, joinedAt
//   plans/{code}/pins/{mid}         PIN 雜湊(任何人都讀不到,只給安全規則比對)
//   plans/{code}/uids/{uid}         這個登入身分是哪位成員:memberId, uid, hash
//   plans/{code}/items/{id}         分帳項目:title, amount(分), payer, split[], createdBy, createdAt, updatedAt
//   users/{uid}/plans/{code}        「我的計畫」清單
import { initializeApp } from "https://www.gstatic.com/firebasejs/13.4.0/firebase-app.js";
import {
  getAuth, onAuthStateChanged, signInAnonymously, GoogleAuthProvider,
  linkWithPopup, signInWithPopup, signInWithCredential, signOut
} from "https://www.gstatic.com/firebasejs/13.4.0/firebase-auth.js";
import {
  getFirestore, doc, collection, getDoc, getDocs, writeBatch, updateDoc, deleteDoc,
  onSnapshot, serverTimestamp, increment, Timestamp
} from "https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js";
import { PLAN_DAYS, KEEP_DAYS, newCode, newId, pinHash, StoreError } from "./split-store-util.js";

export function createFirebaseStore(config) {
  var app = initializeApp(config);
  var auth = getAuth(app);
  var db = getFirestore(app);
  var DAY = 864e5;

  function me() {
    var u = auth.currentUser;
    if (!u) return null;
    var g = u.providerData.find(function (p) { return p.providerId === "google.com"; });
    return { uid: u.uid, google: g ? (g.email || g.displayName || "Google") : null };
  }
  function ms(t) { return t && t.toMillis ? t.toMillis() : (t || Date.now()); }
  function planOut(code, d) {
    return { code: code, name: d.name, createdAt: ms(d.createdAt), public: !!d.public, owner: d.owner, memberCount: d.memberCount };
  }
  function wrap(e) {
    if (e instanceof StoreError) return e;
    if (e && e.code === "permission-denied") return new StoreError("denied", "沒有權限,計畫可能已滿、已過期或你不是成員");
    if (e && e.code === "unavailable") return new StoreError("offline", "連不上伺服器,請確認網路");
    return new StoreError("unknown", (e && e.message) || String(e));
  }
  async function myMember(code) {
    var s = await getDoc(doc(db, "plans", code, "uids", auth.currentUser.uid));
    return s.exists() ? s.data().memberId : null;
  }

  return {
    mode: "firebase",

    start: function () {
      return new Promise(function (resolve, reject) {
        var first = true;
        onAuthStateChanged(auth, function (u) {
          if (u) { if (first) { first = false; resolve(me()); } return; }
          signInAnonymously(auth).catch(function (e) { if (first) { first = false; reject(wrap(e)); } });
        });
      });
    },
    me: me,

    // 綁定 Google:原本的匿名身分升級成 Google 帳號,資料都保留。
    // 若這個 Google 帳號之前已在別台裝置綁過,改成直接登入那個帳號(回到那邊的計畫)。
    linkGoogle: async function () {
      var provider = new GoogleAuthProvider();
      try {
        await linkWithPopup(auth.currentUser, provider);
        return { switched: false, me: me() };
      } catch (e) {
        if (e.code === "auth/credential-already-in-use" || e.code === "auth/email-already-in-use") {
          var cred = GoogleAuthProvider.credentialFromError(e);
          await signInWithCredential(auth, cred);
          return { switched: true, me: me() };
        }
        if (e.code === "auth/popup-closed-by-user" || e.code === "auth/cancelled-popup-request") return null;
        throw wrap(e);
      }
    },
    // 已綁定 Google 的人在新裝置直接登入
    signInGoogle: async function () {
      try { await signInWithPopup(auth, new GoogleAuthProvider()); return me(); }
      catch (e) { if (e.code === "auth/popup-closed-by-user") return null; throw wrap(e); }
    },
    signOut: async function () { await signOut(auth); },

    myPlans: async function () {
      var s = await getDocs(collection(db, "users", auth.currentUser.uid, "plans"));
      var out = [];
      s.forEach(function (d) { out.push({ code: d.id, name: d.data().name, createdAt: ms(d.data().createdAt) }); });
      return out.sort(function (a, b) { return b.createdAt - a.createdAt; });
    },
    forgetPlan: function (code) { return deleteDoc(doc(db, "users", auth.currentUser.uid, "plans", code)); },

    createPlan: async function (o) {
      var uid = auth.currentUser.uid, mid = newId();
      var created = Date.now();
      var deleteAt = Timestamp.fromMillis(created + (PLAN_DAYS + KEEP_DAYS) * DAY);
      for (var tries = 0; tries < 5; tries++) {
        var code = newCode(), hash = await pinHash(code, mid, o.pin);
        var b = writeBatch(db);
        b.set(doc(db, "plans", code), { name: o.name, createdAt: serverTimestamp(), deleteAt: deleteAt, public: !!o.public, owner: mid, memberCount: 1 });
        b.set(doc(db, "plans", code, "members", mid), { name: o.nick, joinedAt: serverTimestamp(), deleteAt: deleteAt });
        b.set(doc(db, "plans", code, "pins", mid), { hash: hash, deleteAt: deleteAt });
        b.set(doc(db, "plans", code, "uids", uid), { memberId: mid, uid: uid, hash: hash, deleteAt: deleteAt });
        b.set(doc(db, "users", uid, "plans", code), { name: o.name, createdAt: serverTimestamp(), deleteAt: deleteAt });
        try { await b.commit(); return code; }
        catch (e) { if (e.code !== "permission-denied") throw wrap(e); } // code 撞號會被規則擋下,換一組再試
      }
      throw new StoreError("unknown", "建立失敗,請稍後再試");
    },

    // 用 code 查計畫(加入前預覽)
    peek: async function (code) {
      try {
        var p = await getDoc(doc(db, "plans", code));
        if (!p.exists()) return null;
        var ms_ = await getDocs(collection(db, "plans", code, "members"));
        var members = [];
        ms_.forEach(function (d) { members.push({ id: d.id, name: d.data().name, joinedAt: ms(d.data().joinedAt) }); });
        members.sort(function (a, b) { return a.joinedAt - b.joinedAt; });
        return { plan: planOut(code, p.data()), members: members, myMemberId: await myMember(code) };
      } catch (e) { throw wrap(e); }
    },

    join: async function (code, o) {
      var uid = auth.currentUser.uid, mid = newId();
      try {
        var p = await getDoc(doc(db, "plans", code));
        if (!p.exists()) throw new StoreError("notfound", "找不到這個計畫");
        var deleteAt = p.data().deleteAt, hash = await pinHash(code, mid, o.pin);
        var b = writeBatch(db);
        b.update(doc(db, "plans", code), { memberCount: increment(1) });
        b.set(doc(db, "plans", code, "members", mid), { name: o.nick, joinedAt: serverTimestamp(), deleteAt: deleteAt });
        b.set(doc(db, "plans", code, "pins", mid), { hash: hash, deleteAt: deleteAt });
        b.set(doc(db, "plans", code, "uids", uid), { memberId: mid, uid: uid, hash: hash, deleteAt: deleteAt });
        b.set(doc(db, "users", uid, "plans", code), { name: p.data().name, createdAt: p.data().createdAt, deleteAt: deleteAt });
        await b.commit();
        return mid;
      } catch (e) { throw wrap(e); }
    },

    // 換裝置:選「我是之前的某某」並輸入 PIN,由安全規則比對雜湊
    reclaim: async function (code, mid, pin) {
      var uid = auth.currentUser.uid;
      try {
        var p = await getDoc(doc(db, "plans", code));
        if (!p.exists()) throw new StoreError("notfound", "找不到這個計畫");
        var deleteAt = p.data().deleteAt, hash = await pinHash(code, mid, pin);
        var b = writeBatch(db);
        b.set(doc(db, "plans", code, "uids", uid), { memberId: mid, uid: uid, hash: hash, deleteAt: deleteAt });
        b.set(doc(db, "users", uid, "plans", code), { name: p.data().name, createdAt: p.data().createdAt, deleteAt: deleteAt });
        await b.commit();
        return mid;
      } catch (e) {
        if (e && e.code === "permission-denied") throw new StoreError("pin", "PIN 不正確");
        throw wrap(e);
      }
    },

    // 即時監看計畫;cb({plan, members, items, me, canRead, error})
    watch: function (code, cb) {
      var state = { plan: null, members: [], items: [], me: null, canRead: false }, subs = [], dead = false;
      function emit() { if (!dead) cb(Object.assign({}, state)); }
      myMember(code).then(function (mid) {
        if (dead) return;
        state.me = mid;
        subs.push(onSnapshot(doc(db, "plans", code), function (s) {
          if (!s.exists()) { state.plan = null; state.error = "notfound"; return emit(); }
          state.plan = planOut(code, s.data());
          // 不是成員、計畫又改成不公開時,項目讀不到
          if (!itemsSub) startItems();
          emit();
        }, function (e) { state.error = wrap(e).message; emit(); }));
        subs.push(onSnapshot(collection(db, "plans", code, "members"), function (s) {
          var arr = [];
          s.forEach(function (d) { arr.push({ id: d.id, name: d.data().name, joinedAt: ms(d.data().joinedAt) }); });
          state.members = arr.sort(function (a, b) { return a.joinedAt - b.joinedAt; });
          emit();
        }));
      }).catch(function (e) { state.error = wrap(e).message; emit(); });

      var itemsSub = null;
      function startItems() {
        if (!state.me && !(state.plan && state.plan.public)) { state.canRead = false; return; }
        itemsSub = onSnapshot(collection(db, "plans", code, "items"), function (s) {
          var arr = [];
          s.forEach(function (d) {
            var x = d.data();
            arr.push({ id: d.id, title: x.title, amount: x.amount, payer: x.payer, split: x.split, createdBy: x.createdBy, createdAt: ms(x.createdAt) });
          });
          state.items = arr.sort(function (a, b) { return a.createdAt - b.createdAt; });
          state.canRead = true;
          emit();
        }, function () { state.canRead = false; itemsSub = null; emit(); });
        subs.push(function () { if (itemsSub) itemsSub(); });
      }
      return function () { dead = true; subs.forEach(function (u) { u(); }); };
    },

    addItem: async function (code, it, mid) {
      try {
        var p = await getDoc(doc(db, "plans", code));
        var b = writeBatch(db);
        b.set(doc(db, "plans", code, "items", newId()), {
          title: it.title, amount: it.amount, payer: it.payer, split: it.split, createdBy: mid,
          createdAt: serverTimestamp(), updatedAt: serverTimestamp(), deleteAt: p.data().deleteAt
        });
        await b.commit();
      } catch (e) { throw wrap(e); }
    },
    updateItem: async function (code, id, it) {
      try { await updateDoc(doc(db, "plans", code, "items", id), { title: it.title, amount: it.amount, payer: it.payer, split: it.split, updatedAt: serverTimestamp() }); }
      catch (e) { throw wrap(e); }
    },
    deleteItem: async function (code, id) {
      try { await deleteDoc(doc(db, "plans", code, "items", id)); } catch (e) { throw wrap(e); }
    },
    setPublic: async function (code, on) {
      try { await updateDoc(doc(db, "plans", code), { public: !!on }); } catch (e) { throw wrap(e); }
    }
  };
}
