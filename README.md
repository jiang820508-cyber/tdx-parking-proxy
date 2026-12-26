# TDX 路邊停車 Proxy 部署說明

用途：後端保管 TDX 金鑰，App 只呼叫這個 proxy，不接觸 Secret。

## 環境變數（在部署主機後台填，不要寫進程式碼）
- TDX_CLIENT_ID
- TDX_CLIENT_SECRET

## Render 部署步驟
1. 把本資料夾推到 GitHub repo（server.js、package.json、README.md）。
2. Render → New → Web Service → 連接該 repo。
3. Build Command 留空或 `npm install`；Start Command 填 `npm start`。
4. Environment 頁新增 TDX_CLIENT_ID、TDX_CLIENT_SECRET，值從 TDX 金鑰頁「管理」複製。
5. Deploy 完成後測試：`https://你的網址/health` 應回 `{"ok":true,"configured":true}`。
6. 查縣市：`https://你的網址/city/Taipei`（Taipei、NewTaipei、Taoyuan、Taichung、Tainan、Kaohsiung 等）。

## 注意
- 免費額度保護：proxy 快取 5 分鐘，選縣市才抓。
- Secret 只放環境變數，不要 commit 到 GitHub。
