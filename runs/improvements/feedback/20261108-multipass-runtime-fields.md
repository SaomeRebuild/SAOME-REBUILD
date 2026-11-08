# 2026-11-08 — Multipass 三槽位 runtime 欄位（空白槽位 → 數值+單位打包字串，預覽與 Wallet 共用 formatter）

> 實作 `runs/decisions/2026-11-08-multipass-runtime-fields.md` 的完整 trace。
> 本篇記錄「過程中撞到什麼、為什麼這樣改」，決策本身在 Decision Log。

## 起因

Multipass 卡在 Step 3 綁了 `multipassCompleted` / `multipassRewardContent` / `multipassPointsToNextTier` 三個槽位，tenant 重推 Step 8、發卡到 Wallet——**三個槽位全是空白**。

第一反應是「推導邏輯寫錯了」。但實際上根本沒推導邏輯：`formatPassValues` 的 generic loop 依賴 `FACE_FIELD_METRIC` 這張「裸 metric 讀取」的 map，三個 key 都不在裡 → loop 直接跳過 → **整包不輸出**。

而**編輯器預覽**對這三個槽位顯示的是 i18n 靜態示意值（`1次` / `2次集滿` / `R10折扣`）。所以狀態是「預覽承諾了東西，Wallet 從來沒有兌現」——跟 2026-10-27 拜訪次數線是**完全同型**的病，只是槽位家族不同。

## 三個實作陷阱

### 1. 「規格三條分支」其實是一個定義

規格寫了三條：3-1（第一階 n>0 → n）、3-2（n=0 且無下一階 → 0）、3-3（n=0 且有下一階 m → m）。

第一版照抄成三個 `if`，寫到一半發現自己在重複算同一件事。改寫成「**next tier = 排序後第一個 `stampsNeeded > stampCount` 的階**」之後，三條規則自然掉出來：

- 3-1：`[n=3, m=8]`、stamp=0 → next=n=3 → 差距 3 ✅
- 3-2：`[n=0]`、stamp=0 → 無 next → 差距 0 ✅
- 3-3：`[n=0, m=2]`、stamp=0 → next=m=2 → 差距 2 ✅

**關鍵收穫**：這個定義天然涵蓋**非初始狀態**（持有者已集 1 次、門檻 2 → 差距 1）。規格原本只寫初始派發值，但 Scanner 事件語意因此**不需要另外寫一份推導**——同一個函式直接用。

照抄規格分支的話，非初始狀態就得另外補一份 code path，然後那兩份會漂移。

### 2. `FACE_FIELD_METRIC` 的語意不能擴張

`FACE_FIELD_METRIC` 的語意是「**裸 metric 讀取**」——map 裡的每一個 key 都對應「從 snapshot 取一個數字直接放進去」。它**不是**「這個 key 要出現在 payload 裡」。

`multipassCompleted` 之所以會被寫進那段「stamp 家族為何被排除」的說明裡，是因為它長得像個計數器。但它推導出來的是**帶單位的字串**，不是裸數字。

留著它的話（哪怕只在 map 裡、靠後面的分支覆寫）就是 generic loop 與專用分支兩處維護——順序反轉就漏出裸數字。跟 2026-10-27 折扣線遇到的問題一模一樣。

修法跟折扣線一致：**從 `FACE_FIELD_METRIC` 移除**，讓專用分支成為唯一寫入點；同時在 generic loop 加一道 **defence-in-depth skip**，讓「未來有人把它加回 map」這件事不可能靜默發生。

### 3. ZAR 的符號不是「需要翻譯的單位」

`formatMultipassRewardContent` 寫的時候，第一版照抄了前端 i18n 的 `R{{amount}}折扣` 寫成 `R{{amount}}折扣`，跟 Wallet 端不一致。

**根因是把「貨幣標記」當成「需要翻譯的單位」**。蘭特符號 `R` 在兩種語言下都一樣，它是貨幣本身；`off` / `折扣` 才是需要翻譯的部分。

