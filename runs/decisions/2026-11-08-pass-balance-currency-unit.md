# Decision：Pass「餘額」槽位補上貨幣單位（共用 `formatTierAmount`，`balance` 槽位型別降為 `text`）

## 背景

Wallet 上的「餘額」槽位（`balance`）在 runtime 送的是**裸數字**：

```ts
const value = snapshot.metrics[metric];
properties[spec.passcreatorKey] = value;   // → 0
result.storedValue = value;                 // → 0
```

讀者在卡片上看到的就是一個沒有單位的 `0`，跟同一張卡上其他「數值+單位」的槽位（例如折扣卡的 `10元` / `NT$ 10`、拜訪次數的 `12 次`）不一致。

### 現況（已驗證）

| 位置 | 現況 | 問題 |
|---|---|---|
| `packages/shared/logic/passFieldFormatter.ts::formatPassValues` | `balance` 分支寫入裸數字 | 沒有單位 |
| `packages/shared/constants/headerSlots.ts` | `balance` slot 的 `valueType` 是 `'number'` | 值一旦變成字串，舊模板宣告 `number` 會**整包 400** |
| `packages/shared/constants/card-fields.ts::TYPE_DOWNGRADED_TEXT_FIELDS` | 沒有 `balance` | 400 時沒有防護可丟，整包同步全掛 |
| `apps/frontend/.../passCardPreviewSlot.ts` | 用 `BALANCE_PREVIEW_AMOUNTS` 的**預先格式化字串**（`'200元'` / `'R100'`） | 預覽是**第二份真相來源**，無法跟隨模板語言，也無法跟 runtime 共用 formatter |

### 這個槽位的語意是「貨幣餘額」

舊版 mu-plugins 的 `可用餘額: $<amount>` 證實了語意。而且架構上 `HEADER_BALANCE_METRIC` 把四種餘額卡（stamp / reward / cashback / multipass）的 `balance` 槽位**各自綁到一個累積值 metric**——這是刻意與 `giftPoints`（點數，不是金額）分開的兩種 kind。

本次要解決的是**單位缺失**，不是 metric 綁定（那是帳務事實，屬另一個決策範圍）。

---

## 選項與決定

### 決定一：`balance` 槽位改用既有的 `formatTierAmount`，不新寫 formatter

| 候選 | 行為 | 結果 |
|---|---|---|
| A | 在 `passFieldFormatter` 裡新寫一套金額格式化 | 折扣卡已有的 `formatTierAmount` 就有 currency + language 的 exhaustiveness check；新寫第二套等於**新的 drift 點** |
| B | 把 `balance` 併進折扣線的 formatter 檔案重新導出一層 | `formatTierAmount` 本身**已經是**「數值+單位」的通用 formatter，語意完全吻合 |
| **C（採用）** | 直接呼叫 `formatTierAmount(value, currency, language)` | 餘額槽位與折扣金額槽位**共用同一支 formatter**，同一組 exhaustiveness 檢查 |

**決定：C。**

`formatTierAmount` 的輸出矩陣正好符合需求：

| currency | language | 輸出 |
|---|---|---|
| TWD | zh-TW | `0元` |
| TWD | en | `NT$ 0` |
| ZAR | 任何 | `R0` |

### 決定二：`storedValue` 維持數字，不跟著變字串

`result.storedValue` 是 Passcreator V3 契約裡的 `float`（`apps/backend/src/shared/lib/passcreator/v3-pass-types.ts`）。塞字串會違反上游型別契約，且 Wallet 右上角的儲值條**本來就會自己用貨幣格式呈現**。

**決定：header slot 與 `storedValue` 分開處理**——slot 是「數值+單位」的顯示字串，`storedValue` 是原始數值。兩者描述同一筆金額，但型別不同。

### 決定三：`balance` 槽位型別降為 `text`，併入 `TYPE_DOWNGRADED_TEXT_FIELDS`

值從 number 變成字串，模板端宣告必須同步，否則 Passcreator 以 400 拒絕整包 payload——持有者拿不到卡片。

**決定：沿用 2026-10-26 的 `∞` sentinel、2026-10-27 的折扣槽位與拜訪次數完全同一個安全模式**：

1. `headerSlots.ts` 的 `balance` slot `valueType` 由 `'number'` 改為 `'text'`（`giftPoints` 維持 `'number'`——點數不是金額）。
2. `balance` 併入 `TYPE_DOWNGRADED_TEXT_FIELDS`，讓 400 重試時把該欄位丟掉而不是整包失敗。

