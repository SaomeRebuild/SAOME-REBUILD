# Multipass runtime 欄位（Cumulative / Reward / To Next Tier）

- **日期**：2026-11-08
- **狀態**：**已實作** — 2026-11-08 commit 進 main
- **影響範圍**：`packages/shared/logic/`、`packages/shared/constants/`、`apps/backend/src/modules/pass-templates/services/`、`apps/frontend/src/components/business/dashboard/CardBuilderEditor/CardPreview/`、`apps/frontend/src/i18n/locales/`
- **決策層**：`runs/decisions/2026-11-08-multipass-runtime-fields.md`
- **實作層**：`DEV/11-2026/1108-multipass-runtime-fields.md`

## 目標

Multipass 卡的三個 face 槽位在 Wallet 上永遠空白：

| 槽位 | 讀者看到的意義 | 初始派發值 |
|---|---|---|
| `multipassCompleted` | 累積已滿幾次（Cumulative） | `0次` / `0x` |
| `multipassRewardContent` | 獎勵內容（Reward） | 第一階的獎勵（`10元折扣` / `NT$10 off`）|
| `multipassPointsToNextTier` | 距離下個等級還差幾次（To Next Tier） | 依階梯推導（`2次集滿` / `2x to complete`）|

值以「**數值+單位**」打包字串送出（與 2026-10-27 拜訪次數線 / 折扣線同型），單位跟**模板語言**走。編輯器預覽與 Wallet 共用同一組 shared formatter。

## 現況（實作前）

- `packages/shared/logic/passFieldFormatter.ts::FACE_FIELD_METRIC` 沒有這三個 key → `formatPassValues` 的 generic loop 直接跳過 → **整包不輸出** → 槽位空白。
- 預覽用 i18n 靜態示意值（`1次` / `2次集滿` / `R10折扣`）—— 與 Wallet 是兩個獨立來源，**已經漂移**（zh-TW 的 ZAR 模板產出 `R10折扣`，Wallet 端應為 `R10 off`）。
- `packages/shared/constants/card-fields.ts` 三個 key 皆 `semanticType: 'number'` → 值改成打包字串後舊模板會**整包 400**。
- `passValueService.ts::PassEventSyncTarget` 沒有 tier ladder → PATCH 路徑無法重現發行路徑的推導。

## 規格

### Reward（獎勵內容）

來源：template `settings.multipassTiers[0]`（**第一階**）的 `rewardType` + `rewardValue`，依 template 的 `language` + `currency` 格式化。

| 情境 | zh-TW | en |
|---|---|---|
| `amount_off` + TWD | `10元折扣` | `NT$10 off` |
| `amount_off` + ZAR | `R10 off` | `R10 off` |
| `percent_off` | `10%折扣` | `10% off` |

### Cumulative（累積已滿次數）

語意：**集滿次數**。初始發卡為 **0 次** → `0次` / `0x`。runtime 值來源 `snapshot.metrics.stampCount`。

### To Next Tier（距離下個等級）

依 `settings.multipassTiers` 的階梯推導。三條規則收斂成**一個定義**：

> **next tier = 依 `stampsNeeded` 升序排序後，第一個 `stampsNeeded > stampCount` 的階**；若無 → 0。

| 規格 | 階梯 | stampCount | next | 差距 | 輸出 |
|---|---|---|---|---|---|
| 3-1（第一階 n>0） | `[n=3, m=8]` | 0 | n=3 | 3 | `3次集滿` |
| 3-2（n=0 且無下一階） | `[n=0]` | 0 | 無 | 0 | `0次集滿` |
| 3-3（n=0 且有下一階） | `[n=0, m=2]` | 0 | m=2 | 2 | `2次集滿` |

這個定義**同時涵蓋非初始狀態**（持有者已集 1 次、下一階門檻 2 → 差距 1），Scanner 事件語意不需要另外寫推導。

## 實作

### Step 1 — 新增 `packages/shared/logic/multipassTier.ts`

純函式 leaf module（無 I/O、無 framework import → React Native 直接複用）：

```ts
export function resolveMultipassTier(
  tiers: readonly MultipassTierConfig[],
  stampCount: number,
): ResolvedMultipassTier;

export function formatMultipassCompleted(count: number, language: PassLanguage): string;
export function formatMultipassPointsToNextTier(count: number, language: PassLanguage): string;
export function formatMultipassRewardContent(
  tier: MultipassTierConfig,
  currency: Currency,
  language: PassLanguage,
): string;
export function normalizeMultipassTiers(rows: ...): MultipassTierConfig[];
```

