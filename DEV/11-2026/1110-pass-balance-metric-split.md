# 2026-11-10 — 餘額槽位拆成四個專屬貨幣 metric，並從 Passcreator 契約移除 `storedValue`

> 本檔是「餘額 metric 拆分 + `storedValue` 移除」實作的 DEV LOG（實作層）。
> 決策層敘述見 `runs/decisions/2026-11-10-pass-balance-metric-split.md`（背景 / 選項與決定 / 影響 / 前提修正）。
> 本檔責任是「改了什麼、驗證輸出、已知限制、後續 work item」。
> 計畫檔：`C:\Users\user\.cursor\plans\目標與現況_e6a1a146.plan.md`（7 個 todo）。

## Metadata

- **日期**：2026-11-10
- **作者**：SAOME 開發者（Cursor agent session）
- **計畫**：`目標與現況_e6a1a146.plan.md`（7 個 todo，全部 completed）
- **狀態**：程式碼 + 文件寫在 working tree，本次 session **commit**
- **規則 / skill 觸發**：Rule 000（模組化設計）、Rule 001（方法論 + Decision Log）、Rule 003（TDD）、Rule 006（完工前驗證）、Rule 011（開發紀錄）、Rule 019（schema contract drift）、Rule 023（shared package 邊界）、Rule 035（migration apply pipeline）、Rule 037（MCP 工具呼叫）、Rule 038（context budget）、Rule 039（PowerShell-free authoring）、Rule 040（檔案寫入工具優先序）、`saome-dev-logging` skill

---

## 一句話總結

**header 的「餘額」槽位原本讀的是**計數型** metric（`stampCount` / `pointsBalance` / `spendAccumulated`），2026-11-08 補上貨幣單位之後變成「蓋章 11 次顯示成 `11元`」的語意錯配。本次新增四個專屬貨幣 metric（`stampBalance` / `rewardBalance` / `multipassBalance` / `cashbackBalance`）讓每種餘額卡讀自己的金額，計數 metric 繼續服務卡面欄位；同時**完整移除** `storedValue`（型別 / payload / read-back 三層）——查證後確認它沒有任何讀者，SAOME 從來沒有「儲值條」這個 surface。舊資料走「schema `.default(0)` ＋ backfill migration」雙軌相容。**

| 面向 | 改動 | 落地位置 |
|---|---|---|
| Shared schema | 新增 4 個 balance metric、四者 `.default(0)`、`emptyPassValuesMetrics` 補齊、integer / non-negative 集合調整 | `packages/shared/schemas/passValues.ts` |
| Shared formatter | `HEADER_BALANCE_METRIC` 改映射、`PasscreatorPassValues` 刪 `storedValue`、`balance` 分支不再寫 `storedValue` | `packages/shared/logic/passFieldFormatter.ts` |
| Backend 傳輸層 | 型別 + create payload + update payload + read-back 三層刪 `storedValue` | `apps/backend/src/shared/lib/passcreator/v3-pass-types.ts`、`v3-pass.ts` |
| DB | backfill migration（70 holder + 70 registered event）| `supabase/migrations/20261110000001_031_backfill_balance_metrics.sql` |
| Frontend | **無改動** | — |

---

## 已做變更

### 1. Shared schema — 四個新 metric 與相容策略

```ts
export const PASS_VALUE_METRICS = [
  'giftPoints', 'pointsBalance', 'carryoverBalance', 'spendAccumulated',
  'visitCount', 'stampCount',
  // 2026-11-10 — the four balance-card header metrics
  'stampBalance', 'rewardBalance', 'multipassBalance', 'cashbackBalance',
] as const;
```

**相容策略是雙軌的**，理由是兩者各覆蓋一半風險：

| 機制 | 覆蓋 |
|---|---|
| schema `.default(0)` | migration 套用之後、程式部署之前寫入的 row（deploy 瞬間的寫入）；以及未來任何漏填的 writer |
| backfill migration | 存量資料**物理一致**（JSONB 實際帶這四個 key），讓 zod 讀法與直接讀 JSONB 的程式看到同一份東西 |

