# 日常帳本 v76 專案快照

這是日常帳本目前最新版的原始專案，放在此資料夾以保留 SmartBook 原有檔案。

## 專案檔案

- `public/ledger.html`：頁面結構
- `public/css/style.css`：畫面樣式
- `public/js/app.js`：記帳、帳戶與報表互動
- `server/worker.js`：後端 API
- `drizzle/`：資料庫結構更新
- `scripts/build.mjs`、`wrangler.jsonc`：建置與部署設定

## 注意

此提交是 GitHub 上的原始碼備份，不會自動變成新的網站連結。登入和資料 API 需要原本的後端服務；GitHub Pages 只提供靜態檔案，不能直接執行這些 API。部署時請先將 `.openai/hosting.json` 裡的 `REPLACE_WITH_PROJECT_ID` 換成你自己的專案設定，並設定後端資料庫。
