# 扣章後 strip 圖停在 0 章：cache-bust token 只用 byteHash

## Metadata

- **日期**：2026-12-14
- **作者**：SAOME 開發者（Cursor agent session）
- **commit hash**：`4520ce2`（local = remote main）
- **規則 / skill 觸發**：Rule 000（第三方 API 包裝 / 服務層）、Rule 001（Decision Log）、Rule 003（TDD）、Rule 006（完工驗證）、Rule 011（開發紀錄）、Rule 017（deploy 後 curl 矩陣）、Rule 038（context budget）、Rule 039（PowerShell-free authoring）、Rule 040（檔案寫入工具優先序）、`saome-dev-logging`、`saome-github-deploy`

## 症狀

> 同一張 pass：手動加章到 3/10 顯示 3 個蓋章，但扣章到 2/10、1/10 時 strip 圖變成 0 蓋章 10 未蓋章。

- 環境：production（Passcreator + Apple Wallet）
- 觸發條件：掃描器對 stamp card 做 `unstamp` 操作
- 觀察到的錯誤：
  - 文字欄位 `Total Stamps` 每次都正確（3/10 → 2/10 → 1/10）
  - strip 圖：3/10 正確，2/10 與 1/10 都回到 0 章
- 預期 vs 實際：
  - 預期 `?v=` URL 對應的圖片等於當前章數
  - 實際 2/10、1/10 的 URL 對應到舊的 0 章 bytes（Passcreator 端快取）

## 探針 / 重現

全部為 read-only 探針。

### 1. DB 的 stamp image rows（template `7d472cfa-7f92-4726-b1a8-bd12feab4e7f`）

```sql
SELECT fill_count, status, byte_hash, byte_length, uploaded_at
FROM template_stamp_card_images WHERE template_id = '7d472cfa-...';
```

```text
fill_count=0 uploaded  hash=ec588dd5...  2145383 2026-12-12 21:19:13Z
fill_count=1 uploaded  hash=0312413f...  2104874 2026-12-13 20:02:47Z
fill_count=2 uploaded  hash=0ebc5fa6...  2053583 2026-12-13 20:01:05Z
fill_count=3 uploaded  hash=530b9b42...  1989893 2026-12-13 20:00:44Z
（另有 5 筆 fill_count=0 pending 審計殘留）
```

### 2. 公開 proxy 的 bytes 與 DB hash 一致

```text
GET /api/pass-templates/{tid}/stamp-image/0 → sha256 ec588dd5... (match)
GET .../1 → 0312413f... (match)
GET .../2 → 0ebc5fa6... (match)
GET .../3 → 530b9b42... (match)
```

用 pngjs 逐格比對與 stamp-0 的差異（5 欄 × 2 列）：

```text
n=1  3011,0,0,0,0,0,0,0,0,0        → 1 格蓋章
n=2  3011,3010,0,...               → 2 格蓋章
n=3  3011,3010,3017,0,...          → 3 格蓋章
```

→ **R2 的圖本身是正確的**，問題不在組圖或上傳。

### 3. Passcreator 端實際保存的 strip

用 `.dev.vars` 的 `PASSCREATOR_API_KEY` 讀 `GET /api/v3/pass/d09770f9-5660-4193-b621-dc79e2563aea`：

```text
Total Stamps        = 1/10        （文字正確）
images.background   = https://app.passcreator.com/assets/fe20890a.../background.png
modifiedOn          = 2026-12-14 04:02:48   （最後一次 PATCH = 扣章到 1/10）
```

把 Passcreator 保存的 background 下載下來，與 4 張 stamp 圖逐像素比對：

```text
vs stamp-0  diff pixels 0          ← 完全相同
vs stamp-1  diff pixels 48147
vs stamp-2  diff pixels 96309
vs stamp-3  diff pixels 144578
```

### 4. URL 本身

`applyPassBackground` 送給 Passcreator 的 URL 是：

```text
{r2Public}/api/pass-templates/{tid}/stamp-image/{fillCount}?v={byteHash.slice(0,12)}
```

對 1 章與 2 章，`?v=0312413f97bd` / `?v=0ebc5fa66940` 在這個 bug 被發現前就已經存在，而且當時 proxy 永遠回 stamp-0。

## 根因

> cache-bust token 只由「圖片內容」決定，所以同一個 URL 一旦快取到錯誤 bytes，就永遠不會再更新。

