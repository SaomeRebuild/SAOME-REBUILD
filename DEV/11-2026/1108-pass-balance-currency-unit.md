# 2026-11-08 — Pass「餘額」槽位補上貨幣單位（裸數字 → 數值+單位，共用 `formatTierAmount`）

> 本檔是「餘額槽位補單位」實作的 DEV LOG（實作層）。
> 決策層敘述見 `runs/decisions/2026-11-08-pass-balance-currency-unit.md`（背景 / 選項與決定 / 影響）。
> 本檔責任是「改了什麼、驗證輸出、已知限制、後續 work item」。
> 實作計畫：`C:\Users\user\.cursor\plans\balance-currency-unit_968575f1.plan.md`（7 個 todo）。

## Metadata

- **日期**：2026-11-08
- **作者**：SAOME 開發者（Cursor agent session）
- **計畫**：`balance-currency-unit_968575f1.plan.md`（7 個 todo，全部 completed）
- **狀態**：程式碼 + 文件寫在 working tree，本次 session **commit**
- **規則 / skill 觸發**：Rule 000（模組化設計）、Rule 001（方法論 + Decision Log）、Rule 003（TDD）、Rule 006（完工前驗證）、Rule 011（開發紀錄）、Rule 019（schema contract drift）、Rule 023（shared package 邊界）、Rule 027（postgres dynamic query / workerd JSON）、Rule 032（jsonb merge）、Rule 038（context budget）、Rule 039（PowerShell-free authoring）、Rule 040（檔案寫入工具優先序）、`saome-dev-logging` skill

---

## 一句話總結

**Wallet 的「餘額」槽位送的是裸數字 `0`，讀者看不到單位。本次把它改成「數值+單位」字串（`0元` / `NT$ 0` / `R0`），直接呼叫折扣卡金額槽位既有的 `formatTierAmount`；因為值從 number 變成字串，模板宣告必須同步降為 `text`，所以 `balance` 併入既有的 400 降級集合；編輯器預覽原本存著**預先格式化的 demo 字串**（第二份真相來源），改存裸數字後跟 runtime 共用同一支 formatter。**

| 面向 | 改動 | 落地位置 |
|---|---|---|
| Runtime 派發 | `balance` 分支改呼叫 `formatTierAmount` | `packages/shared/logic/passFieldFormatter.ts` |
| 模板欄位型別 | `balance` slot `number` → `text`，併入降級集合 | `packages/shared/constants/headerSlots.ts`、`card-fields.ts` |
| 型別收窄 | 新增 `HeaderSlotPasscreatorKey` union，`passcreatorKey` 從 `string` 收窄 | `packages/shared/constants/headerSlots.ts` |
| 預覽 | demo 值改存裸數字，渲染交給同一支 formatter | `packages/shared/constants/balancePreview.ts`、`apps/frontend/.../passCardPreviewSlot.ts` |
| 預覽語言 | `HeaderRightSlotInputs` 加 `language`，由 store 帶入 | `apps/frontend/.../PassCardPreviewHeader.tsx` |
| Backend | drop 檢查的 cast 放寬（`mapFieldType` 本身不用改）| `apps/backend/src/shared/lib/passcreator/v3-pass.ts` |
| DB | **無** — metric 與 snapshot schema 不變 | — |

---

## 已做變更

### 1. shared — `formatPassValues` 的 `balance` 分支

```ts
const value = snapshot.metrics[metric];
// 2026-11-08 — the balance slot carries a currency amount WITH its
// unit, so it goes through the SAME formatter the discount card's
// amount slots use (`0元` / `NT$ 0` / `R0`).
properties[spec.passcreatorKey] = formatTierAmount(value, currency, language);
// `storedValue` stays the RAW NUMBER — Passcreator V3 types it float
// and formats the stored-value strip itself.
result.storedValue = value;
```

`currency` / `language` 兩個參數**2026-11-08 之前就已經在 `FormatPassValuesInput` 裡**（前一份 multipass 工作鋪好的），所以本次的實際改動只有「balance 分支有沒有去用」。

### 2. shared — 型別收窄（`HeaderSlotPasscreatorKey`）

