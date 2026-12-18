#!/bin/bash
# LIVANT ZERO SYSTEM - ダブルクリックで起動（インターネット公開：モバイル回線で参加可）
# 起動のたびに最新版を確認し、新しい版があれば自動で入れ替えます（data/ と media/ はそのまま）。
cd "$(dirname "$0")" || exit 1
# 次回からダブルクリックで開けるように、ダウンロード時の「確認できない開発元」の印を外す
xattr -dr com.apple.quarantine . 2>/dev/null
if ! command -v node >/dev/null 2>&1; then
  echo "Node.js が入っていません。https://nodejs.org から LTS 版を入れてから、もう一度開いてください。"
  read -r -p "Enter で閉じます"
  exit 1
fi
bash tools/update.sh
if [ ! -f node_modules/.livant-installed ]; then
  echo "準備をしています（1〜2 分）…"
  npm install --omit=dev || { read -r -p "Enter で閉じます"; exit 1; }
  touch node_modules/.livant-installed
fi
(sleep 5; open "http://localhost:3000/admin"; open "http://localhost:3000/screen") &
npm run online
