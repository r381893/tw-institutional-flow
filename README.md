# 台股三大法人資金流向・四象限動態泡泡圖

追蹤臺灣證券交易所（TWSE）與證券櫃檯買賣中心（TPEx）每日三大法人（外資、投信、自營商）買賣超籌碼，依五大類、30 個熱門主題板塊加總計算資金流向與加速程度，並繪製近 15 個交易日象限軌跡泡泡圖。

> **免責聲明**：板塊為自建分類，僅供資金流向參考，不構成買賣建議。

---

## 快速啟動（本機網頁）

```bash
cd /Users/yangjack/.gemini/antigravity/scratch/tw_institutional_flow
python3 server.py --port 8765
```

啟動後於瀏覽器開啟：`http://127.0.0.1:8765`

---

## 每日收盤後自動更新

### 1. 本機 macOS `launchd` 自動排程（週一至週五 16:40 & 17:35）

安裝或重新載入排程：

```bash
zsh scripts/install_launchd.sh
```

- 排程設定於 `~/Library/LaunchAgents/com.twflow.daily-update.plist`
- 每個交易日 16:40 自動向證交所與櫃買中心抓取最新三大法人與收盤行情，並於 17:35 補檢一次（若當日已同步則 1 秒內自動跳過；遇國定假日無新交易日亦自動跳過）。
- 也可隨時手動執行增量更新：
  ```bash
  python3 scripts/update_data.py
  ```
  或直接點擊網頁右上角 **「↻ 立即更新」** 按鈕。

### 2. 部署至 GitHub Pages（免開機雲端自動更新）

專案已內建 `.github/workflows/daily_update.yml`：
1. 將本資料夾推送至 GitHub 儲存庫（`main` 分支）。
2. 於 GitHub Repo `Settings -> Pages -> Build and deployment` 選擇 **GitHub Actions**。
3. GitHub Actions 將於每個交易日 16:40 / 17:35（台灣時間）自動更新 `public/data/market_flow.json` 並重新發布靜態網頁。

---

## 自訂板塊與新增大類

編輯 `config/sectors.json`：
- **調整成分股或新增板塊**：修改 `sectors` 陣列後，不需重新下載歷史資料，直接從本機 SQLite 秒級重算匯出：
  ```bash
  python3 scripts/update_data.py --recompute-only
  ```
- **新增第 6、第 7 大類**：可在 `categories` 新增物件（可指定 `color`，或不指定由 `extra_palette` 自動配發固定新顏色），前端圖例與兩層選單將自動擴充一列。
- **檢查代號有效性**：
  ```bash
  python3 scripts/validate_sectors.py
  ```

---

## 指標定義

- **個股單日法人買賣超金額**＝`買賣超股數 × 當日成交均價`（若無成交均價則採當日收盤價）
- **板塊單日流向**＝板塊內代表成分股（5–15 檔）單日買賣超金額加總
- **X 軸（近 5 日淨買賣超金額）**＝第 `t-4 ~ t` 共 5 個交易日淨買賣超加總（右買超、左賣超）
- **Y 軸（資金加速程度）**＝近 5 日日均流向（`t-4 ~ t` 平均）減前一段 20 日日均流向（`t-24 ~ t-5` 平均）
- **泡泡面積**＝近 5 日淨買賣超金額絕對值 `|X|`
- **四象限與近 15 日軌跡分段色**：
  - 右上 **漲潮（紅）**：`X ≥ 0, Y ≥ 0`（買超＋買盤加速）
  - 左上 **止跌（黃）**：`X < 0, Y ≥ 0`（賣超＋賣壓收斂）
  - 右下 **降溫（藍）**：`X ≥ 0, Y < 0`（買超＋動能趨緩）
  - 左下 **退潮（綠）**：`X < 0, Y < 0`（賣超＋賣壓擴大）