`balance` 是 **header slot key**，不是 `CardFieldKey`；而 runtime payload 是兩個命名空間混在同一層扁平物件。降級集合原本的 element type 是 `ReadonlySet<CardFieldKey>`，塞不進 `balance`。

解法不是把 type 放寬成 `ReadonlySet<string>`（那會讓整個集合失去型別保護），而是：

```ts
export type HeaderSlotPasscreatorKey =
  | 'memberExpiry' | 'discountExpiry' | 'couponExpiry'
  | 'balance' | 'giftPoints';

export interface HeaderSlotKindSpec {
  passcreatorKey: HeaderSlotPasscreatorKey;   // 從 string 收窄
}
```

**副作用是好的**：spec 裡打錯 key 現在是編譯錯誤，不是「推上去才發現 Passcreator 從來沒綁過這個欄位」。

### 3. shared — `balance` 併入 `TYPE_DOWNGRADED_TEXT_FIELDS`

值從 number 變字串 → 舊模板宣告 `number` → 整包 400。沿用既有的 drop-and-retry：

```ts
export const TYPE_DOWNGRADED_TEXT_FIELDS: ReadonlySet<
  CardFieldKey | HeaderSlotPasscreatorKey
> = new Set([..., 'balance']);
```

backend 兩處 drop 檢查（CREATE 側 `createDroppableKeys`、PATCH 側 `typeDowngradedKeys`）的 cast 同步放寬。

### 4. frontend — 預覽改存裸數字

```ts
// 改前：預先格式化的字串（第二份真相來源，無法跟隨模板語言）
export const BALANCE_PREVIEW_AMOUNTS: Record<Currency, string> = {
  TWD: '200元',
  ZAR: 'R100',
};

// 改後：裸數字，渲染交給 formatTierAmount
export const BALANCE_PREVIEW_AMOUNTS: Record<Currency, number> = {
  TWD: 200,
  ZAR: 100,
};
```

demo 值保留原本的 1:0.5 匯率（TWD 200 ↔ ZAR 100），所以**預覽外觀不變**。

渲染端：

```ts
value: formatTierAmount(
  BALANCE_PREVIEW_AMOUNTS[currency],
  currency,
  inputs.language ?? 'zh-TW',
),
```

### 5. frontend — 語言來源是模板語言

`HeaderRightSlotInputs` 加了 `language?: PassLanguage`（缺省 `'zh-TW'`，跟 backend formatter 的 default 對齊），由 `PassCardPreviewHeader` 從 store 的 `language` 帶入。

> 為什麼不是 app locale：Wallet 上顯示的是**模板的語言**，不是使用者當下 UI 的語言。label 走 app locale、值走模板語言——這是折扣槽位既有的分界。

---

## 三個實作陷阱

### 1. `mapFieldType` 一行都不用改 —— 但必須確認它讀的是哪一份

計畫寫「確認 `mapFieldType` 讀的是 `HEADER_FIELD_TYPES`，不是另一份 hard-code 清單」。確認結果：它讀的 `HEADER_FIELD_TYPES` 是**從 `HEADER_SLOT_KIND_SPECS` 推導出來的**（`fieldLabels.ts` 裡的 `Object.fromEntries`），所以 `balance` slot 的 `valueType` 一改，`mapFieldType` 自動回 `'text'`。

**這是好消息**——代表型別只有一個真相來源，改 spec 就夠。

（順帶確認了 `additionalProperties` 的 type 也是從同一個 `mapFieldType` 推導，所以那邊也自動是 `'text'`，兩邊一致。）

### 2. 降級集合的元素型別不能放寬成 `string`

第一反應是把 `ReadonlySet<CardFieldKey>` 改成 `ReadonlySet<string>`——最省事。但那會讓整個集合失去型別保護：任何字串都能塞進去，型別檢查不再提醒任何人。

正解是引入 `HeaderSlotPasscreatorKey` union。代價是要動 `HeaderSlotKindSpec.passcreatorKey` 的型別（`string` → union），但這個收窄本身是淨收益。

**收窄後的連帶效果**：`HEADER_SLOT_KIND_SPECS` 裡任何 spec 寫了 union 外的 key，typecheck 直接擋下。

