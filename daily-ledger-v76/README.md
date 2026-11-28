# 日常帳本 v76 專案快照

這是日常帳本最新版原始專案，放在此資料夾以保留 SmartBook 原有內容。

## 部署方式

本專案使用 Cloudflare Worker + D1 資料庫。GitHub Pages 不支援登入與資料 API，因此透過本倉庫的 GitHub Actions 部署到 Cloudflare。

1. 在 Cloudflare 建立 D1 資料庫，名稱請設為 `daily-ledger-v76-db`。
2. 到 GitHub 儲存庫 Settings → Secrets and variables → Actions，新增下列 Repository secrets：
   - `CLOUDFLARE_API_TOKEN`：Cloudflare API Token（需要 Workers 部署與 D1 修改權限，限制在此帳戶）。
   - `CLOUDFLARE_ACCOUNT_ID`：Cloudflare 帳戶 ID。
   - `CLOUDFLARE_D1_DATABASE_ID`：剛建立的 D1 Database ID。
3. 開啟 Actions → Deploy Daily Ledger v76 to Cloudflare → Run workflow。

部署流程會先建立資料表，再發布 Worker；網址會顯示在 Actions 執行紀錄中。之後更新 `daily-ledger-v76/` 內的檔案也會自動重新部署。

## 專案檔案

- `public/ledger.html`：頁面結構
- `public/css/style.css`：畫面樣式
- `public/js/app.js`：記帳、帳戶與報表互動
- `server/worker.js`：後端 API
- `drizzle/`：資料庫結構更新
- `scripts/build.mjs`：打包前端與 Worker
- `wrangler.jsonc`：Cloudflare Worker 與 D1 設定範本

## 資料與設定提醒

此部署會建立獨立的 Cloudflare Worker 與空白 D1 資料庫，舊網站的帳號或記帳資料不會自動搬過來。API Token 只存於 GitHub Secrets，不要貼在程式碼、Issues 或聊天中。免費方案有每日使用上限，超出上限時資料庫請求會暫停至額度重置；付費方案則依使用量計費。

`.openai/hosting.json` 的專案 ID 已替換成佔位字串，避免公開內部專案識別資料；Cloudflare 部署不使用該 ID。