修法：`R` 固定放前面不進翻譯分支，兩種語言都產出 `R10 off`。這跟 `logic/spendTier.ts::formatTierAmount` 的既有規則一致——**遇到跟既有 formatter 不一致時，先去看既有 formatter 怎麼做**，不要自己推一套。

### 4. `PassEventSyncTarget` 少帶一個輸入 → 同一張卡兩個請求形狀不同

`passValueService.ts` 的 event sync target 本來就沒有 tier ladder。發行路徑有階梯 → 推導得出「Reward」與「To Next Tier」；PATCH 路徑沒有 → 算不出來。

這跟拜訪次數線補 `language` / `currency`、折扣線補 `discountTier` 是**同一個道理**：

> **PATCH 路徑必須重現發行路徑的每一個輸入，否則同一個 formatter 會算出不同的結果。**

而共用 formatter 的整個目的就是讓這件事不可能發生——結果第一個漏掉的輸入就讓它發生了。

## 一個 preview 特有的陷阱：沒有持有者

編輯器預覽沒有 pass holder，所以 `stampCount` 從哪來？

答案是 **0**——那正是 pass 第一次 render 時的狀態。`Cumulative` 顯示 `0次`、`To Next Tier` 顯示「從 0 到下一階的差距」。

**不是**「preview 用一個假的示範數字」（像 `VISIT_COUNT_PREVIEW_VALUE = 5` 那樣）。拜訪次數線用假數字是因為它是**累積型**計數器；multipass 的初始值有**明確語意**（0 次），用假的示範數字反而會讓預覽跟真卡的第一次 render 不一致。

## 影響面

三個槽位都是 multipass **專屬**（不是 common 欄位），所以影響面比拜訪次數線（common，所有綁了它的模板都算）小很多——只有綁了這三個槽位的 multipass 模板需要重推 Step 8。

跟其他線一樣，重推前走 400 fallback：其他槽位照常同步，這三個槽位留空（degraded）。

## 驗證

```
npm run typecheck --workspace=packages/shared   → exit 0
npm run typecheck --workspace=apps/backend      → exit 0
npm run typecheck --workspace=apps/frontend     → exit 0
npm run lint                                       → exit 0（僅既有 warning）
npm test --workspace=packages/shared             → 883 passed (34 files)
npm test --workspace=apps/backend                 → 824 passed + 23 skipped (50 files)
npm test --workspace=apps/frontend                → 2081 passed (153 files)
npm run verify:i18n --workspace=apps/frontend     → 21 namespace / 42 locale 檔通過
npm run check:migrations --workspace=apps/backend → 20 migrations，無 drift
npm run check:oneoff                               → 通過
U+FFFD 掃描（23 個改動檔）                        → 0 命中
```

## 順帶抓到一個**既有**的 backend 測試 flaky（跟本次改動無關，但被本次改動放大）

跑完整 backend suite 時抓到一次：

```
FAIL src/modules/pass-templates/tests/register.runtimeValues.test.ts
  > memberLevel at issuance > free membership card: sends the tier name as data.memberLevel
  Error: Test timed out in 5000ms.
```

**第一件事是判斷「是不是我造成的」**，方法固定兩步：

1. `git stash` 掉全部改動，在 **base commit** 上重複跑同一組檔案 → **6 跑 1 敗**，失敗模式**完全相同**（同樣的 `Test timed out in 5000ms`、同樣的測試）。
2. 結論：**既有 flaky**，不是本次引入。

根因：vitest 預設 `testTimeout = 5000ms`，而這些 integration test 會**真的**走本機 Postgres（透過 Hyperdrive）與真的 passcreator 形狀的 HTTP 呼叫 —— 單一測試本來就要 2–5 秒，剛好壓在 5 秒邊上。

**但本次改動讓它更容易爆**：`register.runtimeValues.test.ts` 從 18 個測試長到 23 個，**在同一個本機 DB 上多排 5 次完整註冊流程**，排隊時間累積上去。

修法（根因不是繞過）：`apps/backend/vitest.config.ts` 顯式設 `testTimeout: 30_000` / `hookTimeout: 30_000`。30 秒對「真的打 DB」的 integration test 是合理上限，而且**不會掩蓋真正的 hang**（真的 hang 仍然在 30 秒失敗）。