只做其中一半都會留下缺口：只有 default → 存量 JSONB 缺 key；只有 migration → deploy 瞬間的 row 缺 key。

**其餘六個 metric 維持必填**——這是 `emptyPassValuesMetrics`（回傳 10 個 key）與 strict invariant 的分界。

整數 / 非負規則：

- `PASS_VALUE_INTEGER_METRICS` **不收**這四個（貨幣金額可有小數，同 `spendAccumulated`）。
- `PASS_VALUE_NON_NEGATIVE_METRICS` **要收**這四個（餘額不可負）。

`passValueMetricSchema` 是 `z.enum(PASS_VALUE_METRICS)` → **Scanner 階段不需要再改 enum**，`metric_delta` 直接就能對新 metric 下單。

### 2. Shared formatter — 映射改寫

```ts
const HEADER_BALANCE_METRIC: Record<BalanceCardType, PassValueMetric> = {
  stamp_card: 'stampBalance',
  reward_card: 'rewardBalance',
  cashback_card: 'cashbackBalance',
  multipass: 'multipassBalance',
};
```

卡面欄位（`FACE_FIELD_METRIC`）**不動**——`totalStamps` 仍讀 `stampCount`、`pointsBalance` 卡面仍讀 `pointsBalance`、`accumulatedSpendCashback` 仍讀 `spendAccumulated`。所以「卡面顯示計數、header 顯示金額」的分工保留。

### 3. `storedValue` 三層完整移除

| 層 | 位置 | 動作 |
|---|---|---|
| 型別 | `packages/shared/logic/passFieldFormatter.ts::PasscreatorPassValues` | 刪 `storedValue?: number` |
| 型別 | `apps/backend/src/shared/lib/passcreator/v3-pass-types.ts::PasscreatorPassValues` | 刪 `storedValue?: number` |
| payload | `v3-pass.ts` create payload（`runtimeData.storedValue`）| 刪 |
| payload | `v3-pass.ts` update payload（`data.storedValue`）| 刪 |
| read-back | `v3-pass.ts` `extractUpdateReadBack` 的欄位抽取 | 刪 |
| read-back | `v3-pass.ts` 的比對迴圈 | 刪 |

連帶清掉三段**建立在錯誤前提上**的註解敘述（「Wallet 的 header 與 stored-value strip 永不矛盾」、「stored-value strip 會自己加單位」）。

### 4. Backfill migration

`supabase/migrations/20261110000001_031_backfill_balance_metrics.sql`

```sql
-- 只補缺 key，用 jsonb_set，絕不用 ||（|| 會覆寫既有值）
UPDATE public.pass_holders
   SET pass_values_snapshot = jsonb_set(jsonb_set(jsonb_set(jsonb_set(...)))
 WHERE pass_values_snapshot IS NOT NULL
   AND jsonb_typeof(pass_values_snapshot -> 'metrics') = 'object'
   AND NOT (pass_values_snapshot -> 'metrics' ? 'stampBalance' AND ... );
```

**沒有用 `||`**——Rule 032 講的 silent overwrite killer：`||` 對每個 top-level key 獨立覆寫，已經有值的餘額會被洗成 0。

**但 `jsonb_set` 也不是「只補缺」的**——這點是 code review 階段才用 probe 查證出來的，先前（連同本 DEV LOG 的初版、Decision Log 的初版、migration 檔頭註解）都寫成「`jsonb_set` 既有 key 不動」，**那是錯的**：

```
jsonb_set('{"stampBalance":500}', '{metrics,stampBalance}', '0'::jsonb, true)
  → {"stampBalance":0}
```

`create_if_missing` 只控制「path 不存在時要不要建立」，path 已存在時它**取代**該值。