語言分支用 `switch` 而非三元運算子 → 新增語系會變成**編譯錯誤**而不是 runtime 的 `undefined`。

### Step 2 — 串接 `formatPassValues`

- `FormatPassValuesInput` 新增 `multipassTiers?: readonly MultipassTierConfig[]`。
- 新增 multipass 分支，輸出三個 key 的打包字串。
- 三個 key **不可**進 `FACE_FIELD_METRIC`（那是「裸 metric 讀取」的 map）；generic loop 加 `MULTIPASS_FACE_FIELDS` skip 作 defence-in-depth。
- 階梯不存在 → 分支整段跳過，三個槽位留空。

### Step 3 — 欄位型別降級

`packages/shared/constants/card-fields.ts` 三個 key `semanticType: 'number'` → `'text'`，併入 `TYPE_DOWNGRADED_TEXT_FIELDS`。

### Step 4 — Backend 註冊 / 更新路徑

- `passRegistrationService.ts` — 從 template settings 解析階梯並傳入 formatter。
- `passValueService.ts` — `PassEventSyncTarget` / `SyncValuesInput` 加 `multipassTiers` 並轉傳。

### Step 5 — Frontend 預覽一致化

`passCardPreviewSlot.ts` 三個槽位改走 shared formatter；`firstMultipassRewardType` / `firstMultipassRewardValue` 這對 props 換成 `multipassTiers`（階梯同時帶 rewardType / rewardValue / stampsNeeded）。i18n 字典移除三個 `value` 與三個金額／百分比模板（只留 label）。

### Step 6 — 測試

- `packages/shared/logic/multipassTier.test.ts` — resolver 覆蓋 3-1/3-2/3-3，三個 formatter 覆蓋 zh-TW / en × 兩種 currency × 兩種 rewardType。
- `packages/shared/logic/passFieldFormatter.test.ts` — 綁定 / 未綁定 slot、模板語言、貨幣。
- `apps/backend/.../tests/register.runtimeValues.test.ts` — 首次派發的三個槽位值。
- `apps/backend/.../tests/passValueService.test.ts` — PATCH 路徑格式與初始派發一致。
- `apps/frontend/.../passCardPreviewSlot.test.ts` — 預覽與 shared formatter 產出相同字串。

## 影響範圍

| 檔案 | 變更 |
|---|---|
| `packages/shared/logic/multipassTier.ts` | 新增 |
| `packages/shared/logic/multipassTier.test.ts` | 新增 |
| `packages/shared/logic/passFieldFormatter.ts` | multipass 分支 + `multipassTiers` input + `MULTIPASS_FACE_FIELDS` skip |
| `packages/shared/logic/index.ts` / `packages/shared/package.json` | barrel / exports |
| `packages/shared/constants/card-fields.ts` | 三個 key 降級為 `text`、併入 `TYPE_DOWNGRADED_TEXT_FIELDS` |
| `apps/backend/.../passRegistrationService.ts` | 解析 template 階梯並傳入 |
| `apps/backend/.../passValueService.ts` | `multipassTiers` 進 sync target 並轉傳 |
| `apps/frontend/.../CardPreview/passCardPreviewSlot.ts` | 三個槽位改走 shared formatter |
| `apps/frontend/.../CardPreview/PassCardPreview*.tsx` / `PreviewWrapper/*` / `CardBuilderEditorPreview.tsx` | props 換成 `multipassTiers` |
| `apps/frontend/src/i18n/locales/passCard.{zh-TW,en}.ts` | 移除三個 value 與三個金額模板 |
| `apps/backend/vitest.config.ts` / `apps/frontend/vitest.config.ts` / `apps/frontend/vite.config.ts` | 新增 `@saome/shared/logic/multipassTier` 別名（Rule 016 九個 surface 同步）|

## 不在本次範圍

- DB migration（沿用既有 `stampCount` metric，**無新增欄位**）。
- Scanner 事件語意（`stampCount` 每次 +1 的觸發時機）—— 見 `2026-10-24-pass-scanner-event-semantics.md`。
- 既有模板的 bulk PATCH 補發（重推 Step 8 需人工受控）。
- 其餘 stamp 家族槽位（`totalStamps` / `stampsRemaining` / `availableRewards`）。
