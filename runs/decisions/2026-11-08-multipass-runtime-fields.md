# Decision：Multipass 三槽位（Cumulative / Reward / To Next Tier）送「數值+單位」打包字串，初始派發值由模板階梯推導

## 背景

Multipass 卡的三個 face 槽位在 runtime **完全沒有實作**：

| 槽位 | 讀者看到的意義 | 綁在 Step 3 的左右槽後，Wallet 上的實際狀況 |
|---|---|---|
| `multipassCompleted` | 累積已滿幾次（Cumulative） | **空白** |
| `multipassRewardContent` | 獎勵內容（Reward） | **空白** |
| `multipassPointsToNextTier` | 距離下個等級還差幾次（To Next Tier） | **空白** |

根因在 `packages/shared/logic/passFieldFormatter.ts::FACE_FIELD_METRIC`：這張 map 的語意是「**裸 metric 讀取**」，三個 key 都不在 map 裡，所以 `formatPassValues` 的 generic loop 直接跳過——就算 tenant 在 Step 3 把 slot 綁起來，Passcreator 也收不到任何值。

同時，**編輯器預覽**對這三個槽位用的是**第二份獨立真相來源**：

- `multipassCompleted` / `multipassPointsToNextTier` → i18n 靜態示意字串（`1次` / `2次集滿`）
- `multipassRewardContent` → i18n 金額模板（`amountFormatTWD` / `amountFormatZAR` / `percentFormat`）

這兩份來源**已經互相不一致**：zh-TW 的 ZAR 模板產出 `R10折扣`，而 Wallet 端若照同一個語系走會是 `R10 off`——貨幣標記被當成「需要翻譯的單位」了。

### 現況（已驗證）

| 位置 | 現況 | 問題 |
|---|---|---|
| `passFieldFormatter.ts::FACE_FIELD_METRIC` | 三個 key 皆不存在 | 整包不輸出 → 槽位空白 |
| `packages/shared/constants/card-fields.ts` | 三個 key 皆 `semanticType: 'number'` | 值一旦變成打包字串，舊模板宣告 `number` 會**整包 400** |
| `apps/frontend/.../passCardPreviewSlot.ts` | 靜態 i18n 示意值 + 金額模板 | 預覽與 Wallet 是**兩個來源**，可各自漂移 |
| `passValueService.ts::SyncValuesInput` | 沒有 tier ladder | PATCH 路徑無法重現發行路徑的推導 |

折扣等級線（`runs/decisions/2026-10-27-pass-holder-spend-and-discount-tier.md`）與拜訪次數線（`runs/decisions/2026-10-27-visit-count-unit-display.md`）已經把整個形狀建好了：`spendTier.ts` / `visitCount.ts` formatter + semanticType 降級 + `TYPE_DOWNGRADED_TEXT_FIELDS` 400 fallback。本次沿用同一形狀，只是換一個槽位家族。

---

## 選項與決定

### 決定一：新增獨立的 `logic/multipassTier.ts`，不合併進 `spendTier.ts`

| 候選 | 行為 | 結果 |
|---|---|---|
| A | 把 multipass 階梯塞進 `spendTier.ts` | 折扣線的 resolver 被綁到 multipass 契約——折扣的 coupon / gift / reward 路徑都依賴它，multipass 規則一改，折扣線就跟著動 |
| B | 塞進 `packages/shared/constants/` | 裡面放的是**常數**，不是**推導邏輯**；階梯解析需要排序、門檻比較 |
| **C（採用）** | 新增 `packages/shared/logic/multipassTier.ts` | 純函式 leaf module；multipass 的單位是「次」不是貨幣，獎勵形狀是 per-tier `rewardType` + `rewardValue` 不是單一百分比——本來就是不同業務概念 |

**決定：C。**

### 決定二：單位字寫在 shared logic leaf module，不進 shared/i18n 字典

與拜訪次數線同一個理由，且更強：

- **後端**送出 Wallet payload 時解析的是**模板語言**（`settings.language`）——一張英文卡的讀者不懂中文。
- **前端預覽**解析的是 **app locale**（讀者當下的 UI 語言）。

兩邊的輸入本來就不同。放進 shared i18n 字典的話，每個消費端仍要自己「挑語言 + 拼字串」，拼接點不同就是 drift 點。放成 `formatMultipassCompleted(count, language)` 這種**純函式**，兩個消費端呼叫**同一個函式**、餵**同一個語言值**（模板語言），漂移在結構上不可能發生。

