# Decision：事件增量重算與月分區封存

## 背景

核准計畫要求把快照轉為讀取基底，僅讀取未折入的事件；遇到回溯事件則由完整帳本重算。另以月分區 detach 保留超過留存期的事件。執行期成本與 agent context 膨脹是兩個獨立問題，原始碼瘦身與 context guard 處理後者。

## 選項與決定

- 直接把原唯一鍵加上 occurred_at：可以建立分區，但會允許跨月份重複 idempotency key，也無法維持每個 holder 僅一筆 registered 的語意。
- **決定**：使用不分區的 pass_event_identities 保存全域 event ID、holder/key 與唯一 registered 限制；事件本體按 occurred_at 月分區。append_pass_event 在資料庫邊界回傳 live 或 archive 的既有事件。
- 同一 holder 的交易先取得 pass_holders 的 FOR UPDATE 鎖，再 append、讀快照及未折入事件、寫回快照與 folded_at。第三方更新在 commit 後執行。
- 排序倒置以 PostgreSQL 的 (occurred_at, created_at, id) tuple 比較判斷，避免 JavaScript Date 丟失微秒。倒置、快照缺失或缺少 freshness marker 時，重設 live 與 archive 的 fold 標記並讀取兩者完整聯集。
- 保留期由 shared 常數計算 UTC 完整月份 cutoff。僅對全部事件已折入快照的完整過期月分區進行 detach；不刪除事件。

## 影響

- Migration 032 與新版 append 呼叫必須協調發布。未取得實際 Supabase apply_migration 成功回應前，不填入 applied registry。
- archived 事件仍參與回溯重算、重複事件查找與 holder 事件存在判斷。封存不能讓 registered 或 idempotency 限制失效。
- 交易內同時更新 spend_amount、快照與快照更新時間。非法 delta 失敗會由交易回滾，不能只留下事件或 fold 標記。
- 正常增量路徑不載入完整帳本；回溯事件的全量重算保留原本中途餘額不得為負的判定。

## Migration 033：SQL 審查補強

### 背景

032 已套用，不修改原檔。僅有 INSERT identity trigger 無法阻止 UPDATE 改變帳本內容；archive 插入也可能繞過全域唯一限制。原封存函式僅處理已 detach 月份的 default 事件，導致初始化範圍之外的月份永久留在 live。

### 選項與決定

- **決定**：033 將 occurred_at 與 payload 加入 identity registry，保存完整 canonical tuple；既有資料若不一致或有重複事件 ID，migration 直接失敗，不修猜測值。live、archive 與 identity registry 禁止 UPDATE 改變帳本欄位，僅事件的 folded_at 可重設與重折入。
- archive INSERT 必須是已登記、完整 tuple 相符、已折入且已不存在 live 的事件。canonical occurred_at 加上 archive 分區主鍵避免同一 ID 被寫到另一月份。
- default 封存依實際已折入事件枚舉完整過期月份，自動建立 archive 分區。未折入事件保留 live；不依賴預先建立未來 live 月份，因此涵蓋初始化以外的舊月與未來月。
- 搬移使用同交易內分開的 DELETE／INSERT，經暫存表銜接，使 INSERT guard 可觀察 live 刪除結果；失敗由交易回滾。不能把 DELETE 與 archive INSERT 放在同一資料修改 CTE，因為使用同一快照。
- 封存先對 live 與 archive 兩棵分區樹取得遞迴 ACCESS EXCLUSIVE 鎖，再判斷 folded_at，避免快照／重算交易中的讀取與 fold 更新交錯。此方案不先鎖 holder，避免與既有 holder → ledger 順序相反；鎖競爭或 deadlock 仍須由交易重試處理。

### 影響與驗證

- 只修改新 migration、registry 與本決策紀錄；032 保持原狀。registry 多保存一份 payload，增加儲存成本以換取 archive 邊界的精確驗證。
- 暫存目錄 PGlite harness 在 032 上確認 immutable regression 失敗；033 上 12 個完整生命週期案例通過：live 不可變、fold reset、default-only 舊月、archive 不可變、偽造插入拒絕、archive 冪等、late arrival、混合 fold 月份、未來月份／cutoff 邊界、detach 後子表 trigger、重跑與計數、holder cascade。
- Supabase MCP apply_migration（033_harden_pass_event_archive）回傳 success:true 後才登記。遠端驗證 live=71、archived=0、identities=71、incomplete_identities=0、parent_guards=4，未移動或刪除既有事件。
- PGlite 無法驗證多連線鎖等待時序；此項仍是驗證限制。未執行 production 封存工作或發布應用程式。
