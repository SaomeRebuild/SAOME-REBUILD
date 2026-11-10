# 2026-11-10 — 上游 payload 形狀 ≠ 自家 UI surface（`storedValue` 的寫了沒人看）

> 實作 `runs/decisions/2026-11-10-pass-balance-metric-split.md` 的自我反省紀錄。
> 決策在 Decision Log，實作細節在 DEV LOG（`DEV/11-2026/1110-pass-balance-metric-split.md`）。
> 本篇回答：**這次過程中，有什麼下次該做得更好？**

## 起因（一句話）

前一版計畫要把 Passcreator 的 pass-level `storedValue` 從「型別 + payload + read-back」三層砍掉，理由寫的是「Wallet 右上角有儲值條，移除後該 strip 會停滯在上次同步值，與 header 的 `0元` 互相矛盾」。

**那個儲值條不存在。** SAOME 從來沒有這個 UI surface。

## 事故鏈

### 1. 一個想像出來的產品表面，撐起了整條決策理由

2026-11-08 的 Decision Log「決定二」原文：

> `result.storedValue` 是 Passcreator V3 契約裡的 `float`（`apps/backend/src/shared/lib/passcreator/v3-pass-types.ts`）。塞字串會違反上游型別契約，且 Wallet 右上角的儲值條**本來就會自己用貨幣格式呈現**。

前半句查證後完全正確——上游型別確實是 `float`。後半句**沒有任何依據**。

這個想像出來的表面，讓後續的推理鏈整條走歪：

| 原本的推理 | 實際 |
|---|---|
| 「移除 `storedValue` 會讓 Wallet 儲值條停滯」 | 沒有儲值條 |
| 「儲值條會與 header 的 `0元` 互相矛盾」 | 沒有儲值條，不會矛盾 |
| 「所以移除要留一個 dead path 比較安全」 | 沒有讀者，砍掉就是乾淨 |
| 「未來 Scanner 餵新 metric 後會自然收斂」 | 不需要收斂，因為從來就沒分叉 |

### 2. 「上游回應有這個欄位」被當成「我們要送這個欄位」

決策理由裡隱含的推理是：Passcreator V3 的 pass 物件有 `storedValue` 欄位 → 所以 SAOME 應該送它。

實際查證：

```
fixtures/passcreator/v3/v3-list.json  ← 每筆 pass 都帶 "storedValue"
```

這是**上游回應的資料形狀**。上游有這個欄位，不代表 SAOME 的模板綁定了它，更不代表 SAOME 有任何畫面顯示它。

**寫了沒人看。** 三個寫入點、零個讀取點：

```
packages/shared/logic/passFieldFormatter.ts   → result.storedValue = value   （寫）
apps/backend/.../v3-pass.ts                    → runtimeData.storedValue = …  （轉送）
apps/backend/.../v3-pass.ts                    → read-back 比對               （自我驗證）
apps/frontend/**                               → 唯一的 storedValue 是 useStorage.ts 的 localStorage state
```

### 3. 真正的問題被「已知行為變更」掩蓋

前一版計畫的「已知行為變更」段落寫：

> 移除 `storedValue` 後該 strip 停滯在上次同步值，會與 header 的 `0元` 互相矛盾；此矛盾會在 Scanner `metric_delta` 開始餵新 metric 後自然收斂。

這段話描述的「矛盾」在 production 從未發生過——因為沒有 strip。**把一個不存在的矛盾寫進「已知行為變更」，會讓 reviewer 覺得這是刻意接受的代價，而不是需要追查的錯誤前提。**

真正被這個錯誤前提蓋住的，是**實際存在**的語意錯配：header 餘額槽位讀的是計數型 metric（`stampCount = 11`），卻用貨幣 formatter 渲染成 `11元`。這個問題才是 2026-11-08 補單位之後最該被看見的。

## 改進點

### A. 「移除一個欄位」之前，先問「誰在讀它」

移除欄位的決策理由應該是一個**讀者清單**（誰讀、讀到什麼、移除後畫面變什麼），而不是「移除後會不會跟別的東西矛盾」。

如果讀者清單是空的，那就是乾淨移除——不需要找理由保留，也不需要寫「已知行為變更」。

**可操作的檢查**：

```
rg -n "storedValue" --glob '!fixtures/**' .
```

把 `fixtures/` 排除掉——那是最容易讓人誤以為「有人讀」的來源。

### B. 上游資料形狀 ≠ 自家需求

「上游 API 有這個欄位」跟「我們需要這個欄位」是兩件事。中間隔著一個必須回答的問題：**我們的哪個畫面會顯示它？**

回答不出來 → 不送。

這個判斷在 SAOME 已經出現過一次反面教材（2026-10-26 `card-builder-step8-i18n-object-key` 的 i18n drift：預覽與 Wallet 各有一份 key），本篇是同一個家族的第二次：預覽與 runtime 各有一份**真相**。

### C. 「已知行為變更」段落裡的每一句都要能指到一個實際存在的畫面

寫不出「使用者會在哪裡看到什麼不一樣」的敘述，就不該出現在「已知行為變更」裡——它應該出現在「前提查證」裡。