### 3. 有一條既有測試的**前提**被這次改變推翻（不是測試壞了）

`v3-pass-update.test.ts` 有一條測試叫「does NOT retry when the payload carries no sentinel」，payload 是 `{ properties: { balance: 'x' } }`，上游回 400 `property: 'balance', message: 'must be a number'`。

在 `balance` 還不是降級 key 的時候，這條 payload 沒有任何可丟的 key → 不重試 → 只打一次 fetch。**測試斷言的就是這個行為。**

但 `balance` 變成降級 key 之後，`'x'` 是字串 → 可丟 → **重試發生** → 兩次 fetch。

這條 upstream 錯誤訊息（`must be a number` on `balance`）描述的正是「舊模板宣告 number、runtime 送字串」這個**我們正要保護的場景**。所以：

- 舊測試的**意圖**（「沒有 sentinel 就不要重試」）仍然有效，但它的 payload 選得不好——`balance` 現在自己就是可丟的 key。改成 `phone` 這個非降級 key，意圖不變且仍然成立。
- 同時**新增**一條回歸測試，專門斷言「舊模板拒絕帶單位的餘額字串時，重試只丟 `balance`、其他欄位照常落地、`degraded` 為 true」。

> **收穫**：改動既有行為時，先分清楚「測試壞了」跟「**測試的前提被改變了**」。這裡是後者——斷言本身沒寫錯，是它隱含的前提（`balance` 不是降級 key）不再成立。

---

## 驗證輸出

依 `.cursor/rules/006-verification.mdc`：

| 項目 | 指令 | 結果 |
|---|---|---|
| typecheck (shared) | `npm run typecheck --workspace=packages/shared` | exit 0 |
| typecheck (backend) | `npm run typecheck --workspace=apps/backend` | exit 0 |
| typecheck (frontend) | `npm run typecheck --workspace=apps/frontend` | exit 0 |
| test (shared) | `npm run test --workspace=packages/shared` | 34 files / **891 passed** |
| test (backend) | `npm run test --workspace=apps/backend` | 50 files / **826 passed**, 23 skipped |
| test (frontend) | `npm run test --workspace=apps/frontend` | 153 files / **2081 passed** |
| verify:i18n | `npm run verify:i18n --workspace=apps/frontend` | OK — 21 namespace(s) / 42 locale files |
| check:migrations | `npm run check:migrations --workspace=apps/backend` | OK — 22 migrations registered |
| check:oneoff | `npm run check:oneoff` | OK — no one-off scripts |
| U+FFFD scan | 變更檔案 | 0 hits |

**無 migration**：本次不改 DB schema（metric 與 snapshot 都不動），所以沒有 `apply_migration` 步驟，也沒有 `.applied-migrations.json` 條目。

---

## 測試覆蓋

### shared

- `logic/passFieldFormatter.test.ts`
  - `balance slot carries a currency unit` — TWD+zh-TW / TWD+en / ZAR 三種組合
  - `storedValue stays a NUMBER`（Passcreator V3 float 契約）
  - 缺省值（TWD + zh-TW）
  - 非有限值 → `—`（不會送出 `NaN元`）
- `constants/card-fields.test.ts`
  - `TYPE_DOWNGRADED_TEXT_FIELDS covers the header balance slot`（400-drop 回歸）
  - `the balance slot is declared as a text slot`（型別宣告與值一致）
- `constants/headerSlots.test.ts`
  - `balance` 的 `valueType` 是 `text`；`gift_points` 維持 `number`

### backend

- `tests/passTemplateMapping.test.ts`
  - `balance` 槽位 `type: 'text'`
  - `giftPoints` 槽位仍 `type: 'number'`（點數不是金額）
- `shared/lib/passcreator/v3-pass-update.test.ts`
  - `retries WITHOUT the balance slot when a legacy template rejects the unit string`（新增回歸）

### frontend

- `CardPreview/passCardPreviewSlot.test.ts` — balance 槽位值經 formatter 產生
- `CardPreview/PassCardPreviewHeader.test.tsx` — TWD / ZAR 兩種幣別
- `CardPreview/PassCardPreview.test.tsx` — stamp / reward / cashback 三種卡

