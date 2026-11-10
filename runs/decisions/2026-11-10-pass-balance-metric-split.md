# Decision：餘額槽位拆成四個專屬貨幣 metric，並從 Passcreator 契約移除 `storedValue`

- **日期**：2026-11-10
- **狀態**：已實作
- **決策層**：本檔
- **實作層**：`DEV/11-2026/1110-pass-balance-metric-split.md`
- **前置**：`runs/decisions/2026-11-08-pass-balance-currency-unit.md`（餘額槽位補貨幣單位）— 該檔的「儲值條」前提有誤，見下方「前提修正」

---

## 背景

2026-11-08 的決策把 Wallet 上「餘額」槽位（`balance`）從裸數字改成帶單位的字串（`0元` / `NT$ 0` / `R0`），共用折扣卡既有的 `formatTierAmount`。但那次決策**刻意不碰** `HEADER_BALANCE_METRIC` 的 metric 綁定，理由是「那是帳務事實，屬另一個決策範圍」——本次就是那個決策。

### 現況問題：槽位顯示的語意與它的單位對不上

`packages/shared/logic/passFieldFormatter.ts` 的 `HEADER_BALANCE_METRIC` 綁的是**計數型** metric：

```ts
const HEADER_BALANCE_METRIC: Record<BalanceCardType, PassValueMetric> = {
  stamp_card: 'stampCount',        // 蓋章數
  reward_card: 'pointsBalance',     // 點數
  cashback_card: 'spendAccumulated',// 累積消費
  multipass: 'stampCount',
};
```

但 `balance` 槽位在 2026-11-08 之後走的是 `formatTierAmount`——**貨幣金額**的 formatter。於是：

| 卡片 | 讀到的 metric | 語意 | 渲染結果 |
|---|---|---|---|
| stamp_card | `stampCount = 11` | 蓋章**次數** | `11元` ❌ 單位錯配 |
| reward_card | `pointsBalance = 500` | 點**數** | `500元` ❌ 單位錯配 |
| cashback_card | `spendAccumulated = 199.99` | 累積**消費額** | `199.99元` ✓ 唯一語意吻合的一個 |

蓋章次數被說成「11 元」，點數被說成「500 元」。2026-11-08 的決策把**單位**補對了，卻把**數值語意**留在錯配狀態——補單位反而讓錯配變得更明顯（原本是裸的 `11`，看不出單位問題；變成 `11元` 之後一眼就發現數字不對）。

### 為什麼不能沿用現有 metric

`stampCount` 與 `pointsBalance` 各自都還有**正當的讀者**：

- `stampCount` → 卡面「已蓋章數」（`totalStamps`）
- `pointsBalance` → 卡面「現有點數」
- `spendAccumulated` → 卡面「累積消費」與折扣等級判定

所以不能把它們「改成」貨幣 metric——那會讓卡面欄位也一起壞掉。正確做法是**新增**四個專屬的貨幣 metric，讓 header 槽位與卡面欄位各讀各的。

---

## 前提修正（2026-11-10）

前一版計畫與 2026-11-08 的紀錄建立在「Wallet 右上角有儲值條（stored-value strip）會自行渲染」這個**錯誤前提**上。

實際查證（全 repo 搜尋 `storedValue`）：

| 位置 | 結論 |
|---|---|
| `apps/frontend/**` | 唯一的 `storedValue` 是 `useStorage.ts` 的 localStorage state，與 Passcreator 無關 |
| `apps/backend/src/**` | 只有三處**寫入/轉送**（`passFieldFormatter.ts`、`v3-pass.ts` ×2），沒有任何**讀者** |
| `packages/shared/**` | 只有 formatter 的寫入端 |
| `fixtures/passcreator/v3/v3-list.json` | 每筆 pass 都帶 `storedValue`——這是**上游資料形狀**，不代表 SAOME 模板有綁定它 |

**結論：SAOME 沒有儲值條這個 surface。`storedValue` 從未被任何 UI 讀取。**

這帶來兩個後果：

1. **移除 `storedValue` 不產生任何使用者可見的行為變更**（原本就沒有東西顯示它）。這是「完整移除、不留永遠 `undefined` 的死路徑」的安全基礎。
2. 2026-11-08 的 Decision Log / DEV LOG / plan 需**追加勘誤段落**（原文保留不改寫），指出當時的前提錯誤並指向本檔。

2026-11-08 的 Decision Log 決定二原文寫著：

