# Decision：掃描器操作後同步 Passcreator（文字欄位 + per-pass strip 圖）

> 2026-12-14 — 掃描器集章卡操作區（後續）

## 背景

掃描器對集章卡執行「蓋章 / 確認收款 / 退款」後，SAOME 的帳本（`pass_events`）與 snapshot 都正確更新，但**實體 Wallet pass 完全不變**：

- `scannerService.ts::applyOperation` 呼叫 `applyPassEvent` 時沒有傳 `sync`，而 `applyPassEvent` 只有在 `sync` 存在時才會 PATCH Passcreator。註冊流程（`passRegistrationService.ts`）與容量刷新（`stampCapacityRefresh.ts`）都有傳，只有掃描器漏掉。
- strip 圖是**模板層級**：`passTemplateMapping.ts` 把 `images.background` 設成 `stamp-0.png` 的公開 proxy URL，所有持卡人共用同一張。Passcreator V3 另有 per-pass 的 `urlToBackground` 覆寫（`Passcreator/V3 end point/Pass/update-a-pass.md`），SAOME 從未在 pass 層使用。
- 使用者回報「模擬消費 R45 但累計消費仍是 0」。查詢該持卡人（`46730b8d-909e-400d-97e2-d15239c934dd`）的 `pass_events` 只有 `registered`、兩筆 `stampCount +1`、一筆 `visitCount +1`，**沒有任何 `spendAccumulated` 事件**。手動「蓋章」本來就不寫消費金額，只有「確認收款」(`stamp_checkout`) 才會；而付款按鈕在金額為 0、獎勵超額、刷卡未完成模擬付款時只回 `false`，畫面沒有任何說明。

## 選項與決定

### A. strip 圖更新的層級

- 選項 A1：每次蓋章重新 push **模板層級** strip 圖。
  缺點：`images.background` 是全模板共用，一位持卡人蓋章會改到同模板所有人的卡片。
- 選項 A2：**per-pass `urlToBackground` 覆寫**（採用）。
- 選項 A3：publish 時預先組出 0..15 全部 PNG，掃描時只換 URL。
  缺點：publish 變慢（mobile 4G 下 16 張組圖 + 16 個 PUT 容易 timeout；見 `2026-10-14-stamp-card-publish-composition.md` 對 Option C 的否決）。

**決定**：A2。模板層已有 `backgroundDifferentForEachPass: true`，per-pass 覆寫是 Passcreator 官方支援的路徑，且只影響單一持卡人。

### B. PNG 在那裡組

- 選項 B1：後端用 canvas 組圖。Cloudflare Workers 沒有 canvas。
- 選項 B2：**掃描器前端（tenant 裝置瀏覽器）組圖後上傳**（採用）。
  既有 `StampCardImageComposer` + `PUT /api/templates/:id/stamp-images/:fillCount` 通道已經完整，Publish 時的 `0.png` 走同一條路。

**決定**：B2。與既有架構一致，後端只負責存圖與設定 URL。

### C. 圖片更新失敗時的語意

- 選項 C1：圖片失敗就讓整個操作失敗並 rollback 帳本。
- 選項 C2：**帳本與文字欄位成功即算成功，圖片失敗只提示**（採用）。

**決定**：C2。帳本是事實來源，圖片是視覺呈現；把圖片失敗升級成交易失敗會讓店員重複蓋章。失敗會以非阻擋式提示告知，下一次操作會重試。

### D. per-pass 背景是否放進 `PasscreatorPassValues`

- 選項 D1：加進 `PasscreatorPassValues` 契約（`properties` 旁）。
- 選項 D2：**獨立函式 `updatePassBackground`**（採用）。

**決定**：D2。`PasscreatorPassValues` 在後端與 shared 各宣告一次並用 compile-time alias 對齊；背景圖不是模板綁定的 runtime property，塞進去會模糊契約語意並讓 read-back 驗證失敗（read-back 只比對 `genericProperties`）。

## 影響

| 受影響系統 | 影響 |
|---|---|
| `apps/backend/src/modules/scanner/services/scannerService.ts` | `applyOperation` 傳 `sync`（文字欄位）；新增 `applyPassBackground` |
| `apps/backend/src/modules/scanner/routes/` | 新增 `POST /operation/pass-background` |
| `apps/backend/src/shared/lib/passcreator/v3-pass.ts` | 新增 `updatePassBackground` |
| `packages/shared/schemas/scanner.ts` | lookup 回應補 `stampIconId`/`stampBackgroundUrl`；新增背景請求 schema |
| `packages/shared/logic/stampCard.ts` | 新增 `computeStampFillCount` |
| `apps/frontend/.../StampCardOperations/` | 新增 `useStampStripRefresh`；checkout 阻擋原因顯示 |
| `apps/frontend/src/i18n/locales/scanner.{en,zh-TW}.ts` | 新增圖片更新與阻擋原因字串 |

### 設計約束

1. `fillCount` 必須先有對應的已上傳 PNG，否則後端回 400（`scanner.error.stampImageMissing`），不設定一個 204 的空 URL。
2. `rows = 4` 時容量 20 大於 `STAMP_FILL_CAP = 15`；`computeStampFillCount` 會夾在 15，超過的格數無法在圖上呈現（已知限制）。
3. 文字欄位同步使用與註冊相同的 `formatPassValues`，避免建立與更新格式不一致。
4. `pass_identifier` 為 null 時（pass 尚未發行到 Passcreator）不同步，也不視為錯誤。

## 不在本次範圍

- 真正串接 Payfast。
- 後端組圖（Workers 沒有 canvas）。
- `stamp_checkout` 之外的消費金額寫入（手動蓋章不記消費，維持原語意）。