---

## 已知限制

1. **既有模板必須重推 Step 8 才會顯示帶單位的餘額。** 在此之前 runtime 靠 400 fallback 保護：其他槽位照常同步，餘額槽位留空（`degraded = true`）。**不做 bulk PATCH**——上游模板在 Passcreator 那一側，本 repo 改不到。
2. **`balance` 的 metric 綁定仍各卡不同**（stamp → `stampCount`、reward → `pointsBalance`、cashback → `spendAccumulated`）。本次只補單位，不重新定義語意。
3. **`giftPoints` 維持 number** —— 點數套貨幣單位會把「500 點」說成「500 元」。

---

## 後續 work item

- [ ] **P1**：餘額槽位顯示「貨幣金額」的語意確認 — `stamp_card` 的 `balance` 綁到 `stampCount`（集點數），套上「元」之後讀起來是「集了 3 元」而不是「集了 3 點」。這是**既存的語意問題**，本次只補單位沒有重新綁定。決策層另案處理（見 Decision Log § 已知限制 2）。
- [ ] **P2**：餘額槽位接真實會員餘額 — `BALANCE_PREVIEW_AMOUNTS` 目前仍是 demo 常數；接上 member row 後它變成 fallback（跟其他 preview 常數同命運）。
- [ ] **P3**：既有模板重推 Step 8 的 tenant 溝通 — 需要在 release note 說明「餘額要重推才會顯示單位」。

---

## 參照

- `runs/decisions/2026-11-08-pass-balance-currency-unit.md` — 決策層
- `runs/improvements/feedback/20261108-pass-balance-currency-unit.md` — self-improvement trace
- `runs/plans/2026-11-08-pass-balance-currency-unit.md` — 本計畫存檔
- `runs/decisions/2026-11-08-multipass-runtime-fields.md` — 同一形狀的前一份工作（共用 formatter + 降級 + 400 fallback）
- `packages/shared/logic/spendTier.ts::formatTierAmount` — 本次直接沿用的 formatter
- `DEV/11-2026/1108-multipass-runtime-fields.md` — 前一份 DEV LOG

---

## 勘誤（2026-11-10）

> 本節由 `DEV/11-2026/1110-pass-balance-metric-split.md` 追加。**上方原文保留不改寫**。

### 錯誤前提：「Wallet 右上角的儲值條」不存在

「已做變更 § 1」的程式碼註解寫著：

```ts
// `storedValue` stays the RAW NUMBER — Passcreator V3 types it float
// and formats the stored-value strip itself.
result.storedValue = value;
```

**「formats the stored-value strip itself」描述的是一個不存在的 UI surface。** 2026-11-10 的全 repo 搜尋查證：

| 位置 | 查證結果 |
|---|---|
| `apps/frontend/**` | 唯一的 `storedValue` 是 `useStorage.ts` 的 localStorage state，與 Passcreator 無關 |
| `apps/backend/src/**` | 只有三處**寫入 / 轉送**，沒有任何**讀者** |
| `packages/shared/**` | 只有 formatter 的寫入端 |
| `fixtures/passcreator/v3/v3-list.json` | 每筆 pass 都帶 `storedValue` —— 這是**上游資料形狀**，不代表 SAOME 模板有綁定它 |

SAOME **沒有儲值條這個 surface**。`storedValue` 從未被任何 UI 讀取。

### 2026-11-10 的處置

`storedValue` 已**完整移除**（型別 / create payload / update payload / read-back 比對，三層全砍）。移除不產生任何使用者可見的行為變更，因為原本就沒有東西顯示它。

### 同時被修正的語意錯配

「已知限制 2」提到的既存語意問題（`balance` 槽位讀計數型 metric）已在 2026-11-10 一併解決：header 槽位改讀四個**專屬貨幣 metric**（`stampBalance` / `rewardBalance` / `multipassBalance` / `cashbackBalance`），計數 metric（`stampCount` / `pointsBalance` / `spendAccumulated`）繼續服務卡面欄位。

詳見 `runs/decisions/2026-11-10-pass-balance-metric-split.md` 與 `DEV/11-2026/1110-pass-balance-metric-split.md`。