**衍生型別調整**：`TYPE_DOWNGRADED_TEXT_FIELDS` 原本是 `ReadonlySet<CardFieldKey>`，但 `balance` 是 **header slot key** 不是 card face field key，而 runtime 的 payload 是**兩個命名空間混在同一層扁平物件**（header slot 的值落在自己的 Passcreator key 上）。所以：

- `headerSlots.ts` 新增 `HeaderSlotPasscreatorKey` union 型別，並把 `HeaderSlotKindSpec.passcreatorKey` 從 `string` 收窄成這個 union——spec 裡打錯 key 變成編譯錯誤。
- 降級集合的 element type 改為 `ReadonlySet<CardFieldKey | HeaderSlotPasscreatorKey>`。

### 決定四：預覽改用同一組 formatter，移除預先格式化的 demo 字串

`BALANCE_PREVIEW_AMOUNTS` 原本存的是**預先渲染的字串**（`'200元'` / `'R100'`）。這有兩個問題：

1. **無法跟隨模板語言**——TWD 卡的英文版在 Wallet 上是 `NT$ 0`，但預覽永遠只能顯示 `200元`。
2. **自帶一套單位規則**，跟 runtime 的可以各自漂移。

**決定：改成存**裸數字**（`Record<Currency, number>`），渲染時交給 `formatTierAmount`。** 預覽與 Wallet 對同一組輸入就會產生**位元級相同**的字串。

demo 值保留原本的 1:0.5 匯率（TWD 200 ↔ ZAR 100），所以預覽外觀不變。

### 決定五：預覽的語言來源是**模板語言**，不是 app locale

預覽的 label 走 app locale（i18n），但**值**要跟 Wallet 一致，Wallet 用的是模板的 `settings.language`。

**決定：`HeaderRightSlotInputs` 加 `language`（optional，缺省 `'zh-TW'`，與 backend formatter 的 default 一致），由 `PassCardPreviewHeader` 從 store 的 `language` 帶入。** 與折扣槽位既有的 `templateLanguage` 來源一致。

### 決定六：不動 `giftPoints`，不動 metric，不動 DB

- `giftPoints` 是**點數**，不是金額——套貨幣單位會把「500 點」說成「500 元」。維持 `number`。
- `snapshot.metrics` 的 metric 是**帳務事實**（累積了多少钱／點／次），單位是**顯示層**的事。混進去會讓 snapshot 變成語言相關，而 snapshot 是要跨語言、跨模板存檔的帳本資料。
- 因此**不新增 migration**，snapshot schema 不改。

---

## 影響

| 影響 | 對象 |
|---|---|
| Shared | `packages/shared/logic/passFieldFormatter.ts` — `balance` 分支改呼叫 `formatTierAmount`<br>`packages/shared/constants/headerSlots.ts` — 新增 `HeaderSlotPasscreatorKey` union、`passcreatorKey` 型別收窄、`balance` slot `valueType` 改 `text`<br>`packages/shared/constants/card-fields.ts` — 降級集合 element type 放寬、`balance` 併入<br>`packages/shared/constants/balancePreview.ts` — demo 值改存裸數字 |
| Backend | `apps/backend/src/modules/pass-templates/services/passTemplateMapping.ts` — 型別註解同步（`mapFieldType` 本身**不需要改**：它讀的 `HEADER_FIELD_TYPES` 是從 spec 推導的）<br>`apps/backend/src/shared/lib/passcreator/v3-pass.ts` — 兩處 drop 檢查的 cast 放寬 |
| Frontend | `apps/frontend/.../CardPreview/passCardPreviewSlot.ts` — `balance` 分支改走 `formatTierAmount`、`HeaderRightSlotInputs` 加 `language`<br>`apps/frontend/.../CardPreview/PassCardPreviewHeader.tsx` — 從 store 帶 `language` |
| DB | **無** — 不新增 migration，metric 與 snapshot schema 不變 |

### 已知限制

