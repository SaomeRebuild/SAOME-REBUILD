# 2026-11-08 — Multipass 三槽位（Cumulative / Reward / To Next Tier）runtime 實作：初始派發值由模板階梯推導

> 本檔是「Multipass runtime 欄位」實作的 DEV LOG（實作層）。
> 決策層敘述見 `runs/decisions/2026-11-08-multipass-runtime-fields.md`（背景 / 選項與決定 / 影響）。
> 本檔責任是「改了什麼、驗證輸出、已知限制、後續 work item」。
> 實作計畫：`C:\Users\user\.cursor\plans\multipass-runtime-fields_7dc0e45e.plan.md`（7 個 todo）。

## Metadata

- **日期**：2026-11-08
- **作者**：SAOME 開發者（Cursor agent session）
- **計畫**：`multipass-runtime-fields_7dc0e45e.plan.md`（7 個 todo，全部 completed）
- **狀態**：程式碼 + 文件寫在 working tree，本次 session **commit**
- **規則 / skill 觸發**：Rule 000（模組化設計）、Rule 001（方法論 + Decision Log）、Rule 003（TDD）、Rule 006（完工前驗證）、Rule 011（開發紀錄）、Rule 016（config / tsconfig 九個 surface 紀律）、Rule 023（shared package 邊界 + i18n namespace）、Rule 024（mobile future-proof）、Rule 038（context budget）、Rule 039（PowerShell-free authoring）、Rule 040（檔案寫入工具優先序）、`saome-dev-logging` skill

---

## 一句話總結

**Multipass 卡的三個 face 槽位在 Wallet 上永遠是空白——不是值算錯，是 `formatPassValues` 的 generic loop 依賴的 `FACE_FIELD_METRIC` map 裡根本沒有這三個 key，所以整包不輸出。本次把它們改成「數值+單位」打包字串（`0次` / `2次集滿` / `10元折扣`），推導來源是模板的 tier 階梯 + 持有者的 stampCount，並且讓編輯器預覽與 Wallet 共用同一組 shared formatter，消除兩邊已經存在的漂移。**

| 面向 | 改動 | 落地位置 |
|---|---|---|
| 新 shared 模組 | 階梯解析 + 三個 formatter + 階梯正規化 | `packages/shared/logic/multipassTier.ts`（新增）|
| Runtime 派發 | formatter 加 multipass 分支，輸出打包字串 | `packages/shared/logic/passFieldFormatter.ts` |
| 模板欄位型別 | 三個 key `number` → `text`，併入降級集合 | `packages/shared/constants/card-fields.ts` |
| Backend 註冊路徑 | 解析 template 階梯並傳進 formatter | `apps/backend/.../passRegistrationService.ts` |
| Backend PATCH 路徑 | sync target 帶同一組階梯 | `apps/backend/.../passValueService.ts` |
| Frontend 預覽 | 三個槽位改走同一組 formatter | `apps/frontend/.../CardPreview/passCardPreviewSlot.ts` |
| i18n | 移除靜態示意值與金額模板（只留 label）| `apps/frontend/src/i18n/locales/passCard.{zh-TW,en}.ts` |

---

## 已做變更

### 1. shared — 新增 `logic/multipassTier.ts`

純函式 leaf module（無 I/O、無 framework import → React Native 直接複用，Rule 024）：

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

**為什麼是獨立模組而不是併進 `spendTier.ts`**：折扣線的 resolver 被 coupon / gift / reward 三條路徑依賴；multipass 的單位是「次」不是貨幣、獎勵形狀是 per-tier `rewardType` + `rewardValue` 不是單一百分比。兩者是不同業務概念，合併會讓折扣線跟著 multipass 規則動。

**格式表**（單位跟**模板語言**走，不是 app locale）：

| 欄位 | zh-TW | en |
|---|---|---|
| Cumulative | `0次` | `0x` |
| To Next Tier | `2次集滿` | `2x to complete` |
| Reward (amount, TWD) | `10元折扣` | `NT$10 off` |
| Reward (amount, ZAR) | `R10 off` | `R10 off` |
| Reward (percent) | `10%折扣` | `10% off` |

ZAR 在兩種語言下都是 `R10 off`——**蘭特符號是貨幣標記，不是需要翻譯的單位**。這跟 `logic/spendTier.ts::formatTierAmount` 的既有規則一致。

### 2. shared — 階梯解析：把三條規格收斂成一個定義

規格原本寫成三條分支（3-1 / 3-2 / 3-3）。實作上**不寫三個 `if`**，而是定義：

> **next tier = 排序後第一個 `stampsNeeded > stampCount` 的階**

