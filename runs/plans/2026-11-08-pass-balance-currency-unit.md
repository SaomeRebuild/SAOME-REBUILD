# Pass「餘額」欄位補上貨幣單位

- **日期**：2026-11-08
- **狀態**：**已實作** — 2026-11-08
- **影響範圍**：`packages/shared/logic/`、`packages/shared/constants/`、`apps/backend/src/shared/lib/passcreator/`、`apps/backend/src/modules/pass-templates/services/`、`apps/frontend/src/components/business/dashboard/CardBuilderEditor/CardPreview/`
- **決策層**：`runs/decisions/2026-11-08-pass-balance-currency-unit.md`
- **實作層**：`DEV/11-2026/1108-pass-balance-currency-unit.md`
- **原始計畫檔**：`C:\Users\user\.cursor\plans\balance-currency-unit_968575f1.plan.md`

## 目標

Wallet 上的「餘額」欄位從裸數字 `0` 改成帶單位的字串，並與折扣卡的金額欄位**共用同一支 formatter**（`formatTierAmount`）。

| currency | language | 輸出 |
|---|---|---|
| TWD | zh-TW | `0元` |
| TWD | en | `NT$ 0` |
| ZAR | 任何 | `R0` |

## 現況（實作前）

- `packages/shared/logic/passFieldFormatter.ts::formatPassValues` 的 `balance` 分支送出**裸數字**（`properties.balance = 0`、`result.storedValue = 0`）——讀者看不到單位。
- `packages/shared/constants/headerSlots.ts` 的 `balance` slot `valueType` 是 `'number'` → 值改成字串後，舊模板宣告 `number` 會**整包 400**。
- `packages/shared/constants/card-fields.ts::TYPE_DOWNGRADED_TEXT_FIELDS` 沒有 `balance` → 400 時沒有防護可丟，整包同步全掛。
- `apps/frontend/.../passCardPreviewSlot.ts` 用 `BALANCE_PREVIEW_AMOUNTS` 的**預先格式化字串**（`'200元'` / `'R100'`）——第二份真相來源，無法跟隨模板語言，也無法跟 runtime 共用 formatter。

## 規格

### Runtime 派發

`formatPassValues` 的 `balance` 分支改呼叫 `formatTierAmount(value, currency, language)`。

**`storedValue` 維持數字**——Passcreator V3 契約是 `float`，Wallet 右上角的儲值條會自己用貨幣格式呈現。header slot 與 `storedValue` 是兩件事。

### 模板欄位型別

- `headerSlots.ts` 的 `balance` slot `valueType`：`'number'` → `'text'`。
- `balance` 併入 `TYPE_DOWNGRADED_TEXT_FIELDS`（400 時丟掉該欄位重試，而不是整包失敗）。
- `giftPoints` 維持 `'number'`——點數不是金額。

### 預覽

- `BALANCE_PREVIEW_AMOUNTS` 從 `Record<Currency, string>` 改為 `Record<Currency, number>`（demo 值維持 1:0.5 匯率：TWD 200 ↔ ZAR 100）。
- 渲染交給 `formatTierAmount` + **模板語言**（不是 app locale）。

### 型別收窄

- 新增 `HeaderSlotPasscreatorKey` union；`HeaderSlotKindSpec.passcreatorKey` 從 `string` 收窄成它。
- `TYPE_DOWNGRADED_TEXT_FIELDS` element type 改為 `ReadonlySet<CardFieldKey | HeaderSlotPasscreatorKey>`（runtime payload 是兩個命名空間混在同一層扁平物件）。

## 不做

- 不改 DB schema、不加 migration（`snapshot.metrics` 的 accounting fact 不變，單位是 presentation）。
- 不動 `giftPoints`（點數不是金額）。
- 不動 `storedValue` 的型別（Passcreator 契約是 float）。
- 不沿用 mu-plugins 的 UI 實作，只沿用其「餘額 = 金額」的語意。
- 不重新定義 `HEADER_BALANCE_METRIC` 的 metric 綁定（既存語意問題，決策層另案）。
- 不做既有模板的 bulk PATCH 補發。

## 實作結果

7 個 todo 全部 completed。

| # | Todo | 狀態 | 備註 |
|---|---|---|---|
| 1 | shared: `formatPassValues` 補 currency 與 formatter | ✅ | `currency` / `language` 參數早已存在（multipass 線鋪的），實際改動只有 balance 分支去用 |
| 2 | shared: `balance` slot `valueType` → `text` + 併入降級集合 | ✅ | 另加 `HeaderSlotPasscreatorKey` union 與 `passcreatorKey` 型別收窄 |
| 3 | backend: register / event PATCH 傳遞 currency 與 language | ✅ | **兩條路徑早已在傳**；`mapFieldType` 也**不用改**（`HEADER_FIELD_TYPES` 從 spec 推導）|
| 4 | frontend: 預覽改用共享 formatter | ✅ | 常數改存裸數字 + `HeaderRightSlotInputs` 加 `language` |
| 5 | 測試 | ✅ | shared 891 / backend 826 / frontend 2081 全綠 |
| 6 | 文件 | ✅ | Decision Log + DEV LOG + 本檔 + feedback trace |
| 7 | 驗證 | ✅ | typecheck ×3 / verify:i18n / check:migrations / check:oneoff / U+FFFD 全過 |

## 已知限制

1. **既有模板必須重推 Step 8 才會顯示帶單位的餘額。** 在此之前走 400 fallback：其他槽位照常同步，餘額槽位留空（`degraded = true`）。
2. **`balance` 的 metric 綁定仍各卡不同**（stamp → `stampCount`、reward → `pointsBalance`、cashback → `spendAccumulated`）。本次只補單位。
3. **預覽與 runtime 的對齊目前靠人記得**——同型 drift（預覽給的值 ≠ Wallet 給的值）在半年內已出現兩次（multipass i18n 示意值、本次預格式化金額字串），需要常態化檢查手段。

---

## 勘誤（2026-11-10）

> 本節由 `runs/decisions/2026-11-10-pass-balance-metric-split.md` 追加。**上方原文保留不改寫**。

本計畫的「規格 § Runtime 派發」寫著：

> **`storedValue` 維持數字**——Passcreator V3 契約是 `float`，Wallet 右上角的儲值條會自己用貨幣格式呈現。header slot 與 `storedValue` 是兩件事。

**「Wallet 右上角的儲值條」是憑空想像的產品表面。** 全 repo 搜尋確認：SAOME 沒有任何 UI 讀取 `storedValue`（前端唯一的同名識別字是 `useStorage.ts` 的 localStorage state，與 Passcreator 無關）。上游回應裡的 `storedValue` 欄位是**上游的資料形狀**，不代表 SAOME 有綁定它。

後果：

1. 2026-11-10 起 `storedValue` 已**完整移除**（型別 / payload 組裝 / read-back 比對三層）。移除不產生可見變更——原本就沒有東西顯示它。
2. 「已知限制 2」提到的 `balance` metric 綁定錯配（stamp → `stampCount` 等）已一併解決：header 槽位改讀四個專屬貨幣 metric。

詳見 `runs/decisions/2026-11-10-pass-balance-metric-split.md`。
