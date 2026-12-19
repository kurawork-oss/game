# media フォルダ

動画・BGM・画像をここに置くと、会場画面で自動的に使われます（運営画面「映像・BGM」タブからのアップロードでも同じ場所に保存されます）。

初期タイムラインで参照しているファイル名：

| ファイル名 | 使用シーン |
|---|---|
| `bgm_lobby.mp3` | ログイン待機 |
| `opening.mp3` | システム起動（オープニング曲） |
| `V01.mp4` | VO1 緊急招集 |
| `V02.mp4` | ストーリー：次の任務へ（1分） |
| `V03.mp4` | ストーリー：秘密兵器（2分） |
| `V04.mp4` | 中間ストーリー（3分） |
| `V05.mp4` | 移行演出：研究所へ（1分） |
| `V06.mp4` | ストーリー：推理任務へ（2分） |
| `V07.mp4` | 真相公開 |
| `V08.mp4` | エンディング |
| `bgm_toy.mp3` / `bgm_kart.mp3` / `bgm_gadget.mp3` / `bgm_monster.mp3` / `bgm_detective.mp3` | 各ゲーム |
| `bgm_ranking.mp3` / `bgm_ending.mp3` | ランキング・エンディング |

ファイル名はタイムラインで自由に変更できます。未配置の動画は字幕カード（台詞）で代替表示されるので、動画がそろう前でもリハーサルできます。

## 標準 BGM（同梱）

BGM 9 曲（`bgm_lobby` `opening` `bgm_toy` `bgm_kart` `bgm_gadget` `bgm_monster` `bgm_detective` `bgm_ranking` `bgm_ending`）は、
オリジナル曲を `media-default/` に同梱しています。このフォルダ（`media/`）に**同じファイル名**の曲を置くか、運営画面からアップロードすると、そちらが優先されます。

同梱曲は `tools/bgm/make_bgm.py` ですべて合成したもので、外部の音源は使っていません（著作権・ライセンスの心配なし）。
作り直す場合は `npm run bgm`（Python 3 + numpy + ffmpeg が必要）。

## 標準イラスト（同梱）

次の画像もオリジナルで描いたものを `media-default/` に同梱しています（外部素材なし）。BGM と同じく、`media/` に同じファイル名で置くと差し替わります。

| ファイル名 | 使う場所 |
|---|---|
| `card_jetboots.svg` `card_warpdoor.svg` `card_cloak.svg` `card_shrinklight.svg` `card_timewatch.svg` `card_mic.svg` `card_robothand.svg` `card_goggles.svg` `card_drone.svg` `card_bubblegum.svg` | MISSION 03 秘密兵器カード 10 種（子供カード・選択肢の画像） |
| `toy_before.svg` / `toy_after.svg` | MISSION 01 間違い探しの「前」「後」（違い 5 か所は初期の正解位置と同じ） |

作り直す場合は `python3 tools/art/make_cards.py` と `python3 tools/art/make_toyroom.py`。

## Pixabay の素材（このフォルダにだけ置く）

キャラクターと証拠ファイルの画像は Pixabay の素材を使っています。Pixabay のライセンスでは素材を**そのままの形で再配布することが禁止**されているため、Git には入れず、このフォルダ（`media/`）にだけ置きます。
すべて [Pixabay Content License](https://pixabay.com/service/license-summary/)（無料・クレジット表記不要・商用利用可）で、各素材ページでライセンス表示を確認済みです（2026-12-19）。

| ファイル名 | 使う場所 | 素材 | 作者 | 出典 |
|---|---|---|---|---|
| `char_commander.png` | COMMANDER | 勲章をつけた将軍（顔〜胸で切り抜き） | Clker-Free-Vector-Images | https://pixabay.com/vectors/man-person-general-military-army-37498/ |
| `char_hayato.png` | AIハヤト | 手紙を持つ青いロボット | OpenClipart-Vectors | https://pixabay.com/vectors/letter-mail-non-human-beings-robot-1296624/ |
| `char_kuroko_k.png` | 黒子K | 忍者 | OpenClipart-Vectors | https://pixabay.com/vectors/ninja-comic-character-funny-asian-2024214/ |
| `char_kuroko_n.png` | 黒子N | 忍者 | CoxinhaFotos | https://pixabay.com/vectors/ninja-minimalist-hd-sword-katana-2108803/ |
| `ev_E-01.png` | E-01 緊急招集ログ | 赤い警告灯 | OpenClipart-Vectors | https://pixabay.com/vectors/revolving-light-warning-light-alarm-1293105/ |
| `ev_E-02.jpg` | E-02 保管庫写真 | 扉の奥の古い金庫（写真） | depaulus | https://pixabay.com/photos/closet-monastery-architecture-hdr-426388/ |
| `ev_E-03.png` | E-03 物品移動指示書 | チェックリストのクリップボード | OpenClipart-Vectors | https://pixabay.com/vectors/checklist-task-to-do-list-plan-1295319/ |
| `ev_E-04.png` | E-04 カート追跡記録 | 誰も乗っていないカート | OpenClipart-Vectors | https://pixabay.com/vectors/car-driving-fun-kart-racing-161385/ |
| `ev_E-05.png` | E-05 秘密兵器ラベル | 黄色い荷札 | OpenClipart-Vectors | https://pixabay.com/vectors/tag-label-yellow-price-tag-151102/ |
| `ev_E-06.png` | E-06 子供の目撃証言 | 吹き出し | OpenClipart-Vectors | https://pixabay.com/vectors/comments-bubbles-speech-balloon-150276/ |
| `ev_E-07.png` | E-07 時系列の矛盾 | 掛け時計 | OpenClipart-Vectors | https://pixabay.com/vectors/clock-analog-time-watch-147257/ |
| `ev_E-08.png` | E-08 FILE X 保管記録 | 書類フォルダ | OpenClipart-Vectors | https://pixabay.com/vectors/folder-directory-explorer-dossier-151584/ |

別の PC でサーバーを動かす場合は、このフォルダごとコピーしてください。