三條規則自然從這個定義掉出來：

| 規格 | 階梯 | stampCount | next | 差距 | 結果 |
|---|---|---|---|---|---|
| 3-1（第一階 n>0） | `[n=3, m=8]` | 0 | n=3 | 3 | `3次集滿` ✅ |
| 3-2（n=0 且無下一階） | `[n=0]` | 0 | 無 | 0 | `0次集滿` ✅ |
| 3-3（n=0 且有下一階） | `[n=0, m=2]` | 0 | m=2 | 2 | `2次集滿` ✅ |

這個定義**同時涵蓋非初始狀態**：持有者已集 1 次、下一階門檻 2 → 差距 1。規格原本只定義初始派發值，但同一函式自然涵蓋 runtime 更新，Scanner 事件語意不需要另外寫。

兩個實作細節：

- **排序依 `stampsNeeded` 升序，不依陣列位置**——Step 6 編輯器可讓 tenant 重排階梯。
- **`stampCount` 為 `NaN` / `-Infinity` 時視為 0**。`NaN >= x` 永遠是 false，若不夾住會讓持有者永遠卡在 base tier；`+Infinity` **刻意不夾**（「無限多章」合理地代表最高階）。

### 3. shared — `passFieldFormatter.ts` 加 multipass 分支

`FormatPassValuesInput` 新增 `multipassTiers?: readonly MultipassTierConfig[]`，並在 discount 分支之後加一段 multipass 分支：

```ts
if (cardType === 'multipass' && input.multipassTiers?.length) {
  const currency = input.currency ?? 'TWD';
  const stampCount = snapshot.metrics.stampCount;
  const resolved = resolveMultipassTier(input.multipassTiers, stampCount);
  const firstTier = input.multipassTiers[0];   // Reward 描述的是「第一階」

  for (const fieldKey of boundFieldKeys ?? []) {
    switch (fieldKey) {
      case 'multipassCompleted':
        properties[fieldKey] = formatMultipassCompleted(stampCount, language);
        break;
      case 'multipassPointsToNextTier':
        properties[fieldKey] = formatMultipassPointsToNextTier(resolved.stampsToNextTier, language);
        break;
      case 'multipassRewardContent':
        properties[fieldKey] = formatMultipassRewardContent(firstTier, currency, language);
        break;
      default: break;
    }
  }
}
```

**階梯不存在 → 分支整段跳過，三個槽位留空**。理由跟折扣線、拜訪次數線一致：live Wallet 卡片上錯誤的數字比沒有數字更糟。

**`multipassCompleted` 從 `FACE_FIELD_METRIC` 移除**（它本來就不在裡——原文件把它列在「stamp 家族為何被排除」那段說明裡，本次刪掉那段並補上新的推導說明）。`FACE_FIELD_METRIC` 的語意是「裸 metric 讀取」，留著會讓 generic loop 與專用分支兩處維護、順序反轉就漏出裸數字。

**generic loop 加 defence-in-depth skip**：

```ts
if (cardType === 'multipass' && MULTIPASS_FACE_FIELDS.has(fieldKey)) {
  continue;
}
```

這三個 key 依設計不在 `FACE_FIELD_METRIC`，loop 本來就跳過——但萬一未來有人把它們加回去，generic loop 就會用裸數字覆蓋格式化字串。skip 讓那個未來變更不可能靜默發生。

### 4. shared — `card-fields.ts` 三個 key 降級為 `text`

```ts
{ key: 'multipassCompleted',        group: 'multipass', ..., semanticType: 'text' },
{ key: 'multipassPointsToNextTier', group: 'multipass', ..., semanticType: 'text' },
{ key: 'multipassRewardContent',    group: 'multipass', ..., semanticType: 'text' },
```

並併入 `TYPE_DOWNGRADED_TEXT_FIELDS`（既有集合，2026-10-27 折扣線 + 拜訪次數線建立）。這是 2026-10-26 `∞` sentinel、2026-10-27 折扣槽位與拜訪次數**完全同一個安全模式**：runtime 要送的值決定模板端宣告什麼型別。Passcreator 會用模板宣告的型別驗證每個 per-pass value——`number` 槽位收到 `"0次"` 會回 400，而 **400 會把整包 payload 帶下去**（連同一 request 的餘額 / 點數都同步不到）。

### 5. backend — 註冊路徑解析 template 階梯

`apps/backend/src/modules/pass-templates/services/passRegistrationService.ts`：

```ts
function resolveMultipassTiers(
  cardType: CardType | null,
  settings: TemplateSettings | null | undefined,
): MultipassTierConfig[] {
  if (cardType !== 'multipass') return [];
  return normalizeMultipassTiers(settings?.multipassTiers);
}
```

