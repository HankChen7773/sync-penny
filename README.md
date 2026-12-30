# SyncPenny

個人記帳 PWA。不自架後端，資料存在使用者自己的 Google Sheet；雲端發票透過使用者自己的 Google Apps Script 中繼，呼叫發票存摺 MCP 撈取載具發票。

- 前端：React 19 + TypeScript + Vite，部署於 GitHub Pages
- 資料庫：Google Sheet（Transactions / Accounts / Categories / Recurring / Summary / CloudInvoices / AppConfig）
- 發票中繼：`apps-script/Code.gs`（部署在使用者自己的 Apps Script 專案）

## 基本使用

1. 開啟 App，以 Google 帳號登入授權。
2. 首次登入會自動建立「SyncPenny 帳本」試算表（或綁定既有試算表 ID，改名、同名多份不受影響）。
3. 開始記帳。帳戶分實體與虛擬兩種，完全獨立、無從屬關係；每筆交易同時帶實體標籤與可選的虛擬標籤，淨資產只算實體帳戶。

## 雲端發票完整設定步驟

前提：已有發票存摺 App 的 MCP 金鑰。

1. 到 [script.google.com](https://script.google.com) 建立新的 Apps Script 專案，把本 repo 的 `apps-script/Code.gs` 全文貼上，取代預設內容。
2. 專案設定 → 指令碼屬性，新增兩項：
   - `SPREADSHEET_ID`：你的 SyncPenny 帳本試算表 ID（試算表網址 `/d/` 與 `/edit` 之間那串）。
   - `TRIGGER_TOKEN`：自己想一串長隨機字元當初始同步密鑰，先記下來。**全新安裝必須手建這把初始密鑰**，前端無法在無密鑰狀態下啟用。
3. 部署 → 新增部署作業 → 類型選「網頁應用程式」，執行身分選「我」，存取權選「任何人」。部署後複製 Web App URL（結尾是 `/exec`）。
4. 回到 SyncPenny 設定頁 → 雲端發票同步 → 管理，把 Web App URL 貼上；同步密鑰欄位輸入步驟 2 的 `TRIGGER_TOKEN`。
5. 管理密鑰按產生 icon，把顯示的密鑰存到密碼管理器保管。管理密鑰不存裝置，遺失只能進 Apps Script 後台手動重置指令碼屬性。
6. 同步密鑰也按產生 icon，再按「儲存」完成首次啟用：程式會用初始密鑰授權寫入管理密鑰，再換上新的同步密鑰，步驟 2 的初始密鑰同時失效。
7. 發票金鑰欄位貼上發票存摺 MCP 金鑰，輸入管理密鑰後按「儲存」。
8. 按同步 icon 測試，成功後設定完成。

已有舊設定者不用重做步驟 1–4：把新版 `Code.gs` 貼上重新部署後，從步驟 5 完成首次啟用即可。

### 密鑰模型

- **同步密鑰**：只能觸發發票同步，存在裝置本機自動使用。外洩也換不了任何金鑰。
- **管理密鑰**：換發票金鑰、換同步密鑰、換管理密鑰都要它授權。不存裝置，由使用者保管，操作當下輸入。
- **發票金鑰（MCP key）**：只存在 Apps Script 指令碼屬性，不進試算表、不存裝置。
- Web App URL 與金鑰設定狀態時間存在試算表 AppConfig 分頁；清除本機快取後 URL 自動讀回，只需重輸同步密鑰。

### 同步行為

- 開啟 App、帳本 pull 完成後自動同步一次（1 小時節流）；或在設定頁手動按同步 icon（不受節流）。
- 撈取範圍為觸發日往前 100 天。
- 發票保留規則：本年度全保留；前一年度與前前年度只保留未入帳；再往前無條件清除。
- 未入帳發票會混入明細列表，改分類儲存後寫入交易表並切為已入帳。

## 開發

```bash
npm install
npm run dev      # 本機開發
npm run build    # 型別檢查 + 打包
```

部署：push 到 `main` 後，手動觸發 GitHub Actions 的 `deploy.yml` workflow（workflow_dispatch），產出發布到 GitHub Pages。