而 `language` 加進語言分支（`switch`）而非三元運算子：新增語系會變成**編譯錯誤**（exhaustiveness check）而不是 runtime 的 `undefined`。

### 決定三：三條「To Next Tier」規則收斂成一個表達式

規格上原本是三條分支：

- **3-1** 第一階 `stampsNeeded = n > 0` → 輸出 `n`（要滿 n 次才取得第一階資格）
- **3-2** 第一階 `n = 0` 且**沒有**第二／三階 → 輸出 `0`（持有 pass 即有第一階資格）
- **3-3** 第一階 `n = 0` 且有下一階（`stampsNeeded = m`）→ 輸出 `m - 0 = m`

**決定：不寫三個 `if`，改成「next tier = 最低的未達門檻」。**

`resolveMultipassTier()` 排序階梯後，「next」是**第一個 `stampsNeeded > stampCount` 的階**。三條規則自然從這個定義掉出來：

| 情況 | 階梯 | stampCount | next | 差距 |
|---|---|---|---|---|
| 3-1 | `[n=3, m=8]` | 0 | n=3 | 3-0 = **3** ✅ |
| 3-2 | `[n=0]` | 0 | 無（全部達標） | **0** ✅ |
| 3-3 | `[n=0, m=2]` | 0 | m=2 | 2-0 = **2** ✅ |

這個定義**同時**涵蓋了非初始狀態：持有者已集 1 次、下一階門檻 2 → 差距 1。規格原本只定義初始派發值，但同一個函式自然涵蓋 runtime 更新，Scanner 事件語意不需要另外寫。

**階梯排序依 `stampsNeeded` 升序，不依陣列位置**——Step 6 編輯器可讓 tenant 重排階梯順序。

### 決定四：Reward 描述的是**第一階**，不是持有者當前所在的階

`multipassRewardContent` 顯示在卡片正面，是「這張卡給的獎勵」，不是「你目前拿到的獎勵」。所以取 `tiers[0]`，而不是 `resolved.current`。

這也讓 3-2 情境（只有一階、門檻 0）有明確語意：正面寫的就是新戶禮。

### 決定五：三個槽位的 `semanticType` 由 `number` 降為 `text`，併入 `TYPE_DOWNGRADED_TEXT_FIELDS`

值變成打包字串後，模板端必須宣告 `text`，否則 Passcreator 會拒絕。

**決定：降級 + 併入既有降級集合。** 這是 2026-10-26 的 `∞` sentinel、2026-10-27 的折扣槽位與拜訪次數**完全同一個安全模式**：runtime 要送的值決定模板端宣告什麼型別。

同時在 `passFieldFormatter` 的 generic loop 加上 **defence-in-depth 的 skip**（`MULTIPASS_FACE_FIELDS`）：這三個 key 依設計不在 `FACE_FIELD_METRIC`，所以 loop 本來就跳過它們——但萬一未來有人把它們加回 map，generic loop 就會用**裸數字覆蓋掉格式化字串**。skip 讓那個未來變更不可能靜默發生。

### 決定六：PATCH 路徑必須重現發行路徑的每一個輸入

`applyPassEvent` 的 sync target 若不帶 tier ladder，事件 PATCH 就無法重現發行時的「Reward」與「To Next Tier」推導——**同一張卡的兩個請求形狀不同**。

**決定：`PassEventSyncTarget` / `SyncValuesInput` 加 `multipassTiers`，`applyPassEvent` 轉傳。** 與拜訪次數線補上 `language` / `currency`、折扣線補上 `discountTier` 是同一個道理。

### 決定七：預覽改用同一組 shared formatter，並移除 i18n 的值

預覽改為 `formatMultipassCompleted(0, templateLanguage)` / `formatMultipassPointsToNextTier(gap, templateLanguage)` / `formatMultipassRewardContent(firstTier, currency, templateLanguage)`。

**label 仍走 i18n**（label 跟 app locale），**value 走 shared formatter**（value 跟模板語言）。

i18n 字典裡的三個 `value` 與三個金額／百分比模板**全部移除**——留著就是保留第二個來源，那正是漂移的來源。

預覽沒有持有者，所以 stampCount 取 **0**：那正是 pass 第一次 render 時的狀態。

### 決定八：不動 metric 與 DB

`snapshot.metrics.stampCount` 維持整數，snapshot schema 不改，**不新增 migration**。

