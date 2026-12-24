# SyncPenny 雲端發票同步（Apps Script）設定

金鑰不放在前端、不進 repo，只放在 Apps Script 的指令碼屬性裡。

## 一次性設定

1. 開啟 SyncPenny 帳本 Google Sheet → 擴充功能 → Apps Script。
   （若因多帳號登入打不開，改到 https://script.google.com 新增獨立專案，
   並在指令碼屬性多加 `SPREADSHEET_ID` = 帳本試算表 ID，其餘步驟相同。）
2. 把 `Code.gs` 全部內容貼進編輯器（取代預設的 `myFunction`），存檔。
3. 左側「專案設定」（齒輪）→「指令碼屬性」→ 新增兩個屬性：
   - `INVOICE_MCP_KEY`：發票存摺 App 產生的 `inv_` 開頭金鑰
   - `TRIGGER_TOKEN`：自訂一組觸發密鑰（隨意一串字，SyncPenny 設定頁要填同一組）
4. 右上「部署」→「新增部署作業」→ 類型選「網頁應用程式」：
   - 執行身分：**我**
   - 誰可以存取：**所有人**
   - 部署後複製 **網頁應用程式 URL**（`https://script.google.com/macros/s/.../exec`）
5. 回到 SyncPenny → 設定 → 雲端發票同步：貼上 Web App URL 與觸發密鑰，儲存。

## 之後換金鑰（180 天到期）

在發票存摺 App 建立新金鑰後，直接在 SyncPenny 設定頁「更新發票金鑰」貼上即可，
不用再進 Apps Script 後台（程式會透過觸發密鑰驗證後更新指令碼屬性）。

## 運作方式

- 進入 SyncPenny 服務時（已設定 URL 與密鑰、且距上次同步超過 1 小時）自動觸發撈取；
  設定頁也可手動「立即同步」。
- Apps Script 撈本年度全部期別發票，寫入 `CloudInvoices` 分頁，分類固定
  「載具匯入」(CAT-EXP-8DXL-64)，狀態預設「未入帳」；依發票號碼去重並保留既有
  入帳狀態；非本年度紀錄在每次寫入時清理。
- 明細列表會顯示未入帳雲端發票；點擊編輯、把分類改為非「載具匯入」並儲存後，
  寫入 Transactions 交易表，CloudInvoices 狀態切換為「已入帳」。
