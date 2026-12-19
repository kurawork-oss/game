#!/bin/bash
# 最新版への自動更新（Mac 用。start-mac.command から呼ばれます）
# GitHub の main の最新版をダウンロードし、プログラムだけを入れ替えます。
# data/（進行状況・COIN・編集した内容）はそのまま残ります。media/ は同梱の動画など（無いもの・変わったもの）だけ入れ、
# アップロードした映像・画像はそのまま残ります。
REPO="kurawork-oss/game"
BRANCH="main"
cd "$(dirname "$0")/.." || exit 0
[ -n "$LIVANT_NO_UPDATE" ] && exit 0

if [ -d .git ]; then
  echo "最新版を確認しています（git）…"
  git pull --ff-only || echo "（更新できませんでした。今の版で起動します）"
  exit 0
fi

latest=$(curl -fsS --max-time 8 -H "Accept: application/vnd.github.sha" "https://api.github.com/repos/$REPO/commits/$BRANCH" 2>/dev/null)
if ! printf '%s' "$latest" | grep -Eq '^[0-9a-f]{40}$'; then
  echo "（更新の確認をスキップしました：インターネットにつながっていません。今の版で起動します）"
  exit 0
fi
if [ "$latest" = "$(cat .version 2>/dev/null)" ]; then
  echo "最新版です（${latest:0:7}）"
  exit 0
fi

echo "新しい版をダウンロードしています…（ストーリー動画も入っているため、数分かかることがあります）"
tmp=$(mktemp -d) || exit 0
trap 'rm -rf "$tmp"' EXIT
if ! curl -fSL --progress-bar --max-time 900 "https://codeload.github.com/$REPO/zip/refs/heads/$BRANCH" -o "$tmp/update.zip" || ! unzip -q "$tmp/update.zip" -d "$tmp/x"; then
  echo "（ダウンロードに失敗しました。今の版で起動します）"
  exit 0
fi
src=$(find "$tmp/x" -mindepth 1 -maxdepth 1 -type d | head -n 1)
if [ -z "$src" ] || [ ! -f "$src/server.js" ]; then
  echo "（ダウンロードした中身が正しくありません。今の版で起動します）"
  exit 0
fi

before=$(cksum package-lock.json 2>/dev/null)
# 1 ファイルずつ「別名で書いてから置き換え」。動いている起動スクリプトも安全に入れ替わる
(cd "$src" && find . -type f ! -path './data/*' ! -path './node_modules/*' ! -path './bin/*') | while IFS= read -r f; do
  f=${f#./}
  # media/ の同梱ファイル（ストーリー動画など）は、無いときと中身（サイズ）が変わったときだけ入れる
  case "$f" in
    media/*) [ -f "$f" ] && [ "$(wc -c < "$f" | tr -d ' ')" = "$(wc -c < "$src/$f" | tr -d ' ')" ] && continue ;;
  esac
  mkdir -p "$(dirname "$f")"
  cp -p "$src/$f" "$f.updating" && mv -f "$f.updating" "$f"
done
chmod +x start-mac.command tools/update.sh 2>/dev/null
printf '%s' "$latest" > .version
# 使う部品（package-lock.json）が変わったときだけ入れ直す
[ "$before" != "$(cksum package-lock.json 2>/dev/null)" ] && rm -f node_modules/.livant-installed
echo "✅ 最新版に更新しました（${latest:0:7}）"