階梯是**模板層級常數**（不依賴持有者），所以在這裡解析一次，連同 snapshot 交給 formatter。只有 multipass 卡有階梯，其他卡種回空陣列 → formatter 的分支跳過。

### 6. backend — PATCH 路徑必須帶同一組階梯

`passValueService.ts` 的 `PassEventSyncTarget` 與 `SyncValuesInput` 都加 `multipassTiers`，`applyPassEvent` → `syncValuesToPasscreator` → `formatPassValues` 全程轉傳。

**這是必要的**：階梯不帶過去，事件 PATCH 就無法重現發行時的「Reward」與「To Next Tier」推導——同一張卡的兩個請求形狀不同。與拜訪次數線補 `language` / `currency`、折扣線補 `discountTier` 是同一個道理：**PATCH 路徑必須重現發行路徑的每一個輸入**。

### 7. frontend — 預覽改走同一組 formatter

`passCardPreviewSlot.ts` 的三個 multipass 分支改為：

```ts
if (cardType === 'multipass') {
  const tiers = normalizeMultipassTiers(multipassTiers);
  const templateLanguage = language ?? 'zh-TW';
  const resolved = resolveMultipassTier(tiers, 0);   // 預覽沒有持有者 → stampCount = 0
  ...
}
```

**預覽沒有持有者，所以 stampCount 取 0**——那正是 pass 第一次 render 時的狀態（`Cumulative` = `0次`，`To Next Tier` = 從 0 到下一階的差距）。

`deriveTemplateOverrides()` 的 `firstMultipassRewardType` / `firstMultipassRewardValue` 這對 props **換成 `multipassTiers`**。原因：舊的那對只描述第一階，沒有門檻 → 「To Next Tier」算不出來。階梯同時帶著 rewardType / rewardValue / stampsNeeded 三樣東西。

prop 傳遞鏈同步更新：`CardBuilderEditorPreview` → `PreviewWrapper` → `PassCardPreview` → `PassCardPreviewBody` → `resolveSlot`。

### 8. frontend — i18n 移除第二份真相來源

`passCard.{zh-TW,en}.ts` 的三個 `value` 與三個金額／百分比模板**全部移除，只留 label**：

```ts
// 移除前
multipassCompleted: { label: '累積已滿', value: '1次' },
multipassRewardContent: {
  label: '獎勵內容',
  amountFormatTWD: '{{amount}}元折扣',
  amountFormatZAR: 'R{{amount}}折扣',   // ← 這裡已經跟 Wallet 不一致
  percentFormat: '{{percent}}%折扣',
},

// 移除後
multipassCompleted: { label: '累積已滿' },
multipassRewardContent: { label: '獎勵內容' },
```

**留著就是保留第二個來源，那正是漂移的來源。** zh-TW 的 ZAR 模板產出 `R10折扣`，而 shared formatter 產出 `R10 off`——兩邊已經不一致了。

### 9. 設定檔 — Rule 016 九個 surface 同步

新增 shared leaf module 需要三處顯式別名（value import 需要明確的 `.ts` 入口，通用的 trailing-slash 別名只解析 `import type`）：

- `apps/backend/vitest.config.ts` — `@saome/shared/logic/multipassTier`
- `apps/frontend/vitest.config.ts` — `@saome/shared/logic/multipassTier`
- `apps/frontend/vite.config.ts` — `@saome/shared/logic/multipassTier`

三處都**宣告在通用 `@saome/shared/logic` 之前**（Rule 016 § Vite 8.x 鐵律：prefix matching、第一個匹配 wins）。

另外 `packages/shared/logic/index.ts` 加 barrel export、`packages/shared/package.json` 加 `"./logic/multipassTier"` exports 條目（與 `visitCount` 同型）。

---

## 驗證輸出摘要

> 全部在 `C:\Users\user\Desktop\SAOME-REBUILD`（npm workspaces monorepo，Windows + PowerShell）執行。

| 指令 | Exit code | 結果 |
|---|---|---|
| `npm run typecheck --workspace=packages/shared` | 0 | 無錯誤 |
| `npm run typecheck --workspace=apps/backend` | 0 | 無錯誤 |
| `npm run typecheck --workspace=apps/frontend` | 0 | 無錯誤 |
| `npm run lint`（root → frontend `oxlint`） | 0 | 0 error，僅既有 warning |
| `npm test --workspace=packages/shared` | 0 | **34 files / 883 tests 全部通過** |
| `npm test --workspace=apps/backend` | 0 | **50 files / 824 passed + 23 skipped 全部通過** |
| `npm test --workspace=apps/frontend` | 0 | **153 files / 2081 tests 全部通過** |
| `npm run verify:i18n --workspace=apps/frontend` | 0 | 21 namespace / 42 locale files 全部通過 |
| `npm run check:migrations --workspace=apps/backend` | 0 | 20 migrations 已登記，無 drift |
| `npm run check:oneoff` | 0 | 無一次性 script / probe 檔 |

