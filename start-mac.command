#!/bin/bash
# LIVANT ZERO SYSTEM - ダブルクリックで起動（インターネット公開：モバイル回線で参加可）
cd "$(dirname "$0")" || exit 1
if ! command -v node >/dev/null 2>&1; then
  echo "Node.js が入っていません。https://nodejs.org から LTS 版を入れてから、もう一度開いてください。"
  read -r -p "Enter で閉じます"
  exit 1
fi
if [ ! -d node_modules ]; then
  echo "初回の準備をしています…"
  npm install --omit=dev || { read -r -p "Enter で閉じます"; exit 1; }
fi
(sleep 5; open "http://localhost:3000/admin"; open "http://localhost:3000/screen") &
npm run online