這個 migration 之所以安全，靠的是 **WHERE 子句只挑「四個 key 全缺」的 row**。四個 metric 在本次發版前是**全新**的，沒有任何 writer 寫過它們，所以套用當下不可能存在「只缺部分」的 row——row 要嘛四個都沒有，套用後就四個都有。

**probe 驗證**（對 production DB 讀）：套用後 0 列持有非零的 balance metric、0 列持有部分 key 集合、70/70 holder 與 70/70 registered event 都是 10-key metrics object。**沒有實際資料損毀**。

後續維護約束已寫進 migration 檔頭：**此語句不可重跑，WHERE 子句不可放寬**。若未來有 migration 需要處理「已帶部分 key」的 row，必須改用 per-key 的 `COALESCE(existing, 0)` 守衛。

沒有 `metrics` 物件的 row 跳過——那是「尚未進入 runtime value 流程」，跟「全零」是不同狀態。

---

## 兩個實作陷阱

### 1. MCP Supabase server 在 error state，migration 走不了預設路線

計畫指定用 `user-saome_supabase-apply_migration`。實際呼叫時：

```
CallMcpTool(server="user-saome-supabase", toolName="apply_migration")
  → MCP descriptor not found for user-saome-supabase/apply_migration
```

逐一試過 `user-saome-supabase` / `saome-supabase` / `saome_supabase` / `user-saome_supabase` 四種 server 名稱，全部同一個錯誤。`GetMcpTools` 顯示 server 存在但 `serverStatus: "error"`。

Rule 037 說「第一次 fail 立即切換成獨立工具名呼叫」——但這次連獨立工具名都不可用（`GetMcpTools` 列出來的工具全在 error 狀態的 server 上），所以不是 wrapper 用錯，是 **server 本身沒連上**。

**替代路線**：production DB 的密碼在 Cloudflare Hyperdrive 設定裡，repo 沒有，也不可能在本地開一條 postgres.js 直連。但 repo 裡已經有**前例**——migration 028 / 029 / 030 都是用「one-off remote Worker + 真實 HYPERDRIVE binding」套的。

所以本次沿用同一條路線：

```
npx wrangler dev --remote --config wrangler.tmp031.jsonc --port 8799
curl "http://127.0.0.1:8799/?mode=dry-run"   → 先看影響範圍
curl "http://127.0.0.1:8799/?mode=apply"     → 再寫
```

one-off worker 腳本 + wrangler config 寫完即刪（`npm run check:oneoff` 會擋 repo 內的臨時腳本），不留痕跡。

**套用結果**：

```
holdersNeedingBackfill: 70
registeredEventsNeedingBackfill: 70
holdersUpdated: 70
eventsUpdated: 70
```

後續驗證（用**不同 query 形狀**避免 Hyperdrive 結果快取）：

```json
{ "holders": { "with_ten_metrics": 70, "total": 70 },
  "events":  { "with_ten_metrics": 70, "total": 70 } }
```

### 2. Hyperdrive 會快取查詢結果——「套用後仍缺 key」的驗證讀數是假的

apply 的回應裡有一行：

```json
{ "holdersUpdated": 70, "stillMissingHolders": 70 }
```

剛剛才寫入 70 rows，下一秒卻說還缺 70——**矛盾**。

第一反應是「UPDATE 沒生效」。但實際上是 Hyperdrive 的**結果快取**：verify 的 count 查詢跟 dry-run 的 count 查詢**正規化後是同一個 query text**（註解、空白都會被正規化掉），所以拿到的是套用前的快取結果。

驗證方式換成不同的 query 形狀（用 `jsonb_object_keys` 數 key 數量而不是 `?` 運算子），就拿到正確答案：70/70 都有 10 個 key。

**這個坑跟 repo 裡既有的 migration 30 經驗一致**（030 的 registry entry 特別註記了 Hyperdrive 快取對重複查詢的影響）。寫法上，one-off worker 的每條 count 查詢都加了 `/* ${nonce} */` 註解來打散快取 key。

### 3. `passValuesMetricsSchema` 加了 `.default(0)` 之後，輸出型別變了

