# Decision：掃描器操作區依卡種分面板

## 背景

掃描器原本是單一 230 行的 `ScannerWorkspace.tsx`，所有卡種共用一個 `OPS` 按鈕清單。集章卡需要自己的商業邏輯（蓋章模式、獎勵折扣、付款模擬、退款、加章／扣章），若繼續塞進同一個檔案，會變成 god component，且其他卡種的操作會被集章邏輯污染。

## 選項與決定

- 選項 A：在同一個檔案內用 `if (cardType === 'stamp_card')` 分支。
  - 缺點：檔案持續膨脹，每加一種卡就重跑一次同樣的 if，測試無法獨立。
- 選項 B：每種卡一個資料夾，`OperationPanelHost` 只做分派。
  - 優點：Host 不含任何卡種邏輯；新增卡種 = 新增資料夾 + 一行分派；每個面板可獨立測試。
- **決定**：選項 B。`operationPanels/OperationPanelHost.tsx` 分派，`StampCardOperations/` 是第一個面板，其他卡種顯示 `ComingSoonOperations`。

同時決定：

1. **折扣與實收金額由 shared 計算**：`packages/shared/logic/stampReward.ts` 的 `computeStampRewardDiscount` 同時被前端預覽與後端 `scannerService` 使用，前端輸入永遠不被信任。
2. **百分比獎勵超過上限的金額存入 `stampBalance`**：`excessToBalance` 由 shared 回傳，後端寫成 `stampBalance` 的 metric delta，前端預覽同步顯示。
3. **同筆交易可用多次獎勵**：`rewardsToUse` 為整數，逐次套用在剩餘金額上。
4. **付款只是流程模擬**：`paymentSimulation.ts` 產生付款連結（ZAR 走 Payfast 沙盒、其他走通用模擬網址），由 `useQrCode` 轉成 QR；`paymentMethod` 不寫入帳本。刷卡必須按下「模擬付款成功」才能結帳。

## 影響

- `packages/shared/schemas/scanner.ts`：lookup 回應新增 `stampAccrualMode`、`stampReward`、`availableStampRewards`；請求新增 `rewardsToUse`、`paymentMethod`、`stampBalanceToReverse`、`rewardsToReverse`；操作種類新增 `stamp_checkout`、`unstamp`、`stamp_refund`。
- `packages/shared/logic/scannerActions.ts`：新增三種操作；既有種類行為不變。
- `apps/backend/src/modules/scanner/services/scannerService.ts`：lookup 填入新欄位；操作傳入新請求欄位。
- `apps/frontend/.../ScannerWorkspace/`：拆成 `CustomerCard/`、`CardInfo/`、`RecentActivity/`、`operationPanels/`；`ScannerWorkspace.tsx` 只做組裝。
- 不需要 DB migration：所有 delta 都使用既有 metric。