- `byteHash` 是 PNG bytes 的 SHA-256：同一張圖重傳 → hash 不變 → URL 完全不變。
- 1 章與 2 章的 URL 在 proxy 修復（同日稍早，`fill_count` 改由 URL 讀取）**之前**就被 Passcreator 抓過一次，當時 proxy 回的是 stamp-0 的 bytes。
- 之後 Passcreator 看到相同 URL → 不重抓 → 永久停在 0 章。
- 3 章正常，是因為那個 URL 從未被抓過，第一次抓就拿到正確 bytes。
- `getTemplateStampImage` 回應 `Cache-Control: public, max-age=31536000, immutable`，把任何一次錯誤快取放大到所有中間層（這是 v18 feedback 留的 follow-up #2）。
- 為什麼測試沒抓到：單元測試都 mock `findUploadedStampImage` 與 `updatePassBackground`，只看 function 被呼叫，沒有覆蓋「同 hash 兩次設定 → URL 應該不同」這個不變量；Passcreator 的快取行為也不在單元測試範圍。

## 修法

- [apps/backend/src/modules/scanner/services/scannerService.ts](apps/backend/src/modules/scanner/services/scannerService.ts) `applyPassBackground`
  - token 改為 `${byteHash.slice(0,12)}-${Date.now()}-${stampVersionSeq++}`
  - hash 前綴保留，方便人眼對照 DB row
  - timestamp 保證每次設定都不同；counter 處理同毫秒內連續呼叫（否則 `Date.now()` 重複會重現同一個 bug）
- [apps/backend/src/modules/pass-templates/routes/getTemplateStampImage.ts](apps/backend/src/modules/pass-templates/routes/getTemplateStampImage.ts)
  - `Cache-Control` 由一年 immutable 改為 `public, max-age=300`（URL 已經每次換，長 TTL 沒有收益；短 TTL 讓殘留錯誤快取自癒）
- 測試
  - [scannerService.test.ts](apps/backend/src/modules/scanner/tests/scannerService.test.ts)：同一個 `byteHash` 連續設定兩次，URL 必須不同；URL 必含 `/stamp-image/3?v=abcdef123456-<ts>-<seq>`
  - [getTemplateStampImage.test.ts](apps/backend/src/modules/pass-templates/tests/getTemplateStampImage.test.ts)：header 期望值同步

驗證：

```text
typecheck: exit 0
lint:      exit 0（僅既有 warning）
test:      2101/2101 passed, 156 files
deploy:    saome-backend c4addf01-660e-4539-94f4-c205c54446f6
post-deploy curl:
  OPTIONS /api/auth/login → 204 + ACAO
  POST    /api/auth/login → 401 + ACAO
  POST evil origin        → 400, 無 ACAO
  stamp-image/1           → Cache-Control: public, max-age=300
```

## 衍生

- 這個 bug 是「URL 穩定、內容動態」fingerprint 家族的延續（v17 瀏覽器 cache、v18 Passcreator/edge cache），本次是**per-pass 覆寫**路徑上的同型問題。
- `4520ce2` 同時帶進了前一個 session 尚未 commit 的掃描器集章卡工作（Decision Log、per-pass strip、checkout 阻擋原因等），不只本次兩檔。commit body 只描述本次修正，歷史讀者請以 `runs/decisions/2026-12-14-scanner-per-pass-strip.md` 補足上下文。
- 模板層 `passTemplateMapping.ts` 的 `?v=<hash>` 維持原樣：模板只在 publish 時推送，且 `stamp-0` 從未被錯誤快取。
- `background` proxy 的 immutable header（v17 follow-up）同類問題，本次未動。
- 5 筆 `fill_count=0` 的 `pending` row 只是審計殘留，不影響功能。

## 自問

- 下次怎麼不犯？
  - 任何 cache-bust token 都必須「每次寫入唯一」，不能只由內容決定；只要 URL 可能被第三方快取，內容 hash 就不是 version。
  - 對第三方 API 的 setting，read-back 必須比對「實際生效的值」，不能只看 PATCH 回 200。
- 哪條 rule 該補？
  - Rule 000 Part C（第三方 service 包裝）：cache-bust token 的設計原則可以補一條 invariant。
- 哪個 test 該加？
  - 已加：同 byteHash 兩次 → URL 不同。未來可加：Passcreator read-back 的 integration/smoke test（需 API key，屬 P1）。