`.default(0)` 讓這四個欄位在**輸入**上變成 optional、**輸出**上變成 required。這是刻意的（解析後一定有值），但副作用是：所有手寫 `PassValuesMetrics` literal 的地方都會少一個必填 key → typecheck 紅。

受影響的測試 fixture 都補上了四個 key（`passValueService.test.ts`、`passValueBackfill.test.ts`）。

---

## Code review 階段的三個修正

初版實作完成後走了一輪 code review，發現三個問題。三個都在本 session 內修掉並各自驗證過。

### A. `jsonb_set` 的語意被寫錯了（migration + registry + Decision Log + DEV LOG 四處）

初版把 `jsonb_set` 描述成「只補缺 key、既有 key 不動」。這是**錯的**——probe 實測 `jsonb_set` 會取代已存在的值（見上節）。

影響範圍：migration 檔頭註解、`.applied-migrations.json` 的 registry 註記、Decision Log 決定四、DEV LOG migration 段落——四處都寫錯了，全部改成「`jsonb_set` 會取代；安全性靠 WHERE 子句只挑四個 key 全缺的 row」。

**資料本身沒有受損**（probe：0 列非零餘額、0 列部分 key 集合）。這次的收穫是：**「用某個 API 的語意做安全性保證」之前，先用 probe 驗一次**，不能靠記憶寫下來。

### B. reducer 的 `registered` 分支會讓 legacy event 產生 NaN

`reducePassValues` 的 `registered` 分支原本是：

```ts
metrics = { ...event.payload.metrics };   // 覆蓋
```

拆分前寫入的 `registered` event 只帶六個 legacy key。覆蓋之後，四個 balance key 在 snapshot 裡**完全消失**——之後針對該 key 的 `metric_delta` 會算出 `undefined + delta` = **NaN**。

改成合併：

```ts
metrics = { ...emptyPassValuesMetrics(), ...event.payload.metrics };
```

缺少的 key 補 0，與 schema `.default(0)` 的語意一致。

backend 的正常路徑看不出這個差異（event 進 DB 前都過 `passEventSchema.parse`，`.default(0)` 會補齊），但 reducer 的文件明說它「也會被餵沒有經過 schema 的事件」。

**TDD 驗證**：新增回歸測試 `packages/shared/logic/passValueCalculator.test.ts` → "treats a LEGACY registered event (six legacy metrics only) as zero balances"。RED 階段（stash 掉修正）得到 `expected NaN to be 50`，GREEN 階段 40/40 通過。

### C. 型別 drift 守衛寫在 `*.test.ts` 裡是無效的

`PasscreatorPassValues` 在 shared 與 backend 各宣告一份。TypeScript 不會自動比對兩份獨立宣告。

第一版守衛寫在 conformance 測試檔裡——但 backend 的 `tsconfig.json` 有：

```json
"exclude": ["node_modules", "dist", "**/node_modules", "**/*.test.ts", "vitest.config.ts"]
```

**測試檔根本不會被 `tsc --noEmit` 檢查**，守衛形同不存在。而且守衛內容本身也是同義反覆（拿自己剛建的 literal 比對自己），抓不到任何 drift。

改成放在 `apps/backend/src/shared/lib/passcreator/v3-pass-types.ts`（在 `src/**/*.ts` 內，**會**被 typecheck），用精確的 `keyof` 比對：

```ts
type Equal<X, Y> =
  (<T>() => T extends X ? 1 : 2) extends <T>() => T extends Y ? 1 : 2 ? true : false;
type Assert<T extends true> = T;

export type PasscreatorPassValuesInSync = Assert<
  Equal<
    keyof PasscreatorPassValues,
    keyof import('@saome/shared/logic/passFieldFormatter').PasscreatorPassValues
  >
>;
```

**為什麼不用「雙向可賦值」**：多出來的**選用**欄位仍然雙向可賦值（另一邊只是讀到 `undefined`），只在單邊加一個 optional field 會完全溜過。