### 編碼檢查

23 個改動檔全數掃過 U+FFFD（`\uFFFD` replacement character）：**0 個命中**。本次新增的 markdown 以 Cursor `Write` 工具寫入，未經過 PowerShell 的 `Set-Content` / here-string（Rule 039 / Rule 040）。

---

## 衍生：發現並修掉一個**既有**的 backend 測試 flaky

跑完整 backend suite 時抓到一次失敗：

```
FAIL src/modules/pass-templates/tests/register.runtimeValues.test.ts
  > registerService > memberLevel at issuance > free membership card: sends the tier name as data.memberLevel
  Error: Test timed out in 5000ms.
```

**第一步是判斷這是不是我造成的**。做法：`git stash` 掉全部改動，在**base commit** 上重複跑同一組檔案 6 次 → **第 3 次就失敗了**，同一個 timeout。

結論：**這是既有 flaky，不是本次改動引入的**。vitest 預設 `testTimeout = 5000ms`，而這些 integration test 會**真的**走本機 Postgres（透過 Hyperdrive）與真的 passcreator 形狀的 HTTP 呼叫 —— 單一測試本來就要 2–5 秒。剛好壓在 5 秒邊上，Windows 主機一忙就會超時。

**但本次改動讓它更容易爆**：`register.runtimeValues.test.ts` 從 18 個測試長到 23 個，**在同一個本機 DB 上多排 5 次完整註冊流程**，排隊時間累積上去。

**修法（根因，不是繞過）**：在 `apps/backend/vitest.config.ts` 顯式設定

```ts
testTimeout: 30_000,
hookTimeout: 30_000,
```

30 秒對這些「真的打 DB」的 integration test 是合理上限（單一測試 2–5 秒），而且**不會掩蓋真正的 hang**（真的 hang 仍然會在 30 秒失敗）。

**驗證**：修完後同一組兩個檔案**連跑 6 次全綠**（修前 base commit 是 6 跑 1 敗），完整 backend suite 50 files / 824 tests 全綠。

**Rule 016 對照**：`apps/backend/vitest.config.ts` 已在 `apps/backend/tsconfig.json` 的 `exclude` 清單內（`"exclude": [..., "**/*.test.ts", "vitest.config.ts"]`），所以**不需要**同步 `tsconfig.node.json`；本次沒有動 dependency / lockfile / alias / CI workflow，9 個 surface 的其餘 8 個**不需變更**。

### 教訓 E

> **flaky 測試要先判斷「是不是我造成的」，再判斷「要不要修」。**

判定方法固定兩步：(1) `git stash` 到 base commit 重複跑足夠次數（6 次不夠就更多）；(2) 確認失敗模式**完全相同**（同樣的 timeout、同樣的斷言），才叫同一個 bug。

本次如果直接跳過「是我的改動嗎」這個問題、直接把 timeout 調大然後宣稱「順手修好」，就會**把一個既有問題的責任偷渡進本次 commit**，而且下次誰再遇到同一個 flaky 會以為「已經修過了」。分清楚「既有 bug」與「本次引入」是誠實的 commit 敘述的前提。

同一批教訓裡另一個要點：**本次改動讓既有 flaky 更容易爆**（多 5 個測試排同一個本機 DB），所以「不是我造成的」不等於「不用管」——該修還是得修，只是 commit 敘述要講清楚這是既有問題。

---

## 已知限制

1. **既有模板必須重推 Step 8 才會顯示這三個槽位。** 在此之前 runtime 靠 400 fallback 保護：其他槽位照常同步，這三個槽位留空（degraded）。**不做 bulk PATCH**（上游模板在 Passcreator 那一側，本 repo 改不到）。
2. **`multipassCompleted` 的語意是「已集滿次數」，實作上用 `stampCount` 近似。** 嚴格來說「集滿 n 次」與「累積 n 個章」在 Scanner 規則確定前不是同一件事（`runs/plans/2026-10-24-pass-scanner-event-semantics.md` 仍 blocked）。取 `stampCount` 是因為它是唯一既有的可寫入數值。
3. **階梯有損壞列時整列丟棄，不修補。** `normalizeMultipassTiers` 遇到缺 `rewardType` / 非有限門檻 / 非有限獎勵值的列會丟棄該列——降級成較短的階梯是安全方向（不會讓持有者「永遠達不到」或「假裝已達到」）。被丟棄的那一階不會出現在正面。
4. **`Reward` 槽位在沒有可用階梯時輸出空字串**，不是 `'—'`。「這個模板沒有設定獎勵」跟「這個值無法格式化」是兩件事。
5. **降級集合的 fallback 只保護「已經 push 過的舊模板」**。本次把三個 key 的 `semanticType` 從 `number` 改成 `text` → **新 push 的模板**會宣告 `text`，不需要 fallback。fallback 存在是為了讓**舊**模板在重推 Step 8 之前不會炸掉整包 payload。

