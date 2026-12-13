# 掃描器（Scanner）獨立模組：從計畫到真機可用

## Metadata

- **日期**：2026-12-13
- **作者**：SAOME 開發者（Cursor agent session）
- **commit hash**：
  - `e12e54b` feat(scanner): add standalone scanner module with camera scan, manual lookup, and card operations
  - `99e7d1b` fix(scanner): fill manual input with scanned serial before lookup
  - `1e72f71` fix(scanner): decode at native width with scan-frame ROI crop
  - 本 DEV LOG：`docs(feedback)` commit 隨附
- **規則 / skill 觸發**：Rule 000（模組化設計）、Rule 003（TDD）、Rule 006（完工驗證）、Rule 011（開發紀錄）、Rule 016（config 多表面同步）、Rule 019（schema contract drift）、Rule 024（RN future-proof / Hook Split）、Rule 025（L2 元件 checklist）、Rule 027/032（sql.json）、Rule 035（migration apply pipeline）、Rule 036（Worker CORS）、Rule 037（MCP 工具呼叫）、Rule 038（context budget）、Rule 039（PowerShell-free authoring）、Rule 040（檔案寫入工具優先序）、`saome-dev-logging`

## 症狀 / 目標

> 租戶需要一個店員用的「掃描器」入口：掃 wallet pass → 查客戶 → 依卡種顯示卡片資訊 → 執行結帳 / 來訪 / 蓋章 / 補點等操作，且不新增一套帳本。

- 環境：apps/frontend（店面 UI）、apps/backend（Worker + Hyperdrive）、packages/shared
- 觸發條件：店員在 dashboard 任一入口開啟掃描器
- 觀察到的問題（實作前）：
  - 沒有掃描器頁面、沒有後端 lookup / operation API
  - 卡片 runtime 值只有 CardBuilder 端可用，沒有「以 serial 查 holder + template + snapshot」的路徑
  - 沒有 mobile 快速入口（drawer 第一項是儀表板）
- 預期 vs 實際：
  - 預期：三個入口（nav 第一項 / mobile 中央 FAB / 工具選單）、掃描優先版面、依卡種操作區
  - 實際：以上全部從零建置

## 探針 / 重現

- 真機探針：iPhone 12 Safari → 開啟掃描器 → 鏡頭彈窗 → 掃 QR / PDF417
  - 第一次實測（1280px 解碼上限、整幀解碼）→ 細條碼與 PDF417 掃不到（低畫素裝置更差）
  - 修正後實測（1920px、ROI 裁切、continuous focus）→ 掃描成功，serial 回填、自動 lookup、zxing-wasm fallback 全部正常
- 測試探針：
  - `npm test --workspace=apps/backend -- scanner` → 2 files / 4 tests passed（tenant 隔離、conformance）
  - `npm test --workspace=packages/shared -- scannerActions` → 8 tests passed（每卡種 delta、24h 邊界、不足回滾）
  - `npm test --workspace=apps/frontend -- ScannerWorkspace TenantToolbar DashboardShell` → 4 files / 23 tests passed（三入口、FAB 顯示/隱藏、掃描回填 + lookup、ROI 換算）
  - `npm run verify:i18n --workspace=apps/frontend` → 無 raw key
  - build 後 localhost grep（Rule 017）→ 無 localhost 殘留

## 根因 / 架構決定

> 掃描器不需要新帳本：所有操作都能映射成既有 `metric_delta` 事件，經 `applyPassEvent` 寫入。

- runtime 值本來就是 append-only ledger（`pass_events` → `reducePassValues` fold → snapshot），掃描器只是新的「寫入意圖」來源，不是新的計算模型。
- 決策紀錄：`runs/decisions/2026-12-10-pass-scanner-event-semantics.md`（Q1-Q6）
  - Q1：操作 = 一到多個 `metric_delta` + operation `reason`；不擴寬 `event_type` CHECK → 零 migration
  - Q2：來訪 rolling 24h 去重（同 pass），純來訪 / 來訪+消費 / 純消費都算同一次；邊界為 24h00m 可再計、23h59m 不計
  - Q3：前端每筆操作一個 UUID，多 delta 衍生 `${key}#0..#n` 子鍵；DB UNIQUE 防網路重送雙寫
  - Q4：退款 = 負 delta；reducer 拒絕負值 → 超額退款整筆回滾，不 clamp
  - Q5：賺點率由發行租戶 template 決定，店員只填金額；會員卡折扣由店員手輸入 %
  - Q6：每個 delta 各自一個 `applyPassEvent` 交易；PATCH 在 commit 之後（既有邊界）
- 為什麼之前測試沒抓到：沒有「以 serial 查 holder」的路徑，也沒有真機鏡頭測試；只有 mock。

## 修法 / 實作摘要

### 1. Shared 契約（`packages/shared`）

- `schemas/scanner.ts`：lookup / operation 請求回應 zod 契約（Rule 019 第一層）
- `logic/scannerActions.ts`：純函式
  - `computeScannerDeltas({cardType, templateSettings, input, snapshot, lastVisitAt, now})` → delta 列表 + preview
  - `isVisitCounted(lastVisitAt, now)`：24h rolling window
  - `summarizeEarnKind(...)`：earningMode / tier 摘要給前端預覽
- `logic/scannerActions.test.ts`：每卡種 conformance（template 賺點率、會員折扣手輸入、24h 只跳 visitCount、不足回滾）
- barrel：`schemas/index.ts`、`logic/index.ts` 匯出

### 2. Backend（`apps/backend/src/modules/scanner/`）

