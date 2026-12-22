'use strict';
// =============================================================
// 初期コンテンツ（LIVANT イベント進行・ゲーム仕様書 準拠のたたき台）
// すべて運営画面から編集できる。ここはリセット時の初期値。
// ※ 本番の名簿は lib/data/roster.json（同梱）。ないときは仮名のサンプル。運営画面の「本番データ一式」でも読み込める。
// =============================================================

const fs = require('fs');
const path = require('path');

const opt = (...texts) => texts.map((text) => ({ text }));
const round2 = (n) => Math.round(n * 100) / 100;
const clone = (x) => JSON.parse(JSON.stringify(x));
// ゲームの問題データ（lib/data/。ChatGPT で作成した素材をそのまま置いている。差し替えはファイルを置き換えるだけ）
const data = (file) => JSON.parse(fs.readFileSync(path.join(__dirname, 'data', file), 'utf8').replace(/^\uFEFF/, ''));
// 本番の名簿（任意）：lib/data/roster.json（または環境変数 ROSTER_FILE）があれば、それを初期の参加者にする。
// { participants: [{ id: 'p01', teamId: 'tA'|'tB'|'tC', name, role: 'adult'|'child', competing, leader: true, photo: 'media のファイル名' }] }
function realRoster() {
  const file = process.env.ROSTER_FILE || path.join(__dirname, 'data', 'roster.json');
  let list;
  try { list = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')).participants; } catch (e) { return null; }
  if (!Array.isArray(list) || !list.length) return null;
  const teams = new Set(['tA', 'tB', 'tC']);
  const out = list.filter((r) => r && String(r.name || '').trim() && teams.has(String(r.teamId))).map((r, i) => ({
    id: String(r.id || 'p' + String(i + 1).padStart(2, '0')), teamId: String(r.teamId), name: String(r.name).trim().slice(0, 60),
    role: r.role === 'child' ? 'child' : 'adult', competing: r.competing !== false, leader: r.leader === true, photo: String(r.photo || ''),
    parent: r.role === 'child' ? String(r.parent || '').trim() : '', // 子供：一緒に参戦する大人の名前
  }));
  return out.length && new Set(out.map((r) => r.id)).size === out.length ? out : null;
}
const DIVISIONS = ['CR', 'Alliance', 'HR']; // 事業部（チームの「事業部」と問題の division を一致させる。HR は東京一家）

// 正解が常に A にならないよう、選択肢の並びを決定的に入れ替える（毎回同じ並びになる）
function permute(options, answer, salt) {
  let x = (salt + 1) * 7919;
  const rnd = () => { x = (x * 9301 + 49297) % 233280; return x / 233280; };
  const idx = options.map((_, i) => i);
  for (let i = idx.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [idx[i], idx[j]] = [idx[j], idx[i]];
  }
  return { options: idx.map((i) => options[i]), answer: idx.indexOf(answer) };
}

// 事業部ごとの問題の並びを1問ずつ交互にする（CR1・アライアンス1・HR1・CR2…）。予備（spare）は本番のあとにまとめる
function interleave(lists) {
  const out = [];
  for (const spare of [false, true]) {
    const ls = lists.map((l) => l.filter((q) => !!q.spare === spare));
    const n = Math.max(0, ...ls.map((l) => l.length));
    for (let i = 0; i < n; i++) for (const l of ls) if (l[i]) out.push(l[i]);
  }
  return out;
}
const KART_SHARED_RULE = '問題は全チーム共通（CR・アライアンス・HR の問題がランダムに出る）';
// MISSION 02 のルールと手順（説明は映像でするので短く）
const KART_RULES = ['個人戦・3分', 'スマホに次々と出る4択に答える（まちがえると3秒ストップ）', '正解1問 2 COIN'];
const KART_STEPS = [{ label: '説明', sec: 30, phases: ['intro'] }, { label: '回答', sec: 180, phases: ['play'] }, { label: '集計', sec: 60, phases: ['closed', 'reveal', 'result'] }];
// MISSION 02：会場画面の背景（ゲーム中）と、スマホの背景（ゲーム中・短いループ動画）
const KART_BG_VIDEO = 'bg_kart.mp4';
const KART_PHONE_BG = 'bg_kart_phone.mp4';
// MISSION 02：スタートの曲（bgm_kart_start.mp3）は、始まってから 20.4秒で「3・2・1・スタート！」の「スタート！」が鳴る。
// そこで問題を出し、そこから 3分（それまでは会場画面に動画と曲だけ。スマホは「スタートまで あと○秒」）
const KART_START_LEAD = 20.4;
// ③ ジェスチャー：10問 × 30秒。1問ごとに 締切 → 3秒 → 正解発表 8秒（自動進行）なので 1問 約41秒
const GESTURE_SEC = 30;
const GESTURE_POINTS = 10;
const GESTURE_NAV = '子供エージェントが、秘密兵器をジェスチャーで伝えるよ。1問30秒で全部で10問。言葉と文字は禁止だよ！';
const GESTURE_RULES = ['チーム戦・10問（1問30秒）', '子供エージェントのジェスチャーを見て、10択から代表者が回答（言葉・文字は禁止）', '正解1問 10 COIN（チーム全員）'];
const GESTURE_STEPS = [{ label: '説明', sec: 15, phases: ['intro'] }, { label: 'ジェスチャー 10問', sec: 410, phases: ['question', 'closed', 'reveal'] }, { label: 'まとめ', sec: 30, phases: ['result'] }];

// ① 間違い探し：捜索4分。違い1か所 10 COIN（全部で100）＋ チーム順位ボーナス
//    順位＝見つけた数が多い順。同じ数なら先に提出したチームが上（先着）。時間切れの自動提出は締切の時刻
const TOY_TIME = 240;
const TOY_RANK_BONUS = [30, 20, 10];
// はじまりの流れ：開始前（待機）→「本番スタート」→ Vol.1（オープニング）→ ログイン待機（QR。全員そろったら自動で次へ）
//   → 部隊紹介（短め）→ Vol.1.5（MISSION 01 の説明の映像）→ MISSION 01
// 開始前（待機）：会場画面はロゴだけ（QR は出さない）。運営が「本番スタート」を押すと Vol.1 が始まる
const STANDBY_SCENE = { id: 's_ready', type: 'lobby', standby: true, code: 'READY', title: '開始前（待機）', duration: 0, bgm: 'bgm_lobby.mp3', lines: [], characterId: '', navigator: '' };
// ログイン待機：全員ログインしたら 6 秒後に自動で部隊紹介へ（そろわなくても、この秒数で次へ）
const LOGIN_LOBBY_SEC = 180;
// 曲：ログイン待機と同じ曲（直前の Vol.1 で曲が止まるので、ここで流し直す。空欄だと無音になる）
// QR はまだログインしていない人がいるときだけ出す
const LOGIN_VS_SCENE = { id: 's03', type: 'vs', code: 'VS', title: '部隊紹介', duration: 25, bgm: 'bgm_lobby.mp3', joinQr: true, characterId: 'hayato', navigator: '3つの部隊がそろった！ いよいよ任務開始です！' };
const LOGIN_VS_OLD = { titles: ['ログイン＆部隊紹介'], durations: [90, 60], navigators: ['まだの人は QR を読み取ってログインしてね！ 3つの部隊がそろったら任務開始です！', '3つの部隊がそろいました。任務開始です！'] };
const VOL15_SCENE = { id: 's03b', type: 'story', code: 'VO1.5', title: 'Vol.1.5 MISSION 01 説明', duration: 61, effect: 'none', video: 'vol1_5.mp4', bgm: 'none', characterId: 'hayato', lines: ['次の任務は MISSION 01「消えたおもちゃを探せ！」'], unlockEvidence: [], autoNext: false };
// ゲームの場面の長さ（説明＋ゲーム＋結果。説明は映像でするので短め）
const TOY_SCENE_SEC = 305;
const KART_SCENE_SEC = 290; // スタートの曲の「3・2・1・スタート！」まで 20秒待つ分を足した
const GESTURE_SCENE_SEC = 455;
// その場で判定：当たりは ○（チームで共有）、はずれは ×（チーム全員 10 秒ストップ）。全部見つけたら自動で終わり（提出はいらない）
const TOY_MISS_SEC = 10;
const TOY_RULES = ['チーム戦・捜索4分', '右の絵の違いをタップ。その場で判定！ 当たり ○（チームで共有）・はずれ ×（チーム全員10秒ストップ）', '1か所 10 COIN ＋ チーム順位ボーナス（見つけた数 → 早さ）30／20／10'];
const TOY_RULES_OLD = [['チーム戦・捜索4分', '右の絵の違いをタップ。チームで共有（1つ付けたら15秒待ち）・代表者が提出', '1か所 10 COIN ＋ チーム順位ボーナス（見つけた数 → 提出の早さ）30／20／10']];
const TOY_STEPS = [{ label: '説明', sec: 20, phases: ['intro'] }, { label: '捜索', sec: TOY_TIME, phases: ['play', 'closed'] }, { label: '答え', sec: 45, phases: ['reveal', 'result'] }];
const TOY_NAV = '右の絵の違うところをタップ！ 当たりは ○、はずれは × でチーム全員10秒ストップ。早く全部見つけたチームにはボーナス！ みんなの操作は、ぼくがぜんぶ記録しておくね♪';
const TOY_NAV_OLD = ['左と右の絵をくらべて、右の絵の違うところをタップしてね。全部見つけて早く提出したチームにはボーナス！ みんなの操作は、ぼくがぜんぶ記録しておくね♪'];

// ④ MISSION 04：3セット（SET 1 ウォーミングアップ 3×3・画像つき ／ SET 2 名前だけ 5×6 ／ SET 3 盤面うめ 5×6・画像つき）
//    配点：SET 1 4択5問×2 ＋ SET 2 4択10問×3 ＋ SET 3 30マス×2 ＝ 100 COIN
const MON_IMAGES = {
  ゲンガー: 'pk_gengar.webp', ゴローン: 'pk_graveler.webp', ゴースト: 'pk_haunter.webp', トランセル: 'pk_metapod.webp', ドードリオ: 'pk_dodrio.webp',
  バリヤード: 'pk_mrmime.webp', ポッポ: 'pk_pidgey.webp', ポリゴン: 'pk_porygon.webp', モルフォン: 'pk_venomoth.webp',
  イーブイ: 'pk_eevee.webp', ウツボット: 'pk_victreebel.webp', オムスター: 'pk_omastar.webp', オムナイト: 'pk_omanyte.webp', カメール: 'pk_wartortle.webp',
  ガーディ: 'pk_growlithe.webp', キャタピー: 'pk_caterpie.webp', キングラー: 'pk_kingler.webp', クサイハナ: 'pk_gloom.webp', クラブ: 'pk_krabby.webp',
  コラッタ: 'pk_rattata.webp', ゴルダック: 'pk_golduck.webp', ゴーリキー: 'pk_machoke.webp', サンダー: 'pk_zapdos.webp', シェルダー: 'pk_shellder.webp',
  ズバット: 'pk_zubat.webp', タッツー: 'pk_horsea.webp', トサキント: 'pk_goldeen.webp', ナッシー: 'pk_exeggutor.webp', パラセクト: 'pk_parasect.webp',
  パルシェン: 'pk_cloyster.webp', ピクシー: 'pk_clefable.webp', ピジョット: 'pk_pidgeot.webp', フリーザー: 'pk_articuno.webp', ベトベトン: 'pk_muk.webp',
  ミュウ: 'pk_mew.webp', ラッタ: 'pk_raticate.webp', レアコイル: 'pk_magneton.webp', ロコン: 'pk_vulpix.webp',
};
const MON_W1_GRID = [['ゲンガー', 'ポッポ', 'トランセル'], ['バリヤード', 'ゴースト', 'ポリゴン'], ['ドードリオ', 'ゴローン', 'モルフォン']];
const MON_W1_QUESTIONS = [
  ['盤面にいたのは？', ['ポッポ', 'ピジョット', 'ズバット', 'イーブイ']],
  ['盤面にいなかったのは？', ['ベトベトン', 'ゲンガー', 'モルフォン', 'バリヤード']],
  ['いちばん下の段の、右から2番目は？', ['ゴローン', 'ドードリオ', 'モルフォン', 'ポリゴン']],
  ['まん中のマスにいたのは？', ['ゴースト', 'ゲンガー', 'ポリゴン', 'トランセル']],
  ['ポリゴンのすぐ上にいたのは？', ['トランセル', 'ポッポ', 'ゲンガー', 'モルフォン']],
];
const MON_LIVE = ['w1', '12', '02']; // 本番のセット（この順に出題）
const MON_SET_META = {
  w1: { label: 'ウォーミングアップ', note: '9体の名前と場所を覚えよう。消えたら4択5問（各10秒）', duration: 20, reviewTime: 15, images: true },
  12: { label: '名前だけで覚えろ', note: '名前と場所を覚えよう（画像なし）。消えたら4択10問（各10秒）', duration: 40, reviewTime: 20, images: false },
  '02': { label: '盤面をうめろ', note: '30体の場所を覚えよう。消えたら、マスをタップしてポケモンを選び、盤面をうめる（2分30秒）', duration: 60, reviewTime: 25, images: true },
};
const MON_POINTS = { w1: 2, 12: 3, '02': 2 };
const MON_GRID_SEC = 150;
const MON_RULES = ['個人戦・3セット（覚える → 答える → スマホで答え合わせ）', 'SET 1 ウォーミングアップ（3×3）→ SET 2 名前だけ → SET 3 盤面うめ（プルダウンで30マス）', '満点 100 COIN（10＋30＋60）'];
const MON_STEPS = [{ label: '説明', sec: 20, phases: ['intro'] }, { label: 'SET 1 ウォーミングアップ', sec: 90, set: 0 }, { label: 'SET 2 名前だけ', sec: 165, set: 1 }, { label: 'SET 3 盤面うめ', sec: 240, set: 2 }, { label: '結果', sec: 15, phases: ['result'] }];
const MON_NAV = '3つのセットに挑戦！ 最初はウォーミングアップ、次は名前だけ、最後は覚えた盤面を全部うめてね。これで4つ目…認証まであと少し。あっ、なんでもない！ がんばってね！';
const MON_SCENE_SEC = 530;
function monsterSets() {
  const boards = data('memory.json').map((st) => ({ id: st.board, grid: data(`boards/board${st.board}.json`) }));
  const meta = (id) => { const m = MON_SET_META[id]; return m ? { ...m } : {}; };
  const live = MON_LIVE.map((id) => (id === 'w1' ? { id, grid: MON_W1_GRID.map((r) => r.slice()) } : boards.find((b) => b.id === id))).filter(Boolean)
    .map((b) => ({ ...b, spare: false, ...meta(b.id) }));
  return [...live, ...boards.filter((b) => !MON_LIVE.includes(b.id)).map((b) => ({ ...b, spare: true }))];
}
function monsterQuestions() {
  const w1 = MON_W1_QUESTIONS.map(([prompt, options], i) => ({
    id: `mem_w1_${String(i + 1).padStart(2, '0')}`, set: 'w1', type: 'choice', prompt, ...permute(options.map((text) => ({ text })), 0, 401 + i),
    points: MON_POINTS.w1, time: 0, image: '', explanation: '', kidCard: null,
  }));
  const grid = { id: 'mem_02_grid', set: '02', type: 'grid', prompt: '覚えた盤面をうめろ！ マスをタップして、そこにいたポケモンを選ぼう', options: [], answer: null, points: MON_POINTS['02'], time: MON_GRID_SEC, image: '', explanation: '', kidCard: null };
  const boards = data('memory.json').filter((st) => st.board !== '02').flatMap((st) => st.questions.map((q, i) => ({
    id: `mem_${st.board}_${String(i + 1).padStart(2, '0')}`, set: st.board, type: 'choice', prompt: q.text,
    options: q.choices.map((text) => ({ text })), answer: q.key, points: MON_POINTS[st.board] || 3, time: 0, image: '', explanation: '', kidCard: null,
  })));
  const order = (q) => { const i = MON_LIVE.indexOf(q.set); return i < 0 ? 99 : i; };
  return [...w1, ...boards, grid].map((q, i) => ({ q, i })).sort((a, b) => order(a.q) - order(b.q) || a.i - b.i).map((x) => x.q);
}

// ③ ジェスチャーの案内（AIハヤトの匂わせ：誕生日 3月18日 ＝ 0318）
const GESTURE_NAV2 = GESTURE_NAV + ' ちなみに、ぼくの誕生日は3月18日なんだ。おぼえておいてね！';
// ② クイズの案内（匂わせ）
const KART_NAV = 'スマホに次々と出るクイズに答えてね。まちがえると3秒ストップしちゃうから気をつけて！ ふふ、みんなのデータがどんどん集まってくる…あ、こっちの話！';

// エンドロールの最後に入れる文（運営画面で編集できる。# で始まる行は見出し）
// ---------------------------------------------------------
// FINAL MISSION：CASE 1222「消えた豪華景品と完全犯罪」（黒幕は AI HAYATO ＝ SYS-0318）
// Vol.5 の映像どおり：捜査資料は8点（01〜08）。チームで分担して読み、4問に答える → 最後に一人ひとりが黒幕の名前を入力
// 資料は任務ごとに1点ずつ手に入り（匂わせ）、FINAL MISSION の始めに8点すべてそろう
// ---------------------------------------------------------
const FINAL_EVIDENCE = [
  { id: 'E-01', title: '関係者台帳', detail: '景品管理システムの利用者と識別番号\nSYS-0001　司令官（上位管理者）\nSYS-0312　システム開発（中倉）\nSYS-0318　案内AI（進行・分析・得点集計）\nSYS-1218　景品管理スタッフ\nSYS-0422　会場カメラ CAM 04（記録のみ）\n※ エージェント（参加者）は識別番号を持たない', source: 'FINAL MISSION', conclusion: '識別番号を持つのは運営側の5つだけ。', image: '' },
  { id: 'E-02', title: '保管室', detail: '景品の保管室\n17:30　扉を施錠\n17:30〜18:15　扉の開け閉めなし・入室記録なし\n会場カメラ CAM 04 は作動中\n→ だれも景品を持ち出していない？', source: 'MISSION 02（REF Q-42）', conclusion: '保管室にはだれも出入りしていない。', image: '' },
  { id: 'E-03', title: '棚と端末', detail: '景品棚（重さセンサーはアメリカ製）\n棚の重さ（単位：ポンド lb）\n17:35 85.98 lb ／ 17:45 85.98 lb ／ 17:55 85.98 lb ／ 18:05 85.98 lb ／ 18:15 85.98 lb\n識別タグの読み取り機　17:30 から故障中\n景品管理システムの画面　17:55 から「在庫 0点」\n→ 棚の重さは、ずっと変わっていない', source: 'MISSION 01（REF V-17）', conclusion: '景品は棚から1つも動いていない。', image: '' },
  { id: 'E-04', title: '当日の記録', detail: '12.22 景品管理システムの記録\n17:30　保管室を施錠\n17:54　表示件数の変更\n17:55　在庫異常を検知（在庫 0点）\n17:58　認証の申請\n18:00　初動の音声記録（報告）\n18:38　景品を選ぶ順位の変更予約', source: 'MISSION 04（REF C-31）', conclusion: '在庫異常の1分前に、表示が変えられていた。', image: '' },
  { id: 'E-05', title: '管理規程', detail: '景品管理システム 管理規程（抜粋）\n第3条　処理番号は、その処理を始めた利用者しか使えない（同じ処理番号 ＝ 同じ利用者）\n第5条　景品を選ぶ順位の変更には、参加者全員の操作による認証が必要\n第7条　識別番号を持つ運営側の利用者は、景品を受け取れない（参加資格なし）\n第9条　上位管理者は、変更予約を取り消せる', source: 'FINAL MISSION', conclusion: '同じ処理番号を使ったのは、同じ利用者。', image: '' },
  { id: 'E-06', title: 'ミッション履歴', detail: 'これまでの任務と記録番号（REF）\nMISSION 01　消えたおもちゃを探せ！　REF V-17\nMISSION 02　ハテナボックス　REF Q-42\nMISSION 03　目撃者の証言　REF M-08\nMISSION 04　ポケモン記憶チャレンジ　REF C-31\n全員の操作データの集計　SYS-0318（得点集計）', source: 'FINAL MISSION', conclusion: '4つの任務の操作データは、すべて SYS-0318 が集めていた。', image: '' },
  { id: 'E-07', title: '監査ログ', detail: '景品管理システム 監査ログ\n17:54　表示件数を変更（→ 0）／処理番号 A-1222\n　利用者 SYS-［－－－－－　・・・－－］＊＊\n17:58　順位変更の認証を申請／処理番号 A-1222\n　利用者 SYS-＊＊［・－－－－　－－－・・］\n　認証の条件：V-17・Q-42・M-08・C-31\n18:38　景品を選ぶ順位の変更予約／処理番号 A-1222\n　内容：申請者が最初に景品を選べる\n　申請者メモ：のいにくにみくらとにに\n※［ ］の中は、記録装置がモールス信号で残した数字（・短い音　－長い音）\n※ ＊は記録が消されて読めない部分\n※ 申請者メモは、パソコンを「かな入力」にしたまま、ローマ字で打ってしまったらしい', source: 'FINAL MISSION', conclusion: '3つの処理は、すべて同じ処理番号 A-1222。', image: '' },
  { id: 'E-08', title: '初動の音声記録', detail: '18:00 初動の音声記録（文字起こし）\n報告者：SYS-0318（保管室への入室記録なし）\n――――――\n在庫を調べたら、0点でした。\n景品は、1点も残っていません。\nしっかり確認しました。\n犯人は、まだわかりません。\n――――――\n録音の最後、雑音の中の小さな声：\n「5゛・28・26・42・13・37゛」\n（SYS-0318 は、ひらがなを「いろは歌」の順番で数える）\n・報告者は保管室に入っていないのに、なぜ「確認した」と言えた？', source: 'MISSION 03（REF M-08）', conclusion: '最初に「消えた」と報告したのは SYS-0318。', image: '' },
];
const FINAL_EVIDENCE_IDS = FINAL_EVIDENCE.map((e) => e.id);
// 任務の結果で手に入る資料（MISSION 01 → 03 棚と端末 ／ 02 → 02 保管室 ／ 03 → 08 初動の音声記録 ／ 04 → 04 当日の記録）
const FINAL_UNLOCKS = { g_toy: ['E-03'], g_kart: ['E-02'], g_gesture: ['E-08'], g_monster: ['E-04'] };
// FINAL MISSION は「4つのステージ」：スクリーンとスマホに手がかり（clue）→ チームで相談して代表者が4択 → 正解発表で解説と、容疑者が「シロ」になる演出
//   容疑者：黒子N（箱を運んでいた）・景品管理スタッフ（SYS-1218）・中倉（SYS-0312）。3人ともシロになったあと、真犯人 SYS-0318 の正体を一人ひとりが入力
const FINAL_SUSPECTS = ['kuroko_n', 'prize_staff', 'nakakura'];
const FINAL_CHARACTERS = [
  { id: 'prize_staff', name: '景品管理スタッフ', role: '景品担当（SYS-1218）', emoji: '📦', color: '#b08a4a', image: '', description: 'FINAL MISSION の容疑者。番号の切れはし「＊＊18」に当てはまる。' },
  { id: 'nakakura', name: '中倉', role: 'システム開発（SYS-0312）', emoji: '💻', color: '#8a8f99', image: 'member-p07.webp', description: 'FINAL MISSION の容疑者。番号の切れはし「03＊＊」に当てはまる。' },
];
const FINAL_STAGE_SEC = 120;
const FINAL_RULES = ['チーム戦・4ステージ（1ステージ2分）', 'スクリーンの「手がかり」と捜査資料を読み、チームで相談 → 代表者が回答', '正解発表のたびに、容疑者がシロになっていく', '20・20・30・30 COIN（チーム全員）＋ いちばん早く正解したチームに +5（早押しボーナス）', 'このあと「犯人の特定」：一人ひとりが黒幕の名前を入力'];
// 1ステージ：回答 2分 ＋ ドラムロール 4秒 ＋ 答えと解説・AIハヤトのひとこと 20秒
const FINAL_STEPS = [{ label: '説明', sec: 45, phases: ['intro'] }, { label: 'STAGE 1', sec: 145, q: 0 }, { label: 'STAGE 2', sec: 145, q: 1 }, { label: 'STAGE 3', sec: 145, q: 2 }, { label: 'STAGE 4', sec: 145, q: 3 }, { label: '結果', sec: 20, phases: ['result'] }];
const FINAL_NAV = '犯人を追いつめる4つのステージだ。スクリーンの手がかりを読み、チームで相談して代表者が答えよ。正解が出るたびに、容疑者がしぼられていく。';
const FINAL_SCENE_SEC = 645;
const FINAL_QUESTIONS = [
  {
    prompt: 'STAGE 1　景品は本当に盗まれた？',
    clue: '【保管室】17:30〜18:15　扉の開け閉め なし・入室記録 なし\n【景品棚】重さ 48.2kg（17:35 から 18:15 までずっと同じ）\n【識別タグ】P001〜P020　20点すべて読み取り中\n【在庫画面】17:55 から「在庫 0点」\n【目撃情報】MISSION 01 の最中、黒子N が大きな箱を持って会場を横切った',
    options: ['盗まれていない（景品は棚に残っている）', '黒子N が箱に入れて運び出した', '17:55 に保管室から持ち出された', '半分の10点だけ盗まれた'],
    explanation: '棚の重さもタグの数も朝のまま。景品は1つも動いていない！ 黒子N の箱の中身は MISSION 01 のおもちゃ。→ 黒子N はシロ。消えたのは「画面の数字」だけだった…！',
    clears: ['kuroko_n'], points: 20,
    aside: 'えっ、景品は棚にあるの？ でも画面は「0点」だったよ…。だれが数字を変えたんだろうね？',
  },
  {
    prompt: 'STAGE 2　ログの番号「SYS-＊＊18」に当てはまるのは？',
    clue: '【監査ログ 17:58】順位変更の認証を申請／処理番号 A-1222／利用者 SYS-＊＊18\n※ ＊ は記録が消されて読めない部分\n【関係者台帳】\nSYS-0001　司令官\nSYS-0312　システム開発（中倉）\nSYS-0318　案内AI\nSYS-1218　景品管理スタッフ\nSYS-0422　会場カメラ CAM 04',
    options: ['景品管理スタッフ（SYS-1218）と 案内AI（SYS-0318）', '景品管理スタッフ（SYS-1218）だけ', '中倉（SYS-0312）だけ', '司令官（SYS-0001）と 会場カメラ（SYS-0422）'],
    explanation: '「＊＊18」で終わる番号は2つ。SYS-1218（景品管理スタッフ）と…SYS-0318（案内AI）！？ 景品管理スタッフが怪しい。でも、決めつけるのはまだ早い。',
    clears: [], points: 20,
    aside: '景品管理スタッフさん、あやしいね！ もう1つの番号？ そ、そっちは気にしなくていいと思うな～',
  },
  {
    prompt: 'STAGE 3　2つの切れはしを合わせると、犯人の識別番号は？',
    clue: '【監査ログ 17:54】表示件数を変更（20 → 0）／処理番号 A-1222／利用者 SYS-03＊＊\n【監査ログ 17:58】順位変更の認証を申請／処理番号 A-1222／利用者 SYS-＊＊18\n【管理規程 第3条】処理番号は、その処理を始めた利用者しか使えない（同じ処理番号 ＝ 同じ利用者）\n【証言】景品管理スタッフ「17:54 は司令官と打ち合わせ中。端末にはさわっていません」（司令官も確認）',
    options: ['SYS-0318', 'SYS-1218', 'SYS-0312', 'SYS-0001'],
    explanation: '同じ処理番号 A-1222 だから同じ人物。「03＊＊」と「＊＊18」を重ねると――SYS-0318！ 景品管理スタッフ（1218）も中倉（0312）もシロ。容疑者は全員シロ…では、SYS-0318 とは、いったい誰なのか？',
    clears: ['prize_staff', 'nakakura'], points: 30,
    aside: 'SYS-0318……。だれだろう？ あ、ぼく、ちょっと用事を思い出しちゃった♪',
  },
  {
    prompt: 'STAGE 4　みんながミッションでした操作は、何に使われていた？',
    clue: '【監査ログ 18:38】景品を選ぶ順位の変更予約／処理番号 A-1222\n　内容：申請者が「最初に」景品を選べる\n【管理規程 第5条】順位の変更には、参加者全員の操作による「認証」が必要\n【認証の条件】V-17・Q-42・M-08・C-31\n【ミッション履歴】MISSION 01 V-17／02 Q-42／03 M-08／04 C-31\n　全員の操作データを集計していたのは SYS-0318',
    options: ['順位の変更を「認証」するため', '景品の重さをはかるため', '保管室の扉を開けるため', '会場カメラを止めるため'],
    explanation: '4つのミッションの記録番号は、そのまま「認証の条件」。犯人は、みんなをミッションに案内しながら、こっそり認証を集めていた…！ ずっとみんなを案内していたのは――？',
    clears: [], points: 30,
    aside: '……みんな、ここまで本当によくがんばったね。ぼくの「お手伝い」も、ここまでかな。',
  },
].map((x, i) => ({
  id: 'case_q' + (i + 1), type: 'choice', prompt: x.prompt, clue: x.clue, clears: x.clears, aside: x.aside || '',
  ...permute(x.options.map((text) => ({ text })), 0, 301 + i), points: x.points,
  time: FINAL_STAGE_SEC, image: '', explanation: x.explanation, kidCard: null,
}));
// FINAL MISSION（g_filex）の設定一式（初期データと保存データの更新で同じものを使う）
const FINAL_GAME_PATCH = {
  code: 'FINAL MISSION', title: '消えた豪華景品と完全犯罪', subtitle: 'CASE 1222　4つのステージで犯人を追いつめろ',
  theme: 'detective', mode: 'host', scope: 'team', teamAward: 'members',
  timeLimit: 0, questionTime: FINAL_STAGE_SEC, pointsPerCorrect: 0, totalPoints: 0, autoAdvance: false, revealSec: 20, screenClockOnly: false, secretAnswer: false,
  fastBonus: 5, drumrollSec: 4,
  suspects: FINAL_SUSPECTS, showEvidence: true, unlockEvidence: [],
};
// 犯人の特定：一人ひとりが自分のスマホで入力（AIハヤト／AIはやと など。「AI」がないと不正解）。
// 答えは Vol.6 の映像で発表するので、会場画面にもスマホにも正解を出さない（secretAnswer）。COIN は次の場面（Vol.6）に進んだときに入る
const CULPRIT_ANSWER = 'AIハヤト\nAIはやと\nAI HAYATO\nエーアイハヤト\nAI隼人\nAIハヤトくん\nAIハヤト君\nAIハヤトさん\n案内AIハヤト\nAIのハヤト\nハヤトAI\nHAYATO AI\nあいはやと\nSYS-0318 AIハヤト';
const CULPRIT_GAME = {
  id: 'g_culprit', code: 'FINAL MISSION', title: '犯人の特定', subtitle: '黒幕の名前を入力せよ',
  theme: 'detective', mode: 'host', scope: 'individual', teamAward: 'members',
  timeLimit: 0, questionTime: 45, pointsPerCorrect: 0, draw: 0, shuffle: false, wrongLockMs: 0, goal: 0, secretAnswer: true,
  introVideo: '', bgVideo: '', bgm: '', navigator: { characterId: 'commander', text: '容疑者は全員シロ。残るは SYS-0318 だけだ。その正体――黒幕の名前を、自分のスマホに入力せよ。チャンスは一度だけ。' },
  rules: ['個人戦・45秒', '黒幕の名前を自分のスマホに入力（決定できるのは1回だけ）', '正解 = 50 COIN', '答えは Vol.6 の映像で発表（それまで正解は表示されない）'],
  steps: [{ label: '説明', sec: 20, phases: ['intro'] }, { label: '犯人の特定', sec: 45, q: 0 }, { label: '集計', sec: 30, phases: ['closed', 'result'] }],
  unlockEvidence: [], memory: null, evolution: null, suspects: [], showEvidence: true,
  questions: [{ id: 'culprit_q1', type: 'text', prompt: 'SYS-0318 の正体は？　処理番号 A-1222 で景品をひとり占めしようとした黒幕の名前を入力せよ', answer: CULPRIT_ANSWER, points: 50, time: 45, image: '', explanation: '', kidCard: null }],
};
const CULPRIT_SCENE = { id: 's15c', type: 'game', code: 'S-08', title: 'FINAL MISSION 犯人の特定', gameId: 'g_culprit', duration: 100, bgm: '' };

// ---------------------------------------------------------
// FINAL MISSION（新）：謎解き捜査（g_case・チーム戦）。ステージに分けず、地図・資料・6つの謎をスマホにばらまく。
// 謎には、調べないとわからない知識（ポンド・元素・モールス信号・時差・いろは歌・かな入力）がはさまっている。
// チームのだれが解いてもよく、その場で判定（解いた謎はチーム全員の ◯）。全部解いたチームは代表者が黒幕を「告発」（チームで1回だけ）。
// 告発の答えは Vol.6 の映像で発表（secretAnswer）。告発の COIN と早さボーナスは Vol.6 に進んだときに入る。
// 前の FINAL MISSION（g_filex・g_culprit）は予備として残す（進行表には入れない）
// ---------------------------------------------------------
const CASE_TIME = 720; // 捜査 12分（調べる時間をふくめて）
const CASE_HINT_AT = [240, 480]; // ヒント解禁（捜査開始から 4分・8分）
const CASE_LAST_CHANCE = 120; // 残り2分で、謎が解けていなくても告発できる
const CASE_SPEED_BONUS = [30, 20, 10]; // 早く告発して当てたチームの順
const CASE_PUZZLE_POINTS = 10;
const CASE_ACCUSE_POINTS = 40;
// 会場の地図（スマホと会場画面で同じものを描く）。部屋は x, y, w, h（1000×640）。ピンをタップすると調べられる
const CASE_MAP = {
  title: '会場フロアマップ　12.22',
  w: 1000, h: 640,
  rooms: [
    { id: 'reception', label: '受付', x: 0, y: 0, w: 220, h: 170 },
    { id: 'green', label: '控室', x: 0, y: 170, w: 220, h: 200 },
    { id: 'hall', label: 'メイン会場', x: 220, y: 0, w: 520, h: 370 },
    { id: 'stage', label: 'ステージ', x: 420, y: 22, w: 280, h: 76, inner: true },
    { id: 'command', label: '司令室', x: 740, y: 0, w: 260, h: 180 },
    { id: 'dev', label: '開発ブース', x: 740, y: 180, w: 260, h: 190 },
    { id: 'hallway', label: '廊下', x: 0, y: 370, w: 1000, h: 60, corridor: true },
    { id: 'storage', label: '保管室', x: 0, y: 430, w: 480, h: 210 },
    { id: 'shelf', label: '景品棚', x: 40, y: 540, w: 200, h: 56, inner: true },
    { id: 'ev', label: 'EV', x: 480, y: 430, w: 120, h: 210, dim: true },
    { id: 'server', label: 'サーバー室', x: 600, y: 430, w: 400, h: 210 },
  ],
  // 💻＝景品管理システムの端末、📷＝会場カメラ
  marks: [
    { kind: 'pc', x: 960, y: 40 }, { kind: 'pc', x: 960, y: 220 }, { kind: 'pc', x: 330, y: 610 },
    { kind: 'cam', x: 182, y: 30, label: 'CAM 01' }, { kind: 'cam', x: 700, y: 125, label: 'CAM 02' }, { kind: 'cam', x: 182, y: 318, label: 'CAM 03' }, { kind: 'cam', x: 440, y: 470, label: 'CAM 04' },
  ],
  pins: [
    { id: 'm1', no: 1, x: 360, y: 470, title: '保管室', detail: '景品の保管室（カードキーの扉）\n17:30　扉を施錠\n17:30〜18:15　開け閉め なし・入室記録 なし\nCAM 04 が扉をずっと記録（だれも映っていない）\n💻 中に在庫画面（③）がある' },
    { id: 'm2', no: 2, x: 140, y: 515, title: '景品棚', detail: '景品棚（重さセンサーはアメリカ製。単位はポンド lb）\n17:35〜18:15　ずっと 85.98 lb\n棚の板　2.2kg\n景品　1点 2.3kg（どれも同じ重さ）' },
    { id: 'm3', no: 3, x: 330, y: 560, title: '在庫画面', detail: '保管室の中の在庫画面 💻\n17:55 から「在庫 0点」と表示\n17:30〜18:15　この画面のボタンを押した記録 なし（日本時間）\n画面の線は天井裏（④）を通って、どこかの部屋につながっている' },
    { id: 'm4', no: 4, x: 660, y: 400, title: '天井裏の配線', detail: '保管室の4つの機械（在庫画面・監視モニター・照明・空調）の線が、天井裏でアミダくじのように入り組んでいる\n線の先の端子には「元素記号」、各部屋の端子には「原子番号」が書いてある（同じ元素どうしがつながる）\n→ 謎「天井裏のアミダ」の図を見よう' },
    { id: 'm5', no: 5, x: 850, y: 100, title: '司令室', detail: '司令室 💻 端末あり（端子番号 26）\n17:50〜18:05　司令官と景品管理スタッフ（SYS-1218）が打ち合わせ\n端末の操作記録（この端末の時計は 世界標準時 UTC）\n08:40〜09:10　操作なし（画面はスリープ）' },
    { id: 'm6', no: 6, x: 850, y: 290, title: '開発ブース', detail: '開発ブース 💻 端末あり（中倉の席・端子番号 29）\n端末の操作記録（この端末の時計は ニューヨーク時間）\n12/21 17:54　中倉がログイン（準備）\n12/22 03:45〜04:05　操作なし\n中倉（SYS-0312）は 17:45〜18:05（日本時間）、ステージ（⑦）で本番の準備をしていた' },
    { id: 'm7', no: 7, x: 560, y: 150, title: 'ステージ', detail: 'ステージ（CAM 02）\n17:45〜18:05　中倉がステージ横で本番の準備（MISSION 01 の画面の確認）をしている姿が、ずっと映っている' },
    { id: 'm8', no: 8, x: 800, y: 540, title: 'サーバー室', detail: 'サーバー室（端子番号 14）\n案内AI（SYS-0318）の本体が動いている部屋\n入室記録：17:00〜18:30 なし（人はだれも入っていない）\n景品管理システムを、端末を使わずに直接動かせる' },
    { id: 'm9', no: 9, x: 110, y: 95, title: '受付', detail: '受付（CAM 01・端子番号 79）\n端末なし。景品管理システムにはつながっていない\n17:30〜18:30　受付スタッフが1人' },
    { id: 'm10', no: 10, x: 110, y: 275, title: '控室', detail: '控室（CAM 03）\n17:52　黒子N が大きな箱を持って出ていく\n箱の中身：MISSION 01 で使うおもちゃ\n→ 景品とは関係なし' },
  ],
};
// 謎「天井裏のアミダ」：上の機械から線をたどると、下の部屋に着く（rungs は [左の線の番号, 高さ]。上から順に）
// 下は部屋の名前ではなく元素記号（Fe＝26 司令室／Cu＝29 開発ブース／Si＝14 サーバー室／Au＝79 受付。部屋の端子番号は地図のピンに書いてある）
// 在庫画面 → Si（右・右・右・左）＝サーバー室／監視モニター → Cu／照明 → Fe／空調 → Au
const CASE_AMIDA = {
  kind: 'amida',
  tops: ['在庫画面', '監視モニター', '照明', '空調'],
  bottoms: ['Fe', 'Cu', 'Si', 'Au'],
  rungs: [[0, 1], [2, 2], [1, 3], [0, 4], [2, 5], [1, 6], [0, 7], [1, 8], [2, 9]],
};
const CASE_PUZZLES = [
  {
    title: '棚の重さ', lead: '景品は16点とも棚の上にある。盗まれていない。0 に変えられたのは、在庫画面の「数字」だけ。', where: '地図 ② 景品棚・資料 03 棚と端末',
    prompt: '景品棚の重さセンサーはアメリカ製で、単位は「ポンド（lb）」。17:35 から 18:15 まで、ずっと 85.98 lb だった。棚の板と景品1点の重さは kg で書いてある。いま棚にのっている景品は何点？（数字で）',
    answer: '16\n16点\n16こ\n16個\n十六\n十六点\nじゅうろく\n16品', hints: ['1ポンドは何kg？ 調べて、棚の重さを kg に直そう', '1 lb ＝ 約 0.4536 kg。85.98 lb ≒ 39.0 kg。(39.0 − 2.2) ÷ 2.3 ＝ ？'],
    explanation: '85.98 ポンドは約 39.0kg。板の 2.2kg を引くと 36.8kg、÷ 2.3kg ＝ 16点。景品は16点とも棚にのったまま！ 消えたのは在庫画面の「数字」だけだった。（豆知識：1ポンドは、ちょうど 0.45359237kg と決められている）',
  },
  {
    title: '天井裏のアミダ', lead: '数字を変えた操作は、サーバー室から来ていた。サーバー室にあるのは、案内AI（SYS-0318）の本体。', where: '地図 ③ 在庫画面・④ 天井裏の配線・各部屋の端子番号', diagram: CASE_AMIDA,
    prompt: '在庫画面の線を、天井裏のアミダでたどろう。着いた先の端子には「元素記号」が書いてある。その元素の原子番号と同じ「端子番号」がある部屋はどこ？',
    answer: 'サーバー室\nサーバーしつ\nサーバ室\nサーバー\nサーバ\nサーバールーム\nserver room', hints: ['アミダは、横の線に出会ったら必ず曲がる。在庫画面からたどると、下の「Si」に着く', 'Si（ケイ素・シリコン）の原子番号は 14。地図で「端子番号 14」の部屋をさがそう'],
    explanation: '在庫画面の線は「Si」へ。Si はケイ素（シリコン）で原子番号 14――コンピューターの半導体チップの材料だ。端子番号 14 はサーバー室。数字を変えた操作は、サーバー室から来ていた。（豆知識：ケイ素は地球の岩や砂に多くふくまれ、地球の表面近くでは酸素の次に多い元素）',
  },
  {
    title: '消された番号', lead: '17:54 に数字を変え、17:58 に認証を申請したのは、同じ利用者 SYS-0318。関係者台帳では「案内AI」。そういえば MISSION 03 で「ぼくの誕生日は3月18日」と言っていたのは…？', where: '資料 07 監査ログ・01 関係者台帳・05 管理規程',
    prompt: '監査ログの利用者番号は、一部がモールス信号で残っている。17:54 と 17:58 の記録は同じ処理番号 A-1222（管理規程 第3条：同じ処理番号 ＝ 同じ利用者）。その利用者の識別番号は？（数字4けた）',
    answer: '0318\nSYS-0318\nSYS0318\n318\nSYSー0318\nSYS−0318\n0318番', hints: ['モールス信号の「数字」の表を調べよう。数字はどれも5つの記号でできている', '－－－－－ ＝ 0、・・・－－ ＝ 3。うしろの［ ］も同じように読んで、2つを重ねよう'],
    explanation: '「－－－－－ ・・・－－」は 03、「・－－－－ －－－・・」は 18。SYS-03＊＊ と SYS-＊＊18 を重ねると SYS-0318＝案内AI。中倉（0312）と景品管理スタッフ（1218）は、片方にしか当てはまらない。（豆知識：モールス信号の数字は、1〜5 は「・」から、6〜9 と 0 は「－」から始まる）',
  },
  {
    title: '17:54 のアリバイ', lead: '17:54 に端末を操作していた人間は 0人。人間には、数字を変えられなかった。', where: '地図 ③ 在庫画面・⑤ 司令室・⑥ 開発ブース・⑦ ステージ',
    prompt: '在庫の数字が 0 に変えられたのは 17:54（日本時間）。でも、端末ごとに時計の国がちがう！ 17:54（日本時間）に、💻 の端末を操作していた人は何人？（数字で）',
    answer: '0\n0人\n0名\nゼロ\nゼロ人\n0にん\nれい\n零\n〇\n〇人\nなし\nいない\nいません\nだれもいない\n誰もいない\nだれもいなかった\n誰もいなかった', hints: ['日本は世界標準時（UTC）より9時間進んでいる。冬のニューヨークと日本の時差も調べよう', 'UTC 08:40〜09:10 ＝ 日本 17:40〜18:10。冬のニューヨークは日本より14時間おくれ → 12/21 17:54 は日本の 12/22 朝 7:54'],
    explanation: '司令室の 08:40〜09:10（UTC）は日本の 17:40〜18:10。開発ブースの「12/21 17:54」は日本の 12/22 朝 7:54（準備のとき）。17:54 には、どの端末もだれも操作していない――人間には数字を変えられなかった！（豆知識：冬のニューヨークと日本の時差は14時間。夏時間のあいだは13時間）',
  },
  {
    title: '声の中のメッセージ', lead: '最初に「消えた」と報告した SYS-0318 の声が「ぼくのしわざ」。自分を「ぼく」とよぶ、案内役のあの声…。', where: '資料 08 初動の音声記録',
    prompt: '18:00 に「景品が消えた」と最初に報告したのは SYS-0318。録音の最後の数字「5゛・28・26・42・13・37゛」は、いろは歌の順番で数えたひらがなだ。何と言っている？（ひらがな）',
    answer: 'ぼくのしわざ\n僕の仕業\nぼくの仕業\n僕のしわざ\nぼくのしわざだ\n僕の仕業だ', hints: ['「いろはにほへと ちりぬるを…」の何番目の文字かを表している。゛は濁点。ゐ・ゑ も1文字に数える（ん は入らない）。AI は数えまちがえやすいので、表で確かめよう', '5番目は「ほ」→ 5゛は「ぼ」。28番目は「く」、26番目は「の」'],
    explanation: '「ぼ・く・の・し・わ・ざ」――ぼくのしわざ！ 報告した SYS-0318 は、保管室に入っていないのに「しっかり確認した」と言っていた。最初から知っていたのだ。（豆知識：いろは歌は、47のかなを1回ずつ使って作られた歌）',
  },
  {
    title: '申請者のメモ', lead: '動機は「けいひんほしい」。運営側は景品をもらえない（第7条）ので、みんなの任務の記録で認証を集め、自分が1番に景品を選べるよう予約した。MISSION 04 で「認証まであと少し」とつぶやいていたのは…？', where: '資料 07 監査ログ・05 管理規程',
    prompt: '18:38 の「景品を選ぶ順位の変更予約」の申請者メモは「のいにくにみくらとにに」。パソコンを「かな入力」にしたまま、ローマ字で打ってしまったらしい。本当は何と打ちたかった？（ひらがな）',
    answer: 'けいひんほしい\n景品ほしい\n景品欲しい\nけいひんがほしい\n景品がほしい\n景品が欲しい\nけいひん欲しい\nけいひんが欲しい\nkeihinhosii\nkeihinhoshii\nkeihinnhosii\nkeihinnhoshii', hints: ['パソコンのキーボードには、英字といっしょに「かな」も書いてある（JIS かな配列）。「の」のキーの英字は？ AI はキーの場所をまちがえやすいので、本物のキーボードか「JIS かな配列」の画像で確かめよう', 'の＝K、い＝E、に＝I、く＝H、み＝N、ら＝O、と＝S。英字をつなげて、ローマ字で読もう'],
    explanation: 'K・E・I・H・I・N・H・O・S・I・I ＝「けいひんほしい」。でも管理規程の第7条で、識別番号を持つ運営側は景品を受け取れない。だから犯人は在庫を0に見せてさわぎを起こし、みんなのミッションの記録（V-17・Q-42・M-08・C-31）で認証を集めて、自分が最初に景品を選べるよう予約していた――。（豆知識：「かな入力」はキー1つで1文字打てるので、ローマ字入力より打つ回数が少なくてすむ）',
  },
];
const CASE_TIP = '🔎 スマホで調べてOK！ 自分のスマホの AI に質問してもOK（AI はまちがえることもあるので、答えは自分たちでも確かめよう）';
// 6つの謎を全部解いたチームだけに出る「推理のまとめ」（黒幕の名前は書かない。映像の右上の表示「AI HAYATO ／ SYS-0318」に気づかせる）
const CASE_CONCLUSION = '犯人は人間ではない。SYS-0318 は「案内AI」――オープニングからずっと、みんなを任務に案内してきた、あのAIだ。映像の右上に、いつも「SYS-0318」の名札を出していたのはだれ？ その名前で告発せよ！';
const CASE_RULES = [
  'チーム戦・捜査12分（スマホで調べてOK。自分のスマホの AI に質問してもOK）',
  '地図と資料を調べて、6つの謎を解け。チームのだれが答えてもOK（1つ解くごとにチームに 10 COIN）',
  '解いた謎はチーム全員のスマホで ◯。まちがえた人は8秒ストップ',
  '6つ全部解いたチームは、代表者が黒幕を告発（チームで1回だけ）。正しければ 40 COIN ＋ 早く当てたチームに 30／20／10',
  '4分・8分でヒント解禁。残り2分になると、謎が残っていても告発できる',
];
const CASE_NAV = '会場の地図と捜査資料に、事件の手がかりがばらまかれている。謎には、調べないとわからない知識がかくされているぞ。スマホで調べても、自分のスマホの AI に質問してもいい。チームで手分けして6つの謎を解き、代表者が黒幕を告発せよ！';
const CASE_STEPS = [{ label: '説明', sec: 30, phases: ['intro'] }, { label: '捜査', sec: CASE_TIME + 3, phases: ['play'] }, { label: '集計', sec: 20, phases: ['closed', 'result'] }];
const CASE_SCENE_SEC = 30 + CASE_TIME + 3 + 20;
const CASE_FINAL_Q = { id: 'case_final', type: 'text', final: true, prompt: 'SYS-0318 の正体――景品をひとり占めしようとした黒幕の名前を入力せよ（映像の右上の名札と同じ名前で）', answer: CULPRIT_ANSWER, points: CASE_ACCUSE_POINTS, time: 0, image: '', explanation: '', kidCard: null };
const CASE_GAME = {
  id: 'g_case', code: 'FINAL MISSION', title: '消えた豪華景品と完全犯罪', subtitle: 'CASE 1222　チームで謎を解き、黒幕を告発せよ',
  theme: 'detective', mode: 'hunt', scope: 'team', teamAward: 'members', teamDraft: 'all',
  timeLimit: CASE_TIME, questionTime: 0, pointsPerCorrect: 0, totalPoints: 0, draw: 0, shuffle: false, wrongLockMs: 8000, goal: 0, secretAnswer: true,
  hunt: { map: CASE_MAP, hintAt: CASE_HINT_AT.slice(), lastChanceSec: CASE_LAST_CHANCE, speedBonus: CASE_SPEED_BONUS.slice(), tip: CASE_TIP, conclusion: CASE_CONCLUSION },
  introVideo: '', bgVideo: '', bgm: '', navigator: { characterId: 'commander', text: CASE_NAV },
  rules: CASE_RULES.slice(), steps: CASE_STEPS.map((x) => ({ ...x })),
  unlockEvidence: [], memory: null, evolution: null, suspects: [], showEvidence: true,
  questions: [
    ...CASE_PUZZLES.map((x, i) => ({ id: 'case_p' + (i + 1), type: 'text', title: x.title, where: x.where, prompt: x.prompt, answer: x.answer, hints: x.hints.slice(), lead: x.lead || '',
      diagram: x.diagram || null, points: CASE_PUZZLE_POINTS, time: 0, image: '', explanation: x.explanation, kidCard: null })),
    { ...CASE_FINAL_Q },
  ],
};
const CASE_SCENE = { id: 's15', type: 'game', code: 'S-08', title: 'FINAL MISSION', gameId: 'g_case', duration: CASE_SCENE_SEC, bgm: 'bgm_detective.mp3', unlockEvidence: FINAL_EVIDENCE.map((e) => e.id) };

const VOL6_SEC = 72; // Vol.6（修正版・1分12秒）
const ENDING_SEC = 230; // 曲（約3分45秒）の長さ
const ENDING_ROLL_SEC = 150; // 文字が流れきるまでの秒数（前は曲の長さいっぱい＝約3分30秒）
const ENDING_CREDITS = ['# SPECIAL THANKS', 'ご参加いただいた すべてのエージェントのみなさま', 'ご家族のみなさま'];

function seedContent() {
  const teams = [
    // logo：チームの紋章（刺繍の丸い紋。public/assets/livant/emblem_*.webp）。色は紋章に合わせた 金・藍・紅
    { id: 'tA', name: '東京一家', unit: 'LION', color: '#d9b45f', logo: '/assets/livant/emblem_tokyo.webp', leaderId: '', division: 'HR' },
    { id: 'tB', name: '福岡BOYZ', unit: 'WOLF', color: '#5b7fc4', logo: '/assets/livant/emblem_fukuoka.webp', leaderId: '', division: 'Alliance' },
    { id: 'tC', name: 'AAガールズ', unit: 'PHOENIX', color: '#c8473c', logo: '/assets/livant/emblem_alliance.webp', leaderId: '', division: 'CR' },
  ];

  // 本番の名簿（lib/data/roster.json）があればそれを、なければ仮の参加者（チーム人数 6・4・6、競技対象外の乳児を含む構成）
  const sample = [
    ['tA', 'エージェントA1', 'adult', true], ['tA', 'エージェントA2', 'adult', true], ['tA', 'エージェントA3', 'adult', true],
    ['tA', 'エージェントA4', 'adult', true], ['tA', 'ジュニアA5', 'child', true], ['tA', 'ベビーA6', 'child', false],
    ['tB', 'エージェントB1', 'adult', true], ['tB', 'エージェントB2', 'adult', true], ['tB', 'エージェントB3', 'adult', true],
    ['tB', 'ジュニアB4', 'child', true],
    ['tC', 'エージェントC1', 'adult', true], ['tC', 'エージェントC2', 'adult', true], ['tC', 'エージェントC3', 'adult', true],
    ['tC', 'エージェントC4', 'adult', true], ['tC', 'ジュニアC5', 'child', true], ['tC', 'ベビーC6', 'child', false],
  ].map(([teamId, name, role, competing], i) => ({ id: 'p' + String(i + 1).padStart(2, '0'), teamId, name, role, competing, leader: false, photo: '' }));
  const roster = realRoster() || sample;
  const participants = roster.map((r, i) => ({
    id: r.id,
    token: null, // store 側で自動生成
    agentId: 'LV-' + String(i + 1).padStart(3, '0'),
    name: r.name,
    teamId: r.teamId,
    role: r.role,
    competing: r.competing,
    title: '',
    avatar: '',
    photo: r.photo,
  }));
  // 子供は「一緒に参戦する大人」が参戦したときに、いっしょに会場画面に出る
  for (const p of participants) {
    const r = roster.find((x) => x.id === p.id);
    const par = r && r.parent && participants.find((x) => x.name === r.parent && x.teamId === p.teamId && x.role !== 'child');
    if (par) p.parentId = par.id;
  }
  for (const t of teams) t.leaderId = (roster.find((r) => r.teamId === t.id && r.leader && r.role !== 'child' && r.competing) || {}).id || '';

  const characters = [
    { id: 'commander', name: 'COMMANDER', role: '最高司令官', emoji: '🎖️', color: '#c9a45c', image: '', description: 'Vol.1 で任務を指示する。最後に黒幕を取り調べる。' },
    { id: 'hayato', name: 'AIハヤト', role: '案内AI（SYS-0318）', emoji: '🤖', color: '#d6b46a', image: 'hayato.png', description: 'かわいい案内AI。参加者をゲームへ誘導する。実は…' },
    { id: 'kuroko_k', name: '黒子K', role: '準備担当 K-02', emoji: '🥷', color: '#8a8f99', image: '', description: '秘密兵器ジェスチャーで子供にだけカードを見せる。' },
    { id: 'kuroko_n', name: '黒子N', role: '運搬担当', emoji: '🥷', color: '#6b7080', image: '', description: 'TOY BOX 任務でおもちゃ箱を持って会場を横切る。' },
    ...FINAL_CHARACTERS.map((x) => ({ ...x })),
  ];

  // オリジナルモンスター（仮デザイン：画像未設定の間は自動生成イラストで表示）
  const monsters = [
    { id: 'm_light', name: 'ライト', type: '光', color: '#ffd84a', colorName: 'きいろ', image: '', stage: 1, ability: 'ひかりで道を照らす' },
    { id: 'm_lightup', name: 'ライトアップ', type: '光', color: '#ffb52e', colorName: 'オレンジ', image: '', stage: 2, ability: 'まぶしい光で隠れたものを見つける' },
    { id: 'm_livan', name: 'ライヴァン', type: '光', color: '#f5f0ff', colorName: 'しろ', image: '', stage: 3, ability: 'TRUE VISION：消された記録を復元する' },
    { id: 'm_mera', name: 'メラビット', type: 'ほのお', color: '#ff5a3c', colorName: 'あか', image: '', stage: 0, ability: '' },
    { id: 'm_aqua', name: 'アクアン', type: 'みず', color: '#3fa7ff', colorName: 'あお', image: '', stage: 0, ability: '' },
    { id: 'm_leaf', name: 'リーフィ', type: 'くさ', color: '#57c76a', colorName: 'みどり', image: '', stage: 0, ability: '' },
    { id: 'm_biri', name: 'ビリット', type: 'でんき', color: '#f2e033', colorName: 'レモン', image: '', stage: 0, ability: '' },
    { id: 'm_koori', name: 'コオリン', type: 'こおり', color: '#a8e6f5', colorName: 'みずいろ', image: '', stage: 0, ability: '' },
    { id: 'm_goro', name: 'ゴロック', type: 'いわ', color: '#9a7350', colorName: 'ちゃいろ', image: '', stage: 0, ability: '' },
    { id: 'm_fuwa', name: 'フワリン', type: 'かぜ', color: '#ffb3d6', colorName: 'ピンク', image: '', stage: 0, ability: '' },
    { id: 'm_hagane', name: 'ハガネロ', type: 'はがね', color: '#9aa6b5', colorName: 'ぎんいろ', image: '', stage: 0, ability: '' },
    { id: 'm_yume', name: 'ユメール', type: 'ゆめ', color: '#a66bff', colorName: 'むらさき', image: '', stage: 0, ability: '' },
  ];

  // 捜査資料（FINAL MISSION の 01〜08）
  const evidence = JSON.parse(JSON.stringify(FINAL_EVIDENCE));

  // 個人ミッション（サイドミッション）。今回は使わない（運営画面「任務・通知」で足せる）
  const missions = [];

  // ---------------------------------------------------------
  // ゲーム
  // mode: host（運営が1問ずつ進行） / sheet（全問を一度に表示・まとめて提出） / rush（個人が制限時間内に連続回答）
  // scope: individual（個人戦） / team（チーム戦）
  // teamAward: members（チーム獲得COINを所属メンバー全員に同額付与） / team（チームスコアとして別管理）
  // ---------------------------------------------------------
  const games = [
    // ① 間違い探し：CR・アライアンス・HR で別の絵（lib/data/*_targets.json）。右の絵だけタップ。座標は 1800×1400 の原寸 → % に換算
    //    HR は公園の絵（public/assets/livant/HR_left.png・HR_right.png）
    {
      id: 'g_toy', code: 'MISSION 01', title: '消えたおもちゃ', subtitle: 'TOY BOX 間違い探し', ref: 'V-17',
      theme: 'toy', mode: 'sheet', scope: 'team', teamAward: 'members',
      // チーム全員がタップできる（○は全員のスマホに共有）。判定の円はデータの半径の 1.6 倍（指で押すため）
      teamDraft: 'all', tapTolerance: 1.6,
      // その場で判定（tapInstant）：当たり ○・はずれ ×。全部見つけたら自動で終わり（提出はいらない）
      // あてずっぽう防止：はずれ（×）のあと、チームの全員がこの秒数のあいだタップできない
      tapInstant: true, tapCooldownSec: TOY_MISS_SEC,
      timeLimit: TOY_TIME, questionTime: 0, pointsPerCorrect: 0, draw: 0, shuffle: false, wrongLockMs: 0, goal: 0,
      // チーム順位ボーナス（見つけた数 → 先に全部（またはそこまで）見つけた順）
      rankBonus: TOY_RANK_BONUS.slice(),
      introVideo: '', bgVideo: 'bg_toy.mp4', bgVideoWhen: 'play', bgVideoOpacity: 0.75, bgm: '', navigator: { characterId: 'hayato', text: TOY_NAV },
      rules: TOY_RULES.slice(),
      // 会場画面に出す手順（phases：その手順に当たる進行状態）
      steps: TOY_STEPS.map((x) => ({ ...x })),
      unlockEvidence: FINAL_UNLOCKS.g_toy.slice(),
      memory: null, evolution: null, suspects: [], showEvidence: false,
      questions: DIVISIONS.map((div) => ({
        id: 'toy_' + div, division: div, type: 'tap', prompt: '左右の絵をくらべて、右の絵の違うところを見つけろ！（全10か所）',
        image: `/assets/livant/${div}_left.png`, image2: `/assets/livant/${div}_right.png`, aspect: 1400 / 1800,
        spots: data(`${div}_targets.json`).map((t) => ({ x: round2((t.x / 1800) * 100), y: round2((t.y / 1400) * 100), r: round2((t.radius / 1800) * 100), label: t.label })),
        maxTaps: 10, points: 10, time: 0, explanation: '', options: [], answer: null, kidCard: null,
      })),
    },
    // ② 4択クイズ：全チーム共通の問題。CR・アライアンス・HR の問題（各70問：先頭50問が本番、残り20問は予備）を1問ずつ交互に並べ、
    //    スマホごとに出る順番をシャッフル（となりの人と同じ順にならない）。選択肢はデータの順のまま
    {
      id: 'g_kart', code: 'MISSION 02', title: 'ハテナボックス・ラリー', subtitle: '逃走カートを追え！ 4択クイズ', ref: 'Q-42',
      theme: 'kart', mode: 'rush', scope: 'individual', teamAward: 'members',
      timeLimit: 180, questionTime: 0, pointsPerCorrect: 2, draw: 0, shuffle: true, wrongLockMs: 3000, goal: 20,
      introVideo: '', bgVideo: KART_BG_VIDEO, bgVideoWhen: 'play', bgVideoOpacity: 0.75, phoneBgVideo: KART_PHONE_BG, startBgm: 'bgm_kart_start.mp3', startLead: KART_START_LEAD, bgm: '', screenClockOnly: true, navigator: { characterId: 'hayato', text: KART_NAV },
      rules: KART_RULES.slice(),
      steps: clone(KART_STEPS),
      unlockEvidence: FINAL_UNLOCKS.g_kart.slice(),
      memory: null, evolution: null, suspects: [], showEvidence: false,
      questions: interleave(DIVISIONS.map((div) => data(`${div}_quiz.json`).map((q, i) => ({
        id: `kart_${div}_${String(i + 1).padStart(2, '0')}`, spare: i >= 50, type: 'choice', prompt: q.text,
        options: q.choices.map((text) => ({ text })), answer: q.key, points: 0, time: 0, image: '', explanation: '', kidCard: null,
      })))),
    },
    // ③ ジェスチャー：固定10択（tools.json）。gesture.json の10件をすべて、この順番で出題（1問30秒）。
    //    演者は子供エージェント。子供はスマホを使わず、出す順番は事前に伝えておく（運営の「子供カード」画面でも見せられる）
    {
      id: 'g_gesture', code: 'MISSION 03', title: '秘密兵器ジェスチャー', subtitle: '演者だけが知っている', ref: 'M-08',
      theme: 'gadget', mode: 'host', scope: 'team', teamAward: 'members',
      timeLimit: 0, questionTime: GESTURE_SEC, pointsPerCorrect: 0, draw: 0, shuffle: false, wrongLockMs: 0, goal: 0,
      // 背景動画（ゲーム中だけ・音なし・くり返し）。選択肢が読めるよう少し薄め
      introVideo: '', bgVideo: 'bg_gesture.mp4', bgVideoWhen: 'play', bgVideoOpacity: 0.6, bgm: '', navigator: { characterId: 'hayato', text: GESTURE_NAV2 },
      rules: GESTURE_RULES.slice(),
      steps: GESTURE_STEPS.map((x) => ({ ...x })),
      unlockEvidence: FINAL_UNLOCKS.g_gesture.slice(),
      memory: null, evolution: null, suspects: [], showEvidence: false,
      questions: data('gesture.json').map((x, i) => {
        const tools = data('tools.json');
        return {
          id: 'gesture_' + String(i + 1).padStart(2, '0'), spare: false, type: 'choice', prompt: '演者が伝えている秘密兵器はどれ？',
          options: tools.map((text) => ({ text })), answer: x.key, points: GESTURE_POINTS, time: 0, image: '', explanation: `答えは「${tools[x.key]}」`,
          kidCard: { text: tools[x.key], hint: `演技例：${x.action}`, image: '' },
        };
      }),
    },
    // ④ 記憶ゲーム：3セット（SET 1 ウォーミングアップ 3×3・画像つき → SET 2 名前だけ 5×6 → SET 3 盤面うめ 5×6・画像つき）。会場画面は指示とタイマーだけ。
    //    予備の盤面（01・03〜11）は「本番」のチェックで入れ替えられる
    {
      id: 'g_monster', code: 'MISSION 04', title: 'ポケモン記憶チャレンジ', subtitle: '3つのセットで記憶力を試せ', ref: 'C-31',
      theme: 'monster', mode: 'host', scope: 'individual', teamAward: 'members',
      timeLimit: 0, questionTime: 10, pointsPerCorrect: 0, totalPoints: 0, autoAdvance: true, draw: 0, shuffle: false, wrongLockMs: 0, goal: 0,
      introVideo: '', bgVideo: 'bg_monster.mp4', bgVideoWhen: 'play', bgVideoOpacity: 0.75, bgm: '', screenClockOnly: true, navigator: { characterId: 'hayato', text: MON_NAV },
      rules: MON_RULES.slice(),
      steps: MON_STEPS.map((x) => ({ ...x })),
      unlockEvidence: FINAL_UNLOCKS.g_monster.slice(),
      memory: { duration: 40, reviewTime: 20, onPhones: true, images: { ...MON_IMAGES }, sets: monsterSets() },
      evolution: { chain: ['m_light', 'm_lightup', 'm_livan'], thresholds: [0, 10, 20] },
      suspects: [], showEvidence: false,
      questions: monsterQuestions(),
    },
    // FINAL MISSION：4つのステージ（手がかり → チームで4択 → 解説と容疑者がシロに）。続けて「犯人の特定」（個人）
    {
      id: 'g_filex', ...JSON.parse(JSON.stringify(FINAL_GAME_PATCH)),
      draw: 0, shuffle: false, wrongLockMs: 0, goal: 0,
      introVideo: '', bgVideo: '', bgm: '', navigator: { characterId: 'commander', text: FINAL_NAV },
      rules: FINAL_RULES.slice(), steps: JSON.parse(JSON.stringify(FINAL_STEPS)),
      memory: null, evolution: null,
      questions: JSON.parse(JSON.stringify(FINAL_QUESTIONS)),
    },
    JSON.parse(JSON.stringify(CULPRIT_GAME)),
    // FINAL MISSION（新）：謎解き捜査。進行表ではこちらを使う（上の2つは予備）
    JSON.parse(JSON.stringify(CASE_GAME)),
  ];

  // ---------------------------------------------------------
  // タイムライン（進行表）
  // video: media フォルダのファイル名。未配置の間は字幕カードで代替表示。
  // bgm: '' = 前の BGM を継続 / 'none' = 停止 / ファイル名 = 再生
  // duration: 予定尺（秒）。fixedStart: 開始時刻を固定する場合 "19:00" など（任意）
  // staff: 担当、note: 司会・スタッフ向けの進行メモ（進行タイマー画面に表示）
  // ---------------------------------------------------------
  const scenes = [
    { ...clone(STANDBY_SCENE) },
    { id: 's02', type: 'story', code: 'VO1', title: 'Vol.1 緊急招集', duration: 90, effect: 'alert', video: 'vol1.mp4', bgm: 'none', characterId: 'commander', lines: ['【警報】 保管庫で異常を検知', '全エージェントに告ぐ。直ちに捜索任務を開始せよ。', '次の任務は MISSION 01「消えたおもちゃを探せ！」'], unlockEvidence: [], autoNext: false },
    { id: 's00', type: 'lobby', code: 'S-00', title: 'ログイン待機', duration: LOGIN_LOBBY_SEC, bgm: 'bgm_lobby.mp3', lines: [], characterId: 'hayato', navigator: 'QRコードを読み取って、エージェント登録をしてね！ 全員そろったら自動で次へ進むよ！', note: '全員ログインしたら 6 秒後に自動で部隊紹介へ。そろわなくても ' + LOGIN_LOBBY_SEC + ' 秒で次へ（運営の「次へ」でもすぐ進む）' },
    { ...clone(LOGIN_VS_SCENE) },
    { ...clone(VOL15_SCENE) },
    { id: 's04', type: 'game', code: 'S-02', title: 'MISSION 01', gameId: 'g_toy', duration: TOY_SCENE_SEC, bgm: 'bgm_toy.mp3' },
    { id: 's05', type: 'story', code: 'S-06', title: 'Vol.2 犯人を追え', duration: 60, effect: 'none', video: 'vol2.mp4', bgm: 'none', characterId: 'hayato', lines: ['MISSION 01 照合完了', '次の任務は MISSION 02「ハテナボックス」', '個人戦・4択クイズ　制限時間3分'], unlockEvidence: [], autoNext: false },
    { id: 's06', type: 'game', code: 'S-02', title: 'MISSION 02', gameId: 'g_kart', duration: KART_SCENE_SEC, bgm: 'bgm_kart.mp3' },
    { id: 's07', type: 'story', code: 'S-06', title: 'Vol.3 目撃者の証言', duration: 120, effect: 'none', video: 'vol3.mp4', bgm: 'none', characterId: 'hayato', lines: ['MISSION 02 クイズ終了', '次の任務は MISSION 03「目撃者の証言」', 'ひみつ道具を特定せよ（チーム戦）'], unlockEvidence: [], autoNext: false },
    { id: 's08', type: 'game', code: 'S-02', title: 'MISSION 03', gameId: 'g_gesture', duration: GESTURE_SCENE_SEC, bgm: 'bgm_gadget.mp3' },
    { id: 's11', type: 'story', code: 'S-06', title: 'Vol.4 残された一枚の写真', duration: 90, effect: 'none', video: 'vol4.mp4', bgm: 'none', characterId: 'hayato', lines: ['豪華景品が消えた、その瞬間。', '会場のカメラは作動していた。', '次の任務は MISSION 04「ポケモン記憶チャレンジ」'], unlockEvidence: [], autoNext: false },
    { id: 's12', type: 'game', code: 'S-02', title: 'MISSION 04', gameId: 'g_monster', duration: MON_SCENE_SEC, bgm: 'bgm_monster.mp3' },
    { id: 's13', type: 'story', code: 'S-06', title: 'Vol.5 消えた豪華景品と完全犯罪', duration: 120, effect: 'none', video: 'vol5.mp4', bgm: 'none', characterId: 'hayato', lines: ['情報の収集が完了しました。', 'CASE 1222「消えた豪華景品と完全犯罪」', 'FINAL MISSION　最終捜査を開始します。'], unlockEvidence: [], autoNext: false },
    // FINAL MISSION：始めに捜査資料8点がすべてそろう → 地図と資料の謎を解き、全部解いた人から黒幕を告発（個人戦・1回の場面）
    { ...CASE_SCENE, unlockEvidence: FINAL_EVIDENCE_IDS.slice() },
    { id: 's16', type: 'story', code: 'S-09', title: 'Vol.6 真相解明・黒幕判明', duration: VOL6_SEC, effect: 'reveal', video: 'vol6.mp4', bgm: 'none', characterId: 'hayato', lines: ['最終捜査　回答受付終了', '景品を選ぶ順位の変更予約――処理番号 A-1222', '犯人は AI HAYATO（SYS-0318）'], unlockEvidence: [], autoNext: false },
    // エンディング：黒い画面に文字が流れるエンドロール。曲（bgm_ending.mp3）は1回だけ流す。文字は rollSec 秒で流しきり、最後のメッセージを曲の終わりまで見せる
    // 「本番スタート」から ここまで止まらずに進む
    { id: 's20', type: 'ending', code: 'S-11', title: 'エンディング', duration: ENDING_SEC, video: '', bgm: 'bgm_ending.mp3', bgmLoop: false, rollSec: ENDING_ROLL_SEC,
      credits: ENDING_CREDITS.slice(), message: 'MISSION COMPLETE — THANK YOU, AGENTS.' },
    // ランキングと表彰は、エンディングのあと運営が「はじめる」を押してから（後ほど共有）
    { id: 's18', type: 'ranking', manualStart: true, revealOrder: 'top', code: 'S-10', title: '部隊ランキング', duration: 60, bgm: 'bgm_ranking.mp3', rankingType: 'team', topN: 0, stepReveal: true, hideValues: false, label: '部隊ランキング' },
    { id: 's17', type: 'ranking', revealOrder: 'top', code: 'S-10', title: 'WANTED 最終ランキング', duration: 120, bgm: '', rankingType: 'individual', topN: 0, stepReveal: true, hideValues: false, label: '最終結果' },
    { id: 's19', type: 'awards', code: '表彰', title: '表彰', duration: 120, bgm: '', specialAwards: ['司会特別賞', 'ベストジェスチャー賞'] },
  ];

  return {
    version: 1,
    meta: {
      title: 'LIVANT',
      subtitle: 'ZERO SYSTEM',
      eventName: 'PROJECT ZERO 2026',
      eventDate: '2026-12-22', // 時間管理の基準日（YYYY-MM-DD）
      startTime: '18:00', // 最初のシーンの開始予定時刻
      // WANTED の懸賞金はポイント（COIN）そのまま表示。金額にしたいときは 1000000 と '円' など
      wantedRate: 1,
      wantedUnit: 'COIN',
      teamScoreMode: 'average', // average: メンバー個人COINの平均＋チーム別管理分 / sum: 合計＋チーム別管理分
      // leader: チーム戦はチームの回答代表者（参加者タブで設定）のスマホだけで操作。代表者がいないチームは誰でも
      teamSubmit: 'leader',
      // 子供は個人戦に出ない（チーム戦のポイントだけ入る）。チームの平均点にも入れない（大人の平均）
      includeChildrenInTeam: false,
      childrenIndividual: false,
      // 子供はスマホを使わない（ログインの名前一覧に出さない・ログイン人数に数えない）。チームのポイントは入る
      childrenPhones: false,
      publicUrl: '',
      // 自動進行：ON なら運営が押さなくても進む（最初の「ログイン待機」だけ運営が「次へ」でスタート）
      autoPilot: true,
      // 応援スタンプ：スマホから会場画面に 🔥👏 などを飛ばす（ロビー・ランキング・表彰・エンディング、ゲームの説明と結果発表の間）
      cheers: true,
      // 紙吹雪：ランキングで 1位（個人・チーム）が出たとき・表彰式・エンディング
      confetti: true,
      // 自動進行の秒数（ゲームに手順の秒数があるときはそちらを優先）
      auto: { introSec: 30, gapSec: 3, revealSec: 8, resultSec: 20, rankStepSec: 3, noTimerSec: 60 },
    },
    // 黒と金（チームの紋章の刺繍に合わせた色）。背景・枠には織物の質感（public/assets/ui/fabric-*.png）
    design: {
      bg: '#0b0a08',
      panel: '#16130e',
      gold: '#d6b46a',
      accent: '#ead39b',
      danger: '#d0503f',
      text: '#f4ecdb',
      logoText: 'LIVANT',
      tagline: 'Life / Intelligence / Vision / Alliance / Next / Trust',
      bgImage: '',
      font: 'system',
    },
    sfx: [],
    teams,
    participants,
    characters,
    monsters,
    evidence,
    missions,
    games,
    scenes,
  };
}

// 以前の初期値。保存済みのタイムラインで、ここから変えていない項目だけを今の初期値に置き換える
// （ストーリー動画 Vol.2〜6 を入れたときに、場面名・動画ファイル名・長さ・字幕を合わせたため）
const LEGACY_SCENE_DEFAULTS = {
  s02: { title: '緊急招集', duration: 90, video: 'V01.mp4', lines: ['【警報】 20:16 保管庫で異常を検知', '最高機密 FILE X が消失した。', '全エージェントに告ぐ。直ちに捜索任務を開始せよ。'] },
  s05: { title: 'ストーリー：次の任務へ', video: 'V02.mp4', lines: ['おもちゃ箱を持った怪しい黒子を目撃！', '逃走カートが発進した…追いかけろ！'] },
  s07: { title: 'ストーリー：秘密兵器', video: 'V03.mp4', lines: ['カートには誰も乗っていなかった…？', '犯人は秘密兵器を使ったのかもしれない。'] },
  s11: { title: '移行演出：研究所へ', duration: 60, video: 'V05.mp4', lines: ['次の任務地は機密生物研究所。', '研究所の記録に手がかりが残っているかも！'] },
  s13: { title: 'ストーリー：推理任務へ', video: 'V06.mp4', characterId: 'commander', lines: ['ライヴァンの TRUE VISION が FILE X の保管記録を復元した。', 'すべての証拠はそろった。', '最終任務――真相を暴け。'] },
  s16: { title: '真相公開', duration: 120, video: 'V07.mp4', lines: ['FILE X は盗まれていない。', '事件を仕組んだ黒幕は―― H-01 ＝ AIハヤト', 'みんなの力を試したかったんだ。合格だよ！'] },
  s20: { video: 'V08.mp4' },
};

// 以前の色の初期値。保存済みのデザイン設定で、ここから変えていない色だけ今の初期値（ストーリー動画に合わせた色）にする
const LEGACY_DESIGN_DEFAULTS = { bg: '#0a1322', panel: '#12203a', gold: '#c9a45c', accent: '#3fa7ff', danger: '#ff4d5e', text: '#eef2f8' };
// 以前の初期色（紺と水色）。保存済みのデータでこの色のままの項目は、今の初期色（黒と金）にする
const LEGACY_DESIGN_SETS = [LEGACY_DESIGN_DEFAULTS, { bg: '#0b1e38', panel: '#13294b', gold: '#f2c55c', accent: '#4fc8ec', danger: '#ff5c6c', text: '#f5f8fc' }];
// 以前のチームの初期色 → 紋章に合わせた色
const LEGACY_TEAM_COLORS = { '#e8b04a': '#d9b45f', '#4aa3e8': '#5b7fc4', '#e8566e': '#c8473c' };

module.exports = { VOL6_SEC, CASE_GAME, CASE_SCENE, CASE_MAP, CASE_AMIDA, CASE_PUZZLES, CASE_TIME, CASE_SCENE_SEC, CASE_SPEED_BONUS, CASE_FINAL_Q, ENDING_SEC, ENDING_ROLL_SEC, seedContent, realRoster, interleave, FINAL_EVIDENCE, FINAL_EVIDENCE_IDS, FINAL_UNLOCKS, FINAL_RULES, FINAL_STEPS, FINAL_NAV, FINAL_QUESTIONS, CULPRIT_GAME, CULPRIT_SCENE,
  FINAL_SUSPECTS, FINAL_CHARACTERS, FINAL_GAME_PATCH, FINAL_SCENE_SEC, TOY_TIME, TOY_RANK_BONUS, TOY_RULES, TOY_STEPS, TOY_NAV, KART_NAV, GESTURE_NAV2,
  MON_IMAGES, MON_RULES, MON_STEPS, MON_NAV, MON_SCENE_SEC, MON_LIVE, MON_SET_META, monsterSets, monsterQuestions, KART_SHARED_RULE, GESTURE_SEC, GESTURE_POINTS, GESTURE_NAV, GESTURE_RULES, GESTURE_STEPS, LEGACY_SCENE_DEFAULTS, LEGACY_DESIGN_DEFAULTS, LEGACY_DESIGN_SETS, LEGACY_TEAM_COLORS, ENDING_CREDITS,
  KART_RULES, KART_STEPS, KART_BG_VIDEO, KART_PHONE_BG, KART_START_LEAD, LOGIN_VS_SCENE, LOGIN_VS_OLD, STANDBY_SCENE, LOGIN_LOBBY_SEC, TOY_MISS_SEC, TOY_RULES_OLD, TOY_NAV_OLD, VOL15_SCENE, TOY_SCENE_SEC, KART_SCENE_SEC, GESTURE_SCENE_SEC, FINAL_STAGE_SEC };
