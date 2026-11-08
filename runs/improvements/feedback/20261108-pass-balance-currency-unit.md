# 2026-11-08 — Pass「餘額」槽位補上貨幣單位（自-improvement trace）

> 實作 `runs/decisions/2026-11-08-pass-balance-currency-unit.md` 的自我反省紀錄。
> 決策在 Decision Log，實作細節在 DEV LOG（`DEV/11-2026/1108-pass-balance-currency-unit.md`）。
> 本篇只回答一個問題：**這次過程中，有什麼下次該做得更好？**

## 起因（一句話）

Wallet 的「餘額」槽位送的是裸數字 `0`，讀者看不到單位。要補上單位，就會撞上「值從 number 變字串 → 模板宣告要同步 → 舊模板會 400」這條鏈。

## 過程中撞到的三件事

### 1. 計畫裡有一條待辦其實是「已滿足」

計畫 §3 寫「register 與 event PATCH 兩條路徑傳遞 template 的 currency 與 language」。實際查證後發現——**兩條路徑早就已經在傳了**（前一輪 multipass 工作鋪好的）。這個 todo 的實際剩餘工作只有 `mapFieldType` 對 `balance` 回 `'text'`，而那又因為 `HEADER_FIELD_TYPES` 是從 spec 推導的，**一行都不用改**。

**改進點**：計畫是在「讀到程式碼之前」寫的，所以對現況的描述可能過期。寫計畫時若先把「這個值現在是什麼狀態」查清楚，可以少寫一條待辦、也少一次「咦已經有了」的困惑。

### 2. 降級集合的元素型別：放寬成 `string` 是最省事、也是最差的答案

`TYPE_DOWNGRADED_TEXT_FIELDS` 是 `ReadonlySet<CardFieldKey>`，而 `balance` 是 header slot key，塞不進去。

第一反應是改成 `ReadonlySet<string>`——最省事。但那會讓整個集合失去型別保護：**任何字串都能塞進去，型別檢查不再提醒任何人**。

正解是引入 `HeaderSlotPasscreatorKey` union，並把 `HeaderSlotKindSpec.passcreatorKey` 從 `string` 收窄成它。代價是動到一個既有 interface 的型別，但收窄本身是淨收益（spec 打錯 key 變編譯錯誤）。

**改進點**：「型別放寬」跟「型別放寬但失去保護」長得像。前者有時是對的（真的需要），後者永遠不是。遇到時先問一句「放寬之後還剩下什麼保護」。

### 3. 改變既有行為時，「測試壞了」跟「測試的前提被改變了」要分清楚

`v3-pass-update.test.ts` 有一條測試斷言「沒有 sentinel 就不重試」，payload 是 `{ properties: { balance: 'x' } }`，上游回 400 `property: 'balance', message: 'must be a number'`。

`balance` 變成降級 key 之後，這條 payload 會重試 → 測試紅了。

**判斷關鍵**：這條測試斷言的是「payload 沒有可丟的 key 時不重試」。改動之後，`balance` **自己就是**可丟的 key——所以斷言的前提（`balance` 不是降級 key）不再成立，但**斷言的意圖**（沒有可丟的 key 就不重試）仍然有效。

處理方式：把 payload 換成 `phone`（非降級 key），意圖不變且仍然成立；同時**新增**一條回歸測試，專門斷言新行為。

**改進點**：
- 不要看到紅燈就直接改斷言。先問「**是實作錯了，還是這個測試隱含的前提被改變了？**」
- 這個 upstream 錯誤訊息（`must be a number` on `balance`）描述的正是我們正要保護的場景——**錯誤訊息常常比測試名稱更能說明預期行為**。

## 一個預覽特有的陷阱

預覽端原本存著**預先格式化的 demo 字串**（`'200元'` / `'R100'`）。這是**第二份真相來源**：

- 無法跟隨模板語言（TWD 卡的英文版在 Wallet 上是 `NT$ 0`，但預覽永遠只能顯示 `200元`）。
- 自帶一套單位規則，跟 runtime 的可以各自漂移。

改成存裸數字 + 渲染交給 `formatTierAmount` 之後，預覽與 Wallet 對同一組輸入產生**位元級相同**的字串。

**改進點**：任何「預覽值」如果是預先組裝好的字串，就已經是第二份真相來源了。預覽應該盡量餵**跟 runtime 相同的輸入**給**同一個函式**，而不是餵一個「看起來對」的字串。

這是 2026-11-08 multipass 那次修掉的**同一種 drift 的第二次出現**——第一次是 i18n 靜態示意值，這次是預先格式化的金額字串。**同一種病在半年內出現兩次，代表「預覽 vs runtime 對齊」需要常態化的檢查手段，不只是每次靠人記得。**

## 影響面

`balance` 是**四種餘額卡共用**的槽位（stamp / reward / cashback / multipass），所以影響面比 multipass 三槽位線大——**所有餘額卡的所有綁了 `balance` 的模板**都要重推 Step 8 才會顯示帶單位的餘額。重推前走 400 fallback：其他槽位照常同步，餘額槽位留空（degraded）。

不做 bulk PATCH——上游模板在 Passcreator 那一側，本 repo 改不到。

## 驗證

```
npm run typecheck --workspace=packages/shared   → exit 0
npm run typecheck --workspace=apps/backend      → exit 0
npm run typecheck --workspace=apps/frontend     → exit 0
npm test --workspace=packages/shared             → 891 passed (34 files)
npm test --workspace=apps/backend                 → 826 passed + 23 skipped (50 files)
npm test --workspace=apps/frontend                → 2081 passed (153 files)
npm run verify:i18n --workspace=apps/frontend     → 21 namespace / 42 locale 檔通過
npm run check:migrations --workspace=apps/backend → 22 migrations，無 drift
npm run check:oneoff                               → 通過
U+FFFD 掃描                                         → 0 命中
```

## 衍生 work item

- [ ] **P1**：餘額槽位的「貨幣金額」語意確認 — `stamp_card` 的 `balance` 綁到 `stampCount`（集點數），套上「元」之後讀起來是「集了 3 元」而不是「集了 3 點」。這是**既存語意問題**，本次只補單位沒有重新綁定。決策層另案處理。
- [ ] **P2**：`BALANCE_PREVIEW_AMOUNTS` 接真實會員餘額，變成 fallback。
- [ ] **P3**：「預覽 vs runtime 對齊」需要常態化檢查手段（目前靠人記得），避免同型 drift 第三次出現。