驗證：修完後同一組兩個檔案**連跑 6 次全綠**（修前 base commit 6 跑 1 敗）。

Rule 016 對照：`apps/backend/vitest.config.ts` 已在 `apps/backend/tsconfig.json` 的 `exclude` 清單內（`"exclude": [..., "**/*.test.ts", "vitest.config.ts"]`），**不需要**同步 `tsconfig.node.json`；本次沒動 dependency / lockfile / alias / CI workflow，其餘 8 個 surface **不需變更**。

### 教訓 E

> **flaky 測試要先判斷「是不是我造成的」，再判斷「要不要修」。**

判定方法固定兩步：(1) `git stash` 到 base commit 重複跑足夠次數；(2) 確認失敗模式**完全相同**（同樣的 timeout、同樣的斷言），才叫同一個 bug。

本次如果直接跳過「是我的改動嗎」、把 timeout 調大就宣稱「順手修好」，就會**把既有問題的責任偷渡進本次 commit**，而且下次誰再遇到同一個 flaky 會以為「已經修過了」。分清楚「既有 bug」與「本次引入」是誠實 commit 敘述的前提。

另一個要點：**「不是我造成的」不等於「不用管」** —— 本次改動讓既有 flaky 更容易爆（多 5 個測試排同一個本機 DB），該修還是得修，只是 commit 敘述要講清楚這是既有問題。

## 教訓

1. **「規格列了幾條分支」不等於「程式要寫幾條分支」。** 先找那幾條分支背後的**共同定義**，用一個定義涵蓋它們 —— 順便把規格沒寫到的情況（此處：非初始狀態）一起涵蓋掉。
2. **map 的語意比 map 的內容重要。** `FACE_FIELD_METRIC` 意思是「裸 metric 讀取」；一旦塞進需要推導的值，就製造了第二個寫入點。
3. **貨幣標記 ≠ 可翻譯單位。** `NT$` / `R` 是貨幣本身，兩種語言一樣；`off` / `折扣` 才翻譯。跟既有 formatter 不一致時先去看既有 formatter。
4. **共用 formatter 的前提是「輸入集合相同」。** 漏帶一個輸入（這次是 tier ladder），共用 formatter 的保證就失效。
5. **preview 的假值要對齊「第一次 render 的真值」。** 累積型計數器可以用示範數字；初始狀態有意義的槽位（0 次）就必須用 0。
6. **flaky 測試要先判斷「是不是我造成的」，再判斷「要不要修」。** 判定方法固定兩步：`git stash` 到 base commit 重複跑足夠次數 + 確認失敗模式完全相同。本次抓到 backend `register.runtimeValues.test.ts` 的 `Test timed out in 5000ms` —— base commit 6 跑 1 敗（既有 flaky，vitest 預設 5s timeout 對「真的打本機 Postgres」的 integration test 沒有餘裕），但本次改動讓該檔從 18 個測試長到 23 個、排同一個本機 DB，所以更容易爆。修法是根因修正：`apps/backend/vitest.config.ts` 顯式設 `testTimeout: 30_000` / `hookTimeout: 30_000`（不會掩蓋真 hang）。修完 6 跑全綠。「不是我造成的」不等於「不用管」——但 commit 敘述必須講清楚這是既有問題，不能把責任偷渡進本次 commit。

## 後續

- ⏳ Scanner 事件語意（`runs/plans/2026-10-24-pass-scanner-event-semantics.md`）確定後，確認 `stampCount` 與「集滿次數」是否要拆成兩個 metric。
- ⏳ 既有 multipass 模板需 tenant 重推 Step 8 才會顯示這三個槽位（不做 bulk PATCH）。
- ⏳ 其餘 stamp 家族槽位（`totalStamps` / `stampsRemaining` / `availableRewards`）的 runtime 推導另案處理。
- ⏳ 需 Passcreator API key 的手動 probe：推 multipass 模板 → 註冊 → 確認 Wallet 三槽位顯示正確 → 再 PATCH 確認不漂移。