1. **既有模板必須重推 Step 8 才會顯示帶單位的餘額。** 在此之前 runtime 靠 400 fallback 保護：其他槽位照常同步，餘額槽位留空（degraded）。**不做 bulk PATCH**（上游模板在 Passcreator 那一側，本 repo 改不到）。
2. **`balance` 的 metric 綁定仍各卡不同**（stamp → `stampCount`、reward → `pointsBalance`、cashback → `spendAccumulated`）。本次只補單位，不重新定義語意——那是帳務層決策，另案處理。
3. **降級集合的 element type 放寬到 header slot key** 後，`v3-pass.ts` 的兩處 cast 也跟著放寬。runtime payload 仍是單一扁平物件，兩種命名空間共用同一個 drop 機制。

### Out of scope

- 不重新定義 `HEADER_BALANCE_METRIC` 的 metric 綁定。
- 不做既有模板的 bulk PATCH 補發。
- 不把 `giftPoints` 改成貨幣單位（語意不同）。

---

## 參照

- `runs/decisions/2026-11-08-multipass-runtime-fields.md` — Multipass 三槽位線（本計畫沿用同一形狀：共用 formatter + 降級 + 400 fallback）
- `runs/decisions/2026-10-27-visit-count-unit-display.md` — 拜訪次數線（同一個「runtime 值決定模板型別」安全模式）
- `runs/decisions/2026-10-27-pass-holder-spend-and-discount-tier.md` — 折扣等級線（`formatTierAmount` 的出處）
- `runs/decisions/2026-10-26-pass-unlimited-expiry-slot.md` — `∞` sentinel（降級集合的起源）
- `packages/shared/logic/spendTier.ts` — `formatTierAmount`（本計畫直接沿用）
- `DEV/11-2026/1108-pass-balance-currency-unit.md` — 本次的 DEV LOG

---

## 勘誤（2026-11-10）

> 本節由 `runs/decisions/2026-11-10-pass-balance-metric-split.md` 追加。**上方原文保留不改寫**，僅標記錯誤前提。

### 錯誤前提：「Wallet 右上角的儲值條」不存在

本檔「決定二」原文寫道：

> `result.storedValue` 是 Passcreator V3 契約裡的 `float`……且 Wallet 右上角的儲值條**本來就會自己用貨幣格式呈現**。

**後半句是憑空想像的產品表面。** 2026-11-10 的全 repo 搜尋查證結果：

| 位置 | 查證結果 |
|---|---|
| `apps/frontend/**` | 唯一的 `storedValue` 是 `useStorage.ts` 的 localStorage state，與 Passcreator 無關 |
| `apps/backend/src/**` | 只有三處**寫入 / 轉送**，沒有任何**讀者** |
| `packages/shared/**` | 只有 formatter 的寫入端 |
| `fixtures/passcreator/v3/v3-list.json` | 每筆 pass 都帶 `storedValue` —— 這是**上游資料形狀**，不代表 SAOME 模板有綁定它 |

SAOME **沒有儲值條這個 surface**。`storedValue` 從未被任何 UI 讀取，它是一條寫了沒人看的 payload。

### 兩點修正

1. **本檔「決定二」的前半句仍然正確** —— `storedValue` 的上游型別確實是 `float`，塞字串會違反上游契約。型別判斷沒錯，錯的是「它是為了給儲值條用」這個理由。
2. **「已知限制」第 2 條的敘述已過時** —— 該條說 `balance` 的 metric 綁定「仍各卡不同（stamp → `stampCount`、reward → `pointsBalance`、cashback → `spendAccumulated`）」。2026-11-10 起已改為四個專屬貨幣 metric（`stampBalance` / `rewardBalance` / `multipassBalance` / `cashbackBalance`），詳見新 Decision Log。

### 對本檔決策的影響

- 「決定一 / 決定三 / 決定四 / 決定五 / 決定六」**全部不受影響**——共用 `formatTierAmount`、`balance` slot 降為 `text`、併入降級集合、預覽改用共享 formatter、預覽語言來源是模板語言、不動 `giftPoints`。這些都建立在「餘額槽位顯示的是貨幣金額」這個**正確**前提上。
- 只有「決定二」的理由敘述是錯的。2026-11-10 的新決策把 `storedValue` **完整移除**（三層：型別 / payload 組裝 / read-back 比對），因為它沒有任何讀者。

### 教訓

上游 API 回應的欄位形狀**不等於**自家有對應的 UI surface。「上游有這個欄位，所以我們要送這個欄位」是一個會自我強化的錯誤推理鏈——它讓 write-only payload 看起來像功能需求。

詳見 `runs/improvements/feedback/20261110-upstream-payload-shape-is-not-a-ui-surface.md`。