**實測守衛有效**：在 backend 介面加一個 optional 欄位 → typecheck 報 `error TS2344: Type 'false' does not satisfy the constraint 'true'`；移除後恢復綠。

---

## 驗證輸出

依 `.cursor/rules/006-verification.mdc`：

| 項目 | 指令 | 結果 |
|---|---|---|
| typecheck (shared) | `npm run typecheck --workspace=packages/shared` | exit 0 |
| typecheck (backend) | `npm run typecheck --workspace=apps/backend` | exit 0 |
| test (shared) | `npm test --workspace=packages/shared` | 34 files / **895 passed** |
| test (backend) | `npm test --workspace=apps/backend` | 50 files / **828 passed**, 23 skipped |
| lint (repo) | `npm run lint` | exit 0（warning 全為既有 frontend 檔案）|
| lint (本次改動檔) | `npx oxlint <changed files>` | 0 error（1 warning 在未改動的行）|
| check:migrations | `npm run check:migrations --workspace=apps/backend` | OK — **29 migrations registered** |
| check:oneoff | `npm run check:oneoff` | OK — no one-off scripts |
| coverage (shared) | `npm run test:coverage --workspace=packages/shared` | **83.88%** stmts / 89.84% branch / 87.17% funcs / 83.87% lines |
| coverage (本次改動檔) | 限定 include 掃描 | `passFieldFormatter.ts` 93.5% lines、`passValueCalculator.ts` 88.09% lines — 合計 **92.85%** |
| migration 套用 | one-off Hyperdrive worker | 70 holder + 70 registered event，驗證 10/10 key |
| drift 守衛實測 | 加 optional 欄位 → typecheck | 失敗（TS2344）；移除後綠 |

> **coverage 工具的兩個既有問題**（與本次改動無關，已用 stash 驗證）：
> 1. `@vitest/coverage-v8` 沒有被**任何** workspace 宣告在 `package.json`，所以 `npm run test:coverage` 開箱即壞。本次用 `npm install --no-save @vitest/coverage-v8@3.2.7` 臨時安裝（版本需對齊 vitest 3.2.7，裝 5.1.0 會版本衝突）——**沒有動 `package.json` / `package-lock.json`**。
> 2. backend 的 v8 coverage 報告 statements / lines 全是 0%（branch / funcs 正常）。這是 workerd pool 與 v8 provider 的既有不相容，**clean tree 跑出來完全相同**（stash 驗證），且 CI 根本沒有跑 coverage 這一步。
>
> 另外 `packages/shared` 的 `lint` script 指向 `eslint`，但該套件在這個 workspace **沒有安裝**（`node_modules/.bin/eslint` 不存在）。這也是既有問題；repo 實際的 lint 入口是 root 的 `npm run lint`（oxlint）。本次改動的 shared / backend 檔案另外用 `npx oxlint` 掃過，0 error。

**Migration**：本次有 DB 變更（data backfill）。commit footer 需填實際使用的套用機制（見下）。

> **套用機制的差異要寫清楚**：這次走的**不是** `saome_supabase` MCP，所以 Supabase 的 `schema_migrations` ledger **不會**有 031 這筆。schema / data 物件本身是活的，但 ledger 沒有。本地 `.applied-migrations.json` 記錄了同一件事，檔案 header 與 registry 的描述一致（避免下次有人看到 ledger 缺 031 而重跑）。

---

## 測試覆蓋

### shared

- `schemas/passValues.test.ts`
  - `emptyPassValuesMetrics()` 解析後是 10 個 key
  - `rejects a missing LEGACY metric`（六個必填的仍必填）
  - `defaults a missing BALANCE metric to 0`（四個新的走 default）
  - `exposes a SEPARATE balance metric per balance card type`
  - integer 集合 invariant 改成「除 `spendAccumulated` 與四個 balance metric 外」
  - `allows a fractional balance metric` / `rejects a negative balance metric`