---

## 衍生

- 本次沿用 2026-10-27 折扣線 / 拜訪次數線建立的整套形狀（shared formatter + semanticType 降級 + 400 fallback + 預覽共用 formatter），證明這套形狀可重複套用到新的槽位家族。
- **教訓 A**：`FACE_FIELD_METRIC` 這類「裸 metric 讀取」的 map，語意上不能塞任何「需要推導」的值。推導值的唯一寫入點必須是專用分支。
- **教訓 B**：把「三條規格分支」收斂成「一個定義」比照抄規格更耐得住規格變動——`resolveMultipassTier` 天然涵蓋非初始狀態，Scanner 事件語意因此不需要另外寫推導。
- **教訓 C**：i18n 字典裡的「值」欄位只要有第二個消費端（Wallet payload）就是漂移風險源。留著就是保留第二份真相來源。
- **教訓 D**：PATCH 路徑要重現發行路徑的**每一個**輸入。少一個（這次是 tier ladder），同一張卡的兩個請求形狀就不同。

## 後續 work item

- [ ] Scanner 事件語意（`runs/plans/2026-10-24-pass-scanner-event-semantics.md`）確定後，確認 `stampCount` 與「集滿次數」是否需要拆成兩個 metric——本次 `multipassCompleted` 用 `stampCount` 近似。
- [ ] 既有（已 push 的）multipass 模板需要 tenant 主動重推 Step 8 才會在 Wallet 看到這三個槽位；是否要主動通知 tenant 由產品決定。
- [ ] `multipassPointsToNextTier` 在持有者**已集滿非零次**後的非零值——`resolveMultipassTier` 已能算出，但 Scanner 事件尚未消費 `stampCount`，實際上仍恆為初始值。
- [ ] 其餘 stamp 家族槽位（`totalStamps` / `stampsRemaining` / `availableRewards`）的 runtime 推導尚未實作，各有獨立語意，逐一另案處理。
- [ ] 需要 Passcreator API key 的手動 probe（選做）：推一個 multipass 模板 → 註冊 → 確認 Wallet 上三個槽位顯示 `0次` / `2次集滿` / `10元折扣`；再 PATCH 一次確認三個槽位格式不漂移。

---

## 附錄：本次 commit 範圍

| 類別 | 檔案 |
|---|---|
| 新增（2）| `packages/shared/logic/multipassTier.ts`、`packages/shared/logic/multipassTier.test.ts` |
| shared 修改（5）| `logic/passFieldFormatter.ts` + `.test.ts`、`constants/card-fields.ts` + `.test.ts`、`logic/index.ts`、`package.json` |
| backend 修改（3 + 1 config）| `services/passRegistrationService.ts`、`services/passValueService.ts`、`tests/passValueService.test.ts`、`tests/register.runtimeValues.test.ts`、`vitest.config.ts`（timeout）|
| frontend 修改（8 + 1 config）| `CardPreview/passCardPreviewSlot.ts` + `.test.ts`、`PassCardPreview.tsx` / `.types.ts` / `PassCardPreviewBody.tsx`、`PreviewWrapper/PreviewWrapper.tsx` / `.types.ts`、`CardBuilderEditorPreview.tsx`、`i18n/locales/passCard.{zh-TW,en}.ts`、`vite.config.ts`、`vitest.config.ts` |
| 文件（4 + 1 row）| `DEV/11-2026/1108-multipass-runtime-fields.md`（本檔）、`runs/decisions/2026-11-08-multipass-runtime-fields.md`、`runs/plans/2026-11-08-multipass-runtime-fields.md`、`runs/improvements/feedback/20261108-multipass-runtime-fields.md`、`runs/improvements/INDEX.md`（新增 1 row）|

**0 migration、0 DB 變更、0 CI workflow 變更、0 lockfile 變更。**

---

> 撰寫者：SAOME 開發者（Cursor agent session）｜時間：2026-11-08
