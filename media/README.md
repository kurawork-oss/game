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