- `schemas/request.ts`：mirror shared（Rule 019 第二層）+ `schema-conformance.test.ts`
- `db/lookup.ts`：`findHolderBySerialTenantScoped(sql, serial, tenantId)` — `pass_holders` join `templates` 且 `t.tenant_id = ${tenantId}`（tenant scope 強制）
- `services/scannerService.ts`
  - `lookupBySerial(...)`：holder + template + snapshot + 賺點規則摘要 + 背面欄位
  - `applyOperation(...)`：zod 驗證 → `computeScannerDeltas` 重算（不信任前端）→ 依序 `applyPassEvent`（`sql.json()`，Rule 027/032）
  - `lastVisitAtFromEvents(...)`：append-only 重播出最近一次 `visitCount +1` 時間
- `routes/lookup.ts`、`routes/operation.ts`：`requireAuth` + tenant isolation
- `index.ts` 子 app；`apps/backend/src/index.ts` mount `/api/scanner`
- 測試：tenant 隔離、冪等原因不雙寫、不足回滾、23h59m 跳過 / 24h00m 計次、template 重算
- Migration：**零**（階段 2-5 確認；`pass_events` CHECK 不變，contract test 釘住）

### 3. 三入口（frontend）

- `App.tsx` `navItems`：掃描器排第一、儀表板並列保留；`<Route path="scanner" element={<ScannerPage />} />` 於既有 tenant AuthGuard 下
- `TenantToolbar.tsx` `TOOLS`：`{ id: 'scanner', ... }` 第一項（desktop toolbar + mobile 側欄共用）
- `DashboardShell.tsx`：mobile 中央 FAB `fixed bottom-[calc(env(safe-area-inset-bottom)+16px)] left-1/2 -translate-x-1/2 z-40 lg:hidden`，在 `/app/dashboard/scanner` 與 `/admin` 隱藏

### 4. 掃描器頁 UIUX（`ScannerWorkspace/`）

- i18n：`scanner` namespace（zh-TW 全中文 / en），`i18n/index.ts` + `test/i18n.ts` 同步；入口文案進 `dashboard` namespace
- 主組件：握 `manual` state、`handleScannedSerial`、lookup / operation hooks
- `CameraScanModal/`
  - `useBarcodeScanner.ts` 主檔；`useBarcodeScanner.web.ts`（getUserMedia + `BarcodeDetector` 優先、`barcode-detector`/zxing-wasm 延遲載入 fallback）；`useBarcodeScanner.native.ts`（throw stub，Rule 024）
  - 解析度 720p/1080p/最高、前後鏡頭、torch、權限拒絕 / 無鏡頭錯誤卡
- 客戶資訊 / 卡片資訊（依 `cardType` 分派）/ 最近交易 / 手動 serial fallback（常設入口）

### 5. 操作區

- `OperationPanel`：依卡種動態按鈕，未掃描 disabled
- Bottom Sheet 確認：金額 stepper、會員折扣 %、來訪 24h 提示、補點必填原因
- 送出防護：`idempotencyKey`（`crypto.randomUUID()`，`ScannerWorkspace.hooks.ts:50`）、送出即 disable、成功 toast + 數字更新、失敗 banner 保留輸入

### 6. 真機後的修正

- `99e7d1b`：掃描成功先 `setManual(serial)` 再 `lookup`（`ScannerWorkspace.tsx:126-127`），查不到時輸入框保留供修正
- `1e72f71`：
  - 解碼上限 1280 → `MAX_DECODE_WIDTH = 1920`（用原生 `videoWidth`）
  - ROI 裁切：`ROI_BY_MODE`（qr 約 86%×82%、pdf417 約 88%×40%）+ `computeRoiCrop()` 換算 pixel 裁切區
  - 解碼中的 in-flight guard（避免慢解碼堆疊 frame）
  - `advanced: [{ focusMode: 'continuous' }]`（不支援則忽略）
  - 預設解析度 1920；`ScannerOptions` 新增 `roi?`
  - 新增 `useBarcodeScanner.web.test.ts`（4 tests：clamp / ROI 裁切）

## 衍生

- 真機（iPhone 12 Safari）已驗證 QR / PDF417 可掃，zxing-wasm fallback 正常；Android 原生 `BarcodeDetector` 路徑尚待真機 hand-check。
- 第二波（未排程）：拍照掃描（`ImageCapture.takePhoto`）、點按對焦、數位變焦、8 秒未掃到引導。
- 第三波（未排程）：zxing-wasm 前處理（灰階 / 對比拉伸 / `TRY_HARDER`）。
- `coupon_card` 沒有核銷 count metric，v1 不提供兌換操作（決策紀錄已註明）。
- `Passcreator/` 參考資料已加入 `.gitignore`（不上傳 GitHub）。
- CI `context` job 失敗屬既有檔案的 context budget debt，與本模組無關。

## 自問

- 下次怎麼不犯？鏡頭類功能不能只靠 jsdom mock 宣告完成；第一波就要在低畫素 / 真機上驗證，且解碼管線的「畫素損失」要當成第一嫌疑。
- 哪條 rule 該補？Rule 024 Hook Split 可補「web-only 解碼參數（width / ROI / focus）以 platform binding 為單位」。
- 哪個 test 該加？`CameraScanModal` 層級整合測試（mock `videoWidth=2592` 斷言解碼寬 ≤1920 且 ROI 正確）目前分散在 `.web.test.ts`，可再補一條端到端 decode→lookup 鏈。

---

> 撰寫者：SAOME 開發者 ｜ 時間：2026-12-13