本篇的自省：**前一版計畫在寫「已知行為變更」的時候，其實是在把一個沒查證過的想像寫成了既成事實。** 寫的時候甚至沒有停頓去問「等等，Wallet 有儲值條這件事我是從哪裡知道的」——答案是「我從來沒查過，是上一輪計畫裡寫的，而上一輪也是我寫的」。

### D. 上游的錯誤訊息比自己的測試名稱更可靠

這次讀上游 Passcreator 文件確認 `storedValue` 的型別是 `float` 時，注意到同一份文件也描述了 Wallet 端的呈現方式——但那描述的是 **Passcreator 自己的 Wallet app**，不是 SAOME 整合到的那個 Wallet 介面。

**上游文件描述的是上游產品的行為，不是我們產品的行為。** 這是同一個陷阱的第四種變體（前面三種：上游資料形狀 / 上游型別契約 / 上游 Wallet app）。

### E. 「用某個 API 的語意做安全性保證」之前，先 probe 一次

這次 code review 抓到一個**寫了四處的錯誤敘述**：migration 檔頭註解、`.applied-migrations.json` 的 registry 註記、Decision Log 決定四、DEV LOG migration 段落，四處都寫「`jsonb_set` 只補缺 key、既有 key 不動」。

實測是錯的：

```
jsonb_set('{"stampBalance":500}', '{metrics,stampBalance}', '0'::jsonb, true)
  → {"stampBalance":0}
```

`create_if_missing` 只控制「path 不存在時要不要建立」，path 已存在時它**取代**該值。

這次資料沒有受損（probe 確認 0 列非零餘額、0 列部分 key 集合），因為這個 migration 的 WHERE 子句只挑「四個 key 全缺」的 row，而四個 metric 是全新發布的、沒有任何 writer 寫過它們。**安全性完全建立在這個巧合前提上**，而四處文件卻寫成了 API 本身的保證。

**教訓**：把安全性綁在某個 API 的行為上時，那個行為必須是 probe 過的，不能靠記憶寫。特別是「這個函式是 additive 的」這種-sounding 直覺——`jsonb_set` 聽起來像「set 這條 path」，直覺上很容易誤以為它不動既有值，但它就是 `SET`，不是 `INSERT`。

而且這個錯誤要記成**四處**（migration、registry、Decision Log、DEV LOG）才會讓文件看起來「已經查證過」——重複寫同一個未查證的斷言會製造查證過的假象。

### F. 型別 drift 守衛要放在「真的會被檢查」的地方

`PasscreatorPassValues` 在 shared 與 backend 各宣告一份。第一版的 drift 守衛寫在 conformance 測試檔裡，但 backend 的 `tsconfig.json` 有：

```json
"exclude": ["**/*.test.ts"]
```

**測試檔根本不會被 `tsc --noEmit` 檢查**——守衛寫在那裡等於沒有寫。而且守衛內容本身是拿自己剛建的 literal 比對自己，抓不到任何 drift。

**教訓**：加型別守衛前先確認那個檔案**在 typecheck 的涵蓋範圍內**。`src/**/*.ts` 在、`**/*.test.ts` 不在。

**附帶**：守衛的強度也重要。「雙向可賦值」（`A extends B && B extends A`）抓不到多出來的**選用**欄位——另一邊只是讀到 `undefined` 而已。要用精確的 `keyof` 比對才抓得到。

## 影響面

`storedValue` 移除**不產生任何使用者可見的行為變更**——這正是「乾淨移除」的安全基礎，也是這條決策最終敢把三層全砍（不留永遠 `undefined` 的 dead path）的理由。

真正有可見變更的是同一個 commit 裡的 metric 拆分：既有 **reward / cashback / stamp / multipass** 持卡人的 header 餘額都變成 `0元`（新 metric 初始 0）。既有數值仍留在卡面欄位不動。

（stamp / multipass 是從前顯示「被誤當成金額渲染的蓋章次數」——`stampCount = 11` → `11元`——那本來就是單位錯配的錯誤呈現。）

另外，code review 階段修掉的三個問題裡，有一個是**真的會影響資料正確性**的：reducer 的 `registered` 分支原本是覆蓋寫法，拆分前寫入的 legacy event 只帶六個 key，覆蓋會讓四個 balance key 從 snapshot 消失，之後的 `metric_delta` 會算出 `NaN`。

## 參照

- `runs/decisions/2026-11-10-pass-balance-metric-split.md` — 決策層（含「前提修正」段落）
- `runs/decisions/2026-11-08-pass-balance-currency-unit.md` — 前置決策，末尾有本次追加的勘誤段落
- `DEV/11-2026/1108-pass-balance-currency-unit.md` — 前置 DEV LOG，末尾有本次追加的勘誤段落
- `runs/plans/2026-11-08-pass-balance-currency-unit.md` — 前置計畫，末尾有本次追加的勘誤段落
- `runs/improvements/feedback/20261026-cardbuilder-step8-i18n-object-key.md` — 同一家族的「預覽 vs runtime 兩份真相」前例