- `logic/passFieldFormatter.test.ts`
  - `the payload NEVER carries a storedValue`（四種餘額卡）
  - `each balance card type reads ITS OWN balance metric`（legacy 計數 metric 放在 snapshot 裡也**不會**被誤用）
  - `a fractional cashbackBalance stays a number`（header 字串 + 卡面數字）
  - 刪掉 `storedValue stays a NUMBER` 這條以錯誤前提寫成的測試
- `logic/passValueCalculator.test.ts`
  - `buildInitialMetrics` 期待 10 個 key
  - `accumulates a BALANCE metric delta`（reducer 對新 metric 的一般路徑）

### backend

- `shared/lib/passcreator/v3-pass-update.test.ts`
  - `NEVER sends a pass-level storedValue`
- `modules/pass-templates/tests/passValueService.test.ts` — payload 期待值去掉 `storedValue`
- `modules/pass-templates/tests/register.runtimeValues.test.ts` — 同上
- `modules/pass-templates/tests/passValueBackfill.test.ts` — fixture 補齊 10 個 key

---

## 已知限制

1. **既有 reward / cashback 持卡人的 header 餘額會顯示 `0元`**（新 metric 初始 0）。既有數值仍留在卡面欄位（`pointsBalance` / `spendAccumulated`）不動。**這是刻意的**——header 槽位顯示的是「餘額」，不是「累計」。
2. **既有 stamp / multipass 持卡人的 header 餘額也會顯示 `0元`**——從前顯示的是被誤當成金額渲染的蓋章**次數**（`stampCount = 11` → `11元`）。那個「11元」本來就是單位錯配的錯誤呈現，新版不再顯示。
3. **`storedValue` 移除不產生任何可見變更**——查證後確認 SAOME 沒有讀者。
4. **Supabase `schema_migrations` ledger 缺 031**（MCP 不可用，走 Hyperdrive worker 路線）。本地 registry 是這條 migration 的執行紀錄。**不要重跑**。
5. **Scanner 還沒開始餵新的 balance metric**——schema / reducer / formatter 端已可接受，但實際資料源屬 Scanner 階段計畫。在那之前，四種餘額卡的 header 餘額一律是 `0元`。
6. **migration 031 的 UPDATE 語句不可重跑、WHERE 子句不可放寬**——它的安全性建立在「只挑四個 key 全缺的 row」這個前提上（見上文 code review 段落 A）。未來若要處理已帶部分 key 的 row，必須改用 per-key 的 `COALESCE(existing, 0)` 守衛。

---

## 後續 work item

- [ ] **P1**：Scanner 的 `metric_delta` 來源 — 誰在什麼時機餵 `stampBalance` / `rewardBalance` / `multipassBalance` / `cashbackBalance`。enum 已放行，reducer 不用改，但資料源還沒接。
- [ ] **P2**：既有 Passcreator 模板的 bulk PATCH 補發（上游模板在本 repo 之外，改不到）。
- [ ] **P3**：`schema_migrations` ledger 補登 031 — 等 `saome_supabase` MCP 恢復連線後，用 `execute_sql` 補一筆 ledger 記錄，或明確決定「Hyperdrive worker 路線的 migration 一律不進 ledger」並寫進 Rule 035。

---

## 參照

- `runs/decisions/2026-11-10-pass-balance-metric-split.md` — 決策層（含前提修正）
- `runs/improvements/feedback/20261110-upstream-payload-shape-is-not-a-ui-surface.md` — self-improvement trace
- `runs/decisions/2026-11-08-pass-balance-currency-unit.md` — 前置決策（末尾有本次追加的勘誤）
- `DEV/11-2026/1108-pass-balance-currency-unit.md` — 前置 DEV LOG（末尾有本次追加的勘誤）
- `packages/shared/logic/spendTier.ts::formatTierAmount` — 餘額槽位沿用的 formatter
- `supabase/migrations/20261110000001_031_backfill_balance_metrics.sql` — 本次的 migration
