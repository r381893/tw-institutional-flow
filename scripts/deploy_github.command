#!/bin/zsh
set -euo pipefail

PROJECT_DIR="/Users/yangjack/.gemini/antigravity/scratch/tw_institutional_flow"
GH_BIN="/opt/homebrew/bin/gh"
REPO_NAME="tw-institutional-flow"

cd "$PROJECT_DIR"

echo "=========================================="
echo "  台股三大法人四象限圖 — GitHub 雲端部署工具"
echo "=========================================="

if ! "$GH_BIN" auth status >/dev/null 2>&1; then
  echo "步驟 1：請在即將開啟的瀏覽器登入 GitHub 並輸入畫面上顯示的 8 碼驗證碼..."
  "$GH_BIN" auth login --web -h github.com -p https
fi

USER_LOGIN="$("$GH_BIN" api user --jq .login)"
echo "已登入 GitHub 帳號：$USER_LOGIN"

if ! git remote get-url origin >/dev/null 2>&1; then
  echo "步驟 2：建立 GitHub 儲存庫 ${USER_LOGIN}/${REPO_NAME} 並上傳程式碼..."
  "$GH_BIN" repo create "$REPO_NAME" --public --source=. --remote=origin --push
else
  echo "步驟 2：推送最新版本至 GitHub..."
  git push -u origin main
fi

echo "步驟 3：啟用 GitHub Pages（由 GitHub Actions 自動發布）..."
"$GH_BIN" api -X POST "repos/${USER_LOGIN}/${REPO_NAME}/pages" -f build_type=workflow >/dev/null 2>&1 || \
"$GH_BIN" api -X PUT "repos/${USER_LOGIN}/${REPO_NAME}/pages" -f build_type=workflow >/dev/null 2>&1 || true

echo "步驟 4：觸發首次雲端網頁部署..."
"$GH_BIN" workflow run daily_update.yml >/dev/null 2>&1 || true

echo ""
echo "✅ 全部完成！約 1~2 分鐘後即可在手機或任何電腦開啟你的專屬看盤網址："
echo "👉 https://${USER_LOGIN}.github.io/${REPO_NAME}/"
echo ""
read -r "?按 Enter 鍵關閉視窗..."
