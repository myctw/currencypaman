# 分帳(split.html)Firebase 設定

沒設定前,分帳頁會以「示範模式」運作(資料只存在自己的瀏覽器)。照下面做完就能多人一起用。

1. 到 https://console.firebase.google.com 新增專案(Google Analytics 可以關掉)。
2. **Authentication** → 開始使用 → 登入方式:啟用「匿名」和「Google」。
   再到 Authentication → 設定 → 授權網域,加入 `blog.myctw.cc`。
3. **Firestore Database** → 建立資料庫 → 選「正式版模式」,位置選 `asia-east1`(台灣)。
4. Firestore → **規則**:把 repo 裡 `firestore.rules` 的內容整個貼上 → 發布。
5. Firestore → **TTL(存留時間)**:為下面每個集合群組各建一條政策,欄位都填 `deleteAt`:
   `plans`、`members`、`pins`、`uids`、`items`
   (計畫建立後第 34 天,也就是結束後 30 天,資料會自動刪除。)
6. 專案設定 → 一般 → 新增應用程式 → 網頁,把產生的 `firebaseConfig` 裡的
   `apiKey`、`authDomain`、`projectId`、`appId` 填進 `split-config.js`。

## 規則摘要

- 計畫建立起 4 天內可以新增、修改項目,之後唯讀。
- 最多 8 人;知道邀請碼才能查到計畫。
- 只有成員能新增項目;項目由新增的人或建立者修改、刪除。
- 建立者可切換「公開瀏覽」:開啟後非成員能看,但不能編輯。
- 換裝置:綁定過 Google 的直接登入;沒綁定的用「我之前加入過」+ PIN 認回。