> `storedValue` 維持數字，不跟著變字串…… Wallet 右上角的儲值條**本來就會自己用貨幣格式呈現**。

後半句是憑空想像的產品表面。前半句（型別是 float）仍然正確。

---

## 選項與決定

### 決定一：四個 balance 卡種各給一個專屬貨幣 metric

| 候選 | 行為 | 結果 |
|---|---|---|
| A | 共用一個 `balance` metric | 四種卡共用同一個數值 → 獎勵卡的餘額會出現在現金回饋卡上。這是 `HEADER_BALANCE_METRIC` 這張表存在的**全部意義**（它存在的理由就是「每個卡型讀自己的 metric」） |
| B | 沿用 `stampCount` / `pointsBalance` / `spendAccumulated`，但把它們解讀成金額 | 破壞卡面欄位（`totalStamps`、`pointsBalance` 卡面）與折扣等級判定（`spendAccumulated`） |
| **C（採用）** | 新增 `stampBalance` / `rewardBalance` / `multipassBalance` / `cashbackBalance` 四個專屬 metric | header 槽位讀專屬 metric，卡面欄位繼續讀計數 metric，兩者互不干擾 |

**決定：C。**

映射（`packages/shared/logic/passFieldFormatter.ts::HEADER_BALANCE_METRIC`）：

```ts
const HEADER_BALANCE_METRIC: Record<BalanceCardType, PassValueMetric> = {
  stamp_card: 'stampBalance',
  reward_card: 'rewardBalance',
  cashback_card: 'cashbackBalance',
  multipass: 'multipassBalance',
};
```

**stamp 卡的語意**：蓋章不經由 Passcreator，但 stamp 卡 header 的「餘額」槽位維持**貨幣金額**語意（`stampBalance`，渲染為 `0元` / `NT$ 0` / `R0`），代表累計蓋章的**價值**，由 Scanner 的 `metric_delta` 加減——**不改成蓋章次數**。蓋章次數仍在 `stampCount`，仍在卡面。

### 決定二：`storedValue` 完整移除

三層全砍：

1. 型別 — `PasscreatorPassValues.storedValue?: number`（shared 與 backend 各一份）
2. payload 組裝 — `v3-pass.ts` 的 create payload 與 update payload
3. read-back 比對 — `v3-pass.ts` 的欄位抽取與比對

| 候選 | 行為 | 結果 |
|---|---|---|
| A | 保留型別，值永遠 `undefined` | 留下一條永遠走不到的死路徑，型別誤導後續開發者以為它還有意義 |
| B | 只刪寫入，保留型別與 read-back | 同上，而且 read-back 會去比對一個上游從不回傳的欄位 |
| **C（採用）** | 三層完整移除 | 契約乾淨，型別即文件 |

**決定：C。** 因為該欄位在 SAOME 鏈路上沒有任何讀者，也沒有對應的 UI surface（見「前提修正」），移除不產生可見變更。

上游 Passcreator 的回應仍可能帶 `storedValue`（那是上游的資料形狀），但我們不再**送**它，也不再**讀**它。

### 決定三：舊資料相容走「schema default ＋ backfill migration」雙軌

| 候選 | 行為 | 結果 |
|---|---|---|
| A | 只加 schema `.default(0)` | 存量 JSONB **實際上**仍缺這四個 key。zod 讀得到 0，但用 `jsonb` 直接讀的程式看到的是「key 不存在」——兩種讀法不一致 |
| B | 只做 backfill migration | migration 套用瞬間到新程式部署之間寫入的 row 仍缺 key，會被新 schema 拒絕 |
| **C（採用）** | 兩者都做 | 存量資料物理一致；deploy 瞬間的新資料由 schema default 兜住 |

**決定：C。**

- `passValuesMetricsSchema` 的四個新欄位加 `.default(0)`；**其餘六個維持必填**（這是 `emptyPassValuesMetrics` 與 strict invariant 的分界）。
- `emptyPassValuesMetrics()` 回傳 10 個 key。
- `PASS_VALUE_INTEGER_METRICS` **不收**這四個（貨幣金額可有小數，同 `spendAccumulated`）；`PASS_VALUE_NON_NEGATIVE_METRICS` **要收**（餘額不可負）。
- `passValueMetricSchema` 是 `z.enum(PASS_VALUE_METRICS)` → 自動允許 `metric_delta` 對新 metric 下單，**Scanner 階段不需要再改 enum**。

backfill migration：`supabase/migrations/20261110000001_031_backfill_balance_metrics.sql`