理由跟拜訪次數線一樣：metric 是**帳務事實**（集了幾次），「次」是**顯示單位**。混進去會讓 snapshot 變成語言相關，而 snapshot 是要跨語言、跨模板存檔的帳本資料。

---

## 影響

| 影響 | 對象 |
|---|---|
| Shared | 新增 `packages/shared/logic/multipassTier.ts`（resolver + 三個 formatter + normaliser）<br>新增 `packages/shared/logic/multipassTier.test.ts`<br>`packages/shared/logic/passFieldFormatter.ts` — 新增 multipass 分支、`multipassTiers` input、`MULTIPASS_FACE_FIELDS` skip<br>`packages/shared/constants/card-fields.ts` — 三個 key 降級為 `text`、併入 `TYPE_DOWNGRADED_TEXT_FIELDS`<br>`packages/shared/logic/index.ts` + `packages/shared/package.json` — barrel / exports |
| Backend | `apps/backend/src/modules/pass-templates/services/passRegistrationService.ts` — 解析 template 階梯並傳入<br>`apps/backend/src/modules/pass-templates/services/passValueService.ts` — `PassEventSyncTarget` / `SyncValuesInput` 加 `multipassTiers` 並轉傳 |
| Frontend | `apps/frontend/.../CardPreview/passCardPreviewSlot.ts` — 三個槽位改走 shared formatter、移除靜態示意值<br>`apps/frontend/.../CardPreview/PassCardPreviewBody.tsx` / `PassCardPreview.tsx` / `PreviewWrapper/*` / `CardBuilderEditorPreview.tsx` — `firstMultipassRewardType` / `firstMultipassRewardValue` 這對 props 換成 `multipassTiers`<br>`apps/frontend/src/i18n/locales/passCard.{zh-TW,en}.ts` — 移除三個 value 與三個金額模板 |
| 設定 | `apps/backend/vitest.config.ts` / `apps/frontend/vitest.config.ts` / `apps/frontend/vite.config.ts` — 新增 `@saome/shared/logic/multipassTier` 顯式別名（Rule 016 九個 surface 同步）|
| DB | **無** — 不新增 migration，沿用既有 `stampCount` metric |

### 已知限制

1. **既有模板必須重推 Step 8 才會顯示這三個槽位。** 在此之前 runtime 靠 400 fallback 保護：其他槽位照常同步，這三個槽位留空（degraded）。**不做 bulk PATCH**（上游模板在 Passcreator 那一側，本 repo 改不到）。
2. **`multipassCompleted` 的語意是「已集滿次數」，用 `stampCount` 近似。** 嚴格來說「集滿 n 次」與「累積 n 個章」在 Scanner 規則確定前不是同一件事（`runs/plans/2026-10-24-pass-scanner-event-semantics.md` 仍 blocked）。本次取 `stampCount` 是因為它是唯一既有的可寫入數值。
3. **階梯有損壞列時整列丟棄，不修補。** `normalizeMultipassTiers` 遇到缺 `rewardType` / 非有限門檻 / 非有限獎勵值的列會**丟棄**該列——降級成較短的階梯是安全方向（不會讓持有者「永遠達不到」或「假裝已達到」）。被丟棄的那一階不會出現在正面。
4. **`Reward` 槽位在沒有可用階梯時輸出空字串**，不是 `'—'`。因為「這個模板沒有設定獎勵」跟「這個值無法格式化」是兩件事。

### Out of scope

- 不做 Scanner 事件消費（`stampCount` 每次 +1 的觸發時機留待 Scanner 規格）。
- 不做既有模板的 bulk PATCH 補發。
- 不動 `totalStamps` / `stampsRemaining` / `availableRewards` 三個 stamp 家族槽位（各有獨立語意，另案處理）。

---

## 參照

- `runs/decisions/2026-10-27-visit-count-unit-display.md` — 拜訪次數線（本計畫沿用同一形狀）
- `runs/decisions/2026-10-27-pass-holder-spend-and-discount-tier.md` — 折扣等級線（同型）
- `runs/decisions/2026-10-26-pass-unlimited-expiry-slot.md` — `∞` sentinel（同一個「runtime 值決定模板型別」安全模式）
- `packages/shared/logic/spendTier.ts` — `formatTierAmount`（formatter 先例）
- `packages/shared/logic/visitCount.ts` — `formatVisitCount`（formatter 先例）
- `DEV/11-2026/1108-multipass-runtime-fields.md` — 本次的 DEV LOG