- 只補**缺**的 key（用 `jsonb_set`，**絕不用 `||`**——`||` 會覆寫既有值）。
- **但 `jsonb_set` 本身也不是「只補缺」的**：實測（2026-11-10 對 production DB 做 probe）確認 `jsonb_set(target, path, value, true)` 在 path 已存在時會**取代**該值——`create_if_missing` 只控制「path 不存在時要不要建立」，不會保留既有 leaf。probe：`jsonb_set('{"stampBalance":500}', '{metrics,stampBalance}', '0'::jsonb, true)` → `{"stampBalance":0}`。
  - 這個 migration 之所以安全，靠的是 **WHERE 子句**：它只挑「四個 key 全缺」的 row。四個 metric 在本次發版前是**全新**的，沒有任何 writer 寫過它們，所以套用當下不可能存在「只缺部分」的 row——row 要嘛四個都沒有，套用後就四個都有。套用後實測：0 列持有非零的 balance metric、0 列持有部分 key 集合。
  - **後續維護約束**（已寫進 migration 檔頭的註解）：這個語句**不可重跑**，WHERE 子句**不可放寬**。若未來有 migration 需要處理「已經帶部分 key」的 row，必須改成 per-key 的 `COALESCE(existing, 0)` 守衛，不能沿用本檔的形式。
- 沒有 `metrics` 物件的 row 直接跳過（那是「尚未進入 runtime value 流程」，跟「全零」是不同狀態）。
- 套用結果：70/70 holder snapshot、70/70 registered event 都變成 10-key metrics object，六個 legacy metric 的值原封不動。

### 決定四：不新增 DB 欄位，沿用既有 JSONB

沿用 `pass_holders.pass_values_snapshot` / `pass_events.payload` 的 JSONB。metric 是 JSONB object 的 key，不是 DB column——加欄位只會讓「一個 metrics object」變成「四個 metrics object 分散在多欄」，反而製造雙寫入來源。

### 決定五：`metric_delta` 不需要新事件型別

新 metric 透過既有的 `metric_delta` 事件餵資料，reducer 不需要任何 special case——`payload.metric` 是 enum，加進 `PASS_VALUE_METRICS` 就自動生效。

### 決定六：reducer 的 `registered` 分支改為「合併」而非「覆蓋」

| 候選 | 行為 | 結果 |
|---|---|---|
| A | `metrics = { ...event.payload.metrics }`（原本的覆蓋寫法） | 拆分前寫入的 `registered` event 只帶六個 legacy key。覆蓋會讓四個 balance key 在 snapshot 裡**完全消失**——之後針對該 key 的 `metric_delta` 會算出 `undefined + delta` = **NaN** |
| **B（採用）** | `metrics = { ...emptyPassValuesMetrics(), ...event.payload.metrics }` | 缺少的 key 補 0，與 schema 的 `.default(0)` 語意一致 |

**決定：B。**

這個差異在 backend 的正常路徑上看不到（event 進 DB 前都過 `passEventSchema.parse`，`.default(0)` 會補齊），但 reducer 的文件明說它「也會被餵沒有經過 schema 的事件」。手寫 event 或舊 ledger 的 replay 都會踩到 A。

已加回歸測試 `packages/shared/logic/passValueCalculator.test.ts`（"treats a LEGACY registered event (six legacy metrics only) as zero balances"），並驗證過 RED → GREEN：移除修正前該測試得到 `NaN`（預期 50）。

### 決定七：`PasscreatorPassValues` 兩份宣告加編譯期 drift 守衛

該介面在 shared 與 backend 各宣告一份。TypeScript 不會自動比對兩份獨立宣告——只改一邊照樣編譯過，問題要到 runtime 才現形（shared formatter 的 `z.object` 會靜默 strip 掉多出來的 key）。

| 候選 | 行為 | 結果 |
|---|---|---|
| A | 不加守衛 | 重複宣告，drift 靠人眼發現 |
| B | 在 `*.test.ts` 裡寫型別斷言 | **無效**——backend 的 `tsconfig.json` 有 `"exclude": ["**/*.test.ts"]`，測試檔根本不被 `tsc --noEmit` 檢查。守衛形同不存在 |
| **C（採用）** | 在 `apps/backend/src/shared/lib/passcreator/v3-pass-types.ts`（`src/**/*.ts` 內，**會**被 typecheck）加型別別名 | drift 直接讓 `npm run typecheck --workspace=apps/backend` 失敗 |

**決定：C。**

守衛的實作是精確比對兩邊的 `keyof`：

```ts
type Equal<X, Y> =
  (<T>() => T extends X ? 1 : 2) extends <T>() => T extends Y ? 1 : 2
    ? true
    : false;

type Assert<T extends true> = T;

export type PasscreatorPassValuesInSync = Assert<
  Equal<
    keyof PasscreatorPassValues,
    keyof import('@saome/shared/logic/passFieldFormatter').PasscreatorPassValues
  >
>;
```

**為什麼不是「雙向可賦值」**：雙向可賦值（`A extends B && B extends A`）太弱——多出來的**選用**欄位仍然雙向可賦值（另一邊只是讀到 `undefined`），所以只在單邊加一個 optional field 會完全溜過。精確比對 `keyof` 才抓得到。

已實測驗證守衛有效：在 backend 介面加一個 optional 欄位 → typecheck 報 `error TS2344: Type 'false' does not satisfy the constraint 'true'`；移除後恢復綠。

---

## 影響

| 影響 | 對象 |
|---|---|
| Shared | `packages/shared/schemas/passValues.ts` — 新增四個 metric、`.default(0)`、`emptyPassValuesMetrics` 補齊、integer / non-negative 集合調整<br>`packages/shared/logic/passFieldFormatter.ts` — `HEADER_BALANCE_METRIC` 改映射、`PasscreatorPassValues` 刪 `storedValue`、`balance` 分支不再寫 `storedValue` |
| Backend | `apps/backend/src/shared/lib/passcreator/v3-pass-types.ts` — 刪 `storedValue?: number`<br>`apps/backend/src/shared/lib/passcreator/v3-pass.ts` — create payload / update payload / read-back 三層刪除 |
| DB | `supabase/migrations/20261110000001_031_backfill_balance_metrics.sql`（已套用，70 + 70 rows）<br>`supabase/migrations/.applied-migrations.json` — 登記 |
| 測試 | shared schema / formatter / calculator；backend passcreator / service / conformance / backfill / runtimeValues |
| Frontend | **無改動** — 前端預覽不讀 `storedValue`（見「前提修正」） |

### 已知行為變更（刻意設計，非 bug）

- **既有 reward / cashback 持卡人，header 餘額會從「顯示既有點數 / 累積消費」變成 `0元`**（新 metric 初始 0）。既有數值仍留在卡面欄位（`pointsBalance` / `spendAccumulated`）不動。
- **既有 stamp / multipass 持卡人，header 餘額也會變成 `0元`** —— 從前顯示的是被誤當成金額渲染的蓋章**次數**（`stampCount = 11` → `11元`）。改成 `stampBalance` / `multipassBalance` 後初始值為 0。舊的「單位錯配」數字（`11元` 其實是 11 次蓋章）本來就是錯的呈現，新版不再顯示它。
- **四種餘額卡的 header 餘額在 Scanner 的 `metric_delta` 開始餵資料之前，一律是 `0元`** —— 這是刻意設計：header 槽位是「貨幣餘額」語意，而 Scanner 階段（誰在什麼時機餵 `stampBalance` 等）屬另一個決策範圍，本次只保證 schema / reducer / formatter 端已可接受。
- **移除 `storedValue` 不產生任何可見變更** —— 該欄位原本就沒有任何 UI 讀者。

### 影響範圍外

- Scanner 的實際 `metric_delta` 來源（誰在什麼時機餵 `stampBalance`）屬 Scanner 階段計畫，本決策只保證 schema / reducer / formatter 端已可接受。
- 既有 Passcreator 模板的 bulk PATCH 補發（本 repo 改不到上游模板）。

---

## 參照

- `runs/decisions/2026-11-08-pass-balance-currency-unit.md` — 前置決策（餘額槽位補單位）；其「儲值條」前提有誤，見該檔末尾勘誤段落
- `runs/decisions/2026-10-24-pass-runtime-value-model.md` — runtime value 帳本模型（事件帳本 vs snapshot cache）
- `runs/decisions/2026-10-27-pass-holder-spend-and-discount-tier.md` — `formatTierAmount` 的出處
- `packages/shared/logic/spendTier.ts` — `formatTierAmount`
- `DEV/11-2026/1110-pass-balance-metric-split.md` — 本次的 DEV LOG
- `runs/improvements/feedback/20261110-upstream-payload-shape-is-not-a-ui-surface.md` — feedback：上游資料形狀 ≠ 自家 UI surface
