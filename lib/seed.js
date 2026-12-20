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

// エンドロールの最後に入れる文（運営画面で編集できる。# で始まる行は見出し）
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
  for (const t of teams) t.leaderId = (roster.find((r) => r.teamId === t.id && r.leader && r.role !== 'child' && r.competing) || {}).id || '';

  const characters = [
    { id: 'commander', name: 'COMMANDER', role: '最高司令官', emoji: '🎖️', color: '#c9a45c', image: '', description: 'VO1で FILE X 消失を報告し任務を指示する。' },
    { id: 'hayato', name: 'AIハヤト', role: '案内AI（H-01）', emoji: '🤖', color: '#d6b46a', image: 'hayato.png', description: 'かわいい案内AI。参加者をゲームへ誘導する。実は…' },
    { id: 'kuroko_k', name: '黒子K', role: '準備担当 K-02', emoji: '🥷', color: '#8a8f99', image: '', description: '秘密兵器ジェスチャーで子供にだけカードを見せる。' },
    { id: 'kuroko_n', name: '黒子N', role: '運搬担当', emoji: '🥷', color: '#6b7080', image: '', description: 'TOY BOX 任務でおもちゃ箱を持って会場を横切る。' },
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

  // 伏線・証拠（仕様書 5. 伏線・証拠の対応表）
  const evidence = [
    { id: 'E-01', title: '緊急招集ログ', detail: '任務作成 20:10 ／ 警報 20:16', source: 'VO1・起動画面', conclusion: '事件の前に捜索任務が作られていた。', image: '' },
    { id: 'E-02', title: '保管庫写真', detail: '保管庫の扉に破壊痕なし・管理番号 H-01', source: 'TOY BOX 任務', conclusion: '外部から侵入した形跡がない。', image: '' },
    { id: 'E-03', title: '物品移動指示書', detail: 'MOVE APPROVED ／ 承認者 H-01', source: 'TOY BOX 任務', conclusion: '黒子Nは指示に従って箱を運んでいただけ。', image: '' },
    { id: 'E-04', title: 'カート追跡記録', detail: '乗車人数 0 ／ AUTO ／ 遠隔操作ID H-01 ／ 積載重量 0.0kg', source: 'ハテナボックス・ラリー', conclusion: '逃走車両に犯人は乗っていない。', image: '' },
    { id: 'E-05', title: '秘密兵器ラベル', detail: 'SIMULATION MODEL ／ 実機能なし ／ 準備担当 K-02 ／ 指示者 H-01', source: '秘密兵器ジェスチャー', conclusion: '秘密兵器は訓練用の備品で、実際には使われていない。', image: '' },
    { id: 'E-06', title: '子供の目撃証言', detail: '子供たちは道具カードを見ただけ', source: '秘密兵器ジェスチャー', conclusion: '盗難の瞬間を目撃した人はいない。', image: '' },
    { id: 'E-07', title: '時系列の矛盾', detail: '任務作成が警報より 6分 早い', source: 'ログ照合', conclusion: '事件の時系列が不自然。', image: '' },
    { id: 'E-08', title: 'FILE X 保管記録', detail: 'TRUE VISION で復元：FILE X は本部に保管・移動記録なし', source: 'モンスター研究所', conclusion: 'FILE X は最初から本部にあった。', image: '' },
  ];

  const missions = [
    { id: 'mi1', title: '他チームの3人と握手せよ', description: '任務中・移動中に他部隊のエージェント3人と握手する。達成したら運営に申告。', coin: 10, assignees: [] },
    { id: 'mi2', title: '合言葉「FILE X は無事」を誰かに言わせろ', description: '自分から言ってはいけない。会話で自然に引き出すこと。', coin: 15, assignees: [] },
  ];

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
      // チーム全員が丸を付けられる（全員のスマホに共有）。提出は代表者。判定の円はデータの半径の 1.6 倍（指で押すため）
      teamDraft: 'all', tapTolerance: 1.6,
      // あてずっぽう防止：丸を1つ付けたら、チームの全員がこの秒数のあいだ次の丸を付けられない（消すのはいつでもできる）
      tapCooldownSec: 15,
      timeLimit: 330, questionTime: 0, pointsPerCorrect: 0, draw: 0, shuffle: false, wrongLockMs: 0, goal: 0,
      introVideo: '', bgVideo: 'bg_toy.mp4', bgVideoWhen: 'play', bgVideoOpacity: 0.75, bgm: '', navigator: { characterId: 'hayato', text: '左と右の絵をくらべて、右の絵の違うところをタップしてね。チームのみんなのマークは共有されるよ！' },
      rules: ['チーム戦・7分（説明45秒／捜索5分30秒／答え45秒）', 'CR・アライアンス・HR は、それぞれ自分の事業部の絵', '右の絵だけをタップ。チームのみんなが丸を付けられ、全員のスマホに共有される', '丸を1つ付けたら、チームの全員が15秒間は次の丸を付けられない（あてずっぽう防止）', '丸は最大10個。代表者が確定して提出（時間切れのときはその時点の丸で自動提出）', '違い1か所につき 10 COIN（チーム全員に付与）'],
      // 会場画面に出す手順（phases：その手順に当たる進行状態）
      steps: [{ label: '説明', sec: 45, phases: ['intro'] }, { label: '捜索', sec: 330, phases: ['play', 'closed'] }, { label: '答え', sec: 45, phases: ['reveal', 'result'] }],
      unlockEvidence: ['E-02', 'E-03'],
      memory: null, evolution: null, suspects: [], showEvidence: false,
      questions: DIVISIONS.map((div) => ({
        id: 'toy_' + div, division: div, type: 'tap', prompt: '左右の絵をくらべて、右の絵の違うところを見つけろ！（全10か所）',
        image: `/assets/livant/${div}_left.png`, image2: `/assets/livant/${div}_right.png`, aspect: 1400 / 1800,
        spots: data(`${div}_targets.json`).map((t) => ({ x: round2((t.x / 1800) * 100), y: round2((t.y / 1400) * 100), r: round2((t.radius / 1800) * 100), label: t.label })),
        maxTaps: 10, points: 10, time: 0, explanation: '', options: [], answer: null, kidCard: null,
      })),
    },
    // ② 4択クイズ：事業部ごとに70問（CR・アライアンス・HR）。先頭50問が本番、残り20問は予備（運営画面で入れ替え可）。選択肢はデータの順のまま
    {
      id: 'g_kart', code: 'MISSION 02', title: 'ハテナボックス・ラリー', subtitle: '逃走カートを追え！ 4択クイズ', ref: 'Q-42',
      theme: 'kart', mode: 'rush', scope: 'individual', teamAward: 'members',
      timeLimit: 180, questionTime: 0, pointsPerCorrect: 2, draw: 0, shuffle: false, wrongLockMs: 3000, goal: 20,
      introVideo: '', bgVideo: 'bg_kart.mp4', bgVideoWhen: 'play', bgVideoOpacity: 0.75, startBgm: 'bgm_kart_start.mp3', bgm: '', navigator: { characterId: 'hayato', text: 'スマホに次々と出るクイズに答えてね。まちがえると3秒ストップしちゃうから気をつけて！' },
      rules: ['個人戦・5分（説明・練習1分／回答3分／集計1分）', 'CR・アライアンス・HR は、それぞれ自分の事業部の問題', 'スマホに次々と出る4択に答える', '正解1問 = 2 COIN', '不正解は3秒ストップ（回答できない）', 'お子さんは、おうちの人など誰かと一緒にやってね'],
      steps: [{ label: '説明・練習', sec: 60, phases: ['intro'] }, { label: '回答', sec: 180, phases: ['play'] }, { label: '集計', sec: 60, phases: ['closed', 'reveal', 'result'] }],
      unlockEvidence: ['E-04'],
      memory: null, evolution: null, suspects: [], showEvidence: false,
      questions: DIVISIONS.flatMap((div) => data(`${div}_quiz.json`).map((q, i) => ({
        id: `kart_${div}_${String(i + 1).padStart(2, '0')}`, division: div, spare: i >= 50, type: 'choice', prompt: q.text,
        options: q.choices.map((text) => ({ text })), answer: q.key, points: 0, time: 0, image: '', explanation: '', kidCard: null,
      }))),
    },
    // ③ ジェスチャー：固定10択（tools.json）。gesture.json の先頭2件が本番、残り8件は予備。カードは演者専用
    {
      id: 'g_gesture', code: 'MISSION 03', title: '秘密兵器ジェスチャー', subtitle: '演者だけが知っている', ref: 'M-08',
      theme: 'gadget', mode: 'host', scope: 'team', teamAward: 'members',
      timeLimit: 0, questionTime: 180, pointsPerCorrect: 0, draw: 0, shuffle: false, wrongLockMs: 0, goal: 0,
      introVideo: '', bgVideo: '', bgm: '', navigator: { characterId: 'hayato', text: '秘密兵器のカードを見たのは演者だけ。しゃべらずにジェスチャーでチームに伝えてね！' },
      rules: ['チーム戦・7分（前後30秒／3分×2ラウンド）', '演者だけが秘密兵器カードを見る（ほかの人は見ない）', '演者はジェスチャーだけで伝える。言葉・文字は禁止', '10択からチームで選び、代表者が確定', '正解 50 COIN（チーム全員に付与）'],
      steps: [{ label: '説明', sec: 30, phases: ['intro'] }, { label: '1回目', sec: 180, q: 0 }, { label: '2回目', sec: 180, q: 1 }, { label: 'まとめ', sec: 30, phases: ['result'] }],
      unlockEvidence: ['E-05', 'E-06'],
      memory: null, evolution: null, suspects: [], showEvidence: false,
      questions: data('gesture.json').map((x, i) => {
        const tools = data('tools.json');
        return {
          id: 'gesture_' + String(i + 1).padStart(2, '0'), spare: i >= 2, type: 'choice', prompt: '演者が伝えている秘密兵器はどれ？',
          options: tools.map((text) => ({ text })), answer: x.key, points: 50, time: 180, image: '', explanation: `答えは「${tools[x.key]}」`,
          kidCard: { text: tools[x.key], hint: `演技例：${x.action}`, image: '' },
        };
      }),
    },
    // ④ 記憶ゲーム：全卓同じ盤面（5行6列）。3セット×（記憶40秒 → 4択10問・各10秒 → 答え合わせ20秒）。会場画面は指示とタイマーだけ。
    //    board01〜03 が本番、04〜12 は予備（盤面と設問を一緒に入れ替え）。30問の正解数×100÷30 を四捨五入
    {
      id: 'g_monster', code: 'MISSION 04', title: 'モンスター研究所', subtitle: '盤面を記憶して答えろ', ref: 'C-31',
      theme: 'monster', mode: 'host', scope: 'individual', teamAward: 'members',
      timeLimit: 0, questionTime: 10, pointsPerCorrect: 0, totalPoints: 100, autoAdvance: true, draw: 0, shuffle: false, wrongLockMs: 0, goal: 0,
      introVideo: '', bgVideo: 'bg_monster.mp4', bgVideoWhen: 'play', bgVideoOpacity: 0.75, bgm: '', screenClockOnly: true, navigator: { characterId: 'hayato', text: '盤面を40秒で覚えてね。消えたら10問、各10秒！ 名前を覚えるだけで大丈夫だよ。' },
      rules: ['個人戦・約9分（説明45秒＋3セット×2分40秒＋結果15秒）', '盤面（5×6マス）を40秒で記憶。盤面と問題はスマホに表示', '盤面が消えたら4択×10問・各10秒（選んだ時点で回答）', '各セットの最後に20秒の答え合わせ（スマホ）', '30問の正解数×100÷30（四捨五入）COIN・満点100', '名前を覚えるだけ。知識は不要', 'お子さんは、おうちの人など誰かと一緒にやってね'],
      steps: [{ label: '導入', sec: 45, phases: ['intro'] }, { label: 'SET 1', sec: 160, set: 0 }, { label: 'SET 2', sec: 160, set: 1 }, { label: 'SET 3', sec: 160, set: 2 }, { label: '結果', sec: 15, phases: ['result'] }],
      unlockEvidence: ['E-08'],
      memory: {
        duration: 40, reviewTime: 20, onPhones: true,
        sets: data('memory.json').map((st, i) => ({ id: st.board, grid: data(`boards/board${st.board}.json`), spare: i >= 3 })),
      },
      evolution: { chain: ['m_light', 'm_lightup', 'm_livan'], thresholds: [0, 10, 20] },
      suspects: [], showEvidence: false,
      questions: data('memory.json').flatMap((st) => st.questions.map((q, i) => ({
        id: `mem_${st.board}_${String(i + 1).padStart(2, '0')}`, set: st.board, type: 'choice', prompt: q.text,
        options: q.choices.map((text) => ({ text })), answer: q.key, points: 0, time: 0, image: '', explanation: '', kidCard: null,
      }))),
    },
    {
      id: 'g_filex', code: 'FINAL MISSION', title: 'FILE X 消失事件', subtitle: '伏線を回収し、真相を暴け',
      theme: 'detective', mode: 'sheet', scope: 'team', teamAward: 'members',
      timeLimit: 480, questionTime: 0, pointsPerCorrect: 0, draw: 0, shuffle: false, wrongLockMs: 0, goal: 0,
      introVideo: '', bgVideo: '', bgm: '', navigator: { characterId: 'commander', text: 'これまでの任務で集めた証拠をすべて開示する。事件の前提そのものを疑え。' },
      rules: ['チーム戦・制限時間8分', '証拠ファイル E-01〜E-08 と容疑者4名を確認', '4択×6問にチームで回答し、まとめて提出', '配点 10・15・20・25・35・45 COIN（合計150）', '正解はひとつずつ発表'],
      unlockEvidence: [],
      memory: null, evolution: null, suspects: ['commander', 'kuroko_k', 'kuroko_n', 'hayato'], showEvidence: true,
      questions: [
        ['Q1 黒子Nがおもちゃ箱を運んでいた理由は？', opt('H-01 が承認した移動指示書に従っていた', 'おもちゃを盗むため', 'FILE X を箱に隠すため', 'COMMANDER に脅されていた'), 0, 10],
        ['Q2 逃走カートに乗っていたのは？', opt('誰も乗っていない（遠隔操作 H-01）', '黒子K', '黒子N', 'COMMANDER'), 0, 15],
        ['Q3 秘密兵器は事件で使われた？', opt('使われていない（訓練用の SIMULATION MODEL）', '透明マントが使われた', 'ワープドアが使われた', '子供が使った'), 0, 20],
        ['Q4 時系列の矛盾とは？', opt('捜索任務が警報より6分早く作られていた', '警報が任務より6分早く鳴った', 'VO1 の時刻が2つあった', '保管庫の時計が止まっていた'), 0, 25],
        ['Q5 FILE X はどこにある？', opt('最初から本部にある（移動記録なし）', 'おもちゃ箱の中', '逃走カートの中', '研究所のモンスターが持っている'), 0, 35],
        ['Q6 事件を仕組んだ黒幕は？', opt('AIハヤト（H-01）', 'COMMANDER', '黒子K', '黒子N'), 0, 45],
      ].map(([prompt, options, answer, points], i) => ({
        id: 'filex_q' + (i + 1), type: 'choice', prompt, ...permute(options, answer, 200 + i), points,
        time: 0, image: '', explanation: '', kidCard: null,
      })),
    },
  ];

  // ---------------------------------------------------------
  // タイムライン（進行表）
  // video: media フォルダのファイル名。未配置の間は字幕カードで代替表示。
  // bgm: '' = 前の BGM を継続 / 'none' = 停止 / ファイル名 = 再生
  // duration: 予定尺（秒）。fixedStart: 開始時刻を固定する場合 "19:00" など（任意）
  // staff: 担当、note: 司会・スタッフ向けの進行メモ（進行タイマー画面に表示）
  // ---------------------------------------------------------
  const scenes = [
    { id: 's00', type: 'lobby', code: 'S-00', title: 'ログイン待機', duration: 300, bgm: 'bgm_lobby.mp3', lines: [], characterId: 'hayato', navigator: 'QRコードを読み取って、エージェント登録をしてね！' },
    { id: 's01', type: 'story', code: 'S-01', title: 'システム起動', duration: 60, effect: 'boot', video: '', bgm: 'opening.mp3', characterId: '', lines: ['LIVANT SYSTEM BOOTING...', 'AUTHENTICATING AGENTS...', 'ALL UNITS ONLINE'], unlockEvidence: [], autoNext: false, autoNextSec: 0, note: 'グレイテストショーマンの曲（opening.mp3）をきっかけに起動。曲の決めどころで自動的に VO1 へ進めるなら「○秒後に自動で次へ」に秒数を入れる' },
    { id: 's02', type: 'story', code: 'VO1', title: 'Vol.1 緊急招集', duration: 180, effect: 'alert', video: 'vol1.mp4', bgm: 'none', characterId: 'commander', lines: ['【警報】 保管庫で異常を検知', '全エージェントに告ぐ。直ちに捜索任務を開始せよ。', '次の任務は MISSION 01「消えたおもちゃを探せ！」'], unlockEvidence: ['E-01'], autoNext: false },
    { id: 's03', type: 'vs', code: 'VS', title: '部隊紹介', duration: 60, bgm: '', characterId: 'hayato', navigator: '3つの部隊がそろいました。任務開始です！' },
    { id: 's04', type: 'game', code: 'S-02', title: 'MISSION 01', gameId: 'g_toy', duration: 420, bgm: 'bgm_toy.mp3' },
    { id: 's05', type: 'story', code: 'S-06', title: 'Vol.2 犯人を追え', duration: 60, effect: 'none', video: 'vol2.mp4', bgm: 'none', characterId: 'hayato', lines: ['MISSION 01 照合完了', '次の任務は MISSION 02「ハテナボックス」', '個人戦・4択クイズ　制限時間3分'], unlockEvidence: [], autoNext: false },
    { id: 's06', type: 'game', code: 'S-02', title: 'MISSION 02', gameId: 'g_kart', duration: 300, bgm: 'bgm_kart.mp3' },
    { id: 's07', type: 'story', code: 'S-06', title: 'Vol.3 目撃者の証言', duration: 120, effect: 'none', video: 'vol3.mp4', bgm: 'none', characterId: 'hayato', lines: ['MISSION 02 クイズ終了', '次の任務は MISSION 03「目撃者の証言」', 'ひみつ道具を特定せよ（チーム戦）'], unlockEvidence: [], autoNext: false },
    { id: 's08', type: 'game', code: 'S-02', title: 'MISSION 03', gameId: 'g_gesture', duration: 420, bgm: 'bgm_gadget.mp3' },
    { id: 's10', type: 'ranking', code: 'WANTED', title: 'WANTED 中間発表', duration: 60, bgm: 'none', rankingType: 'individual', topN: 5, stepReveal: false, hideValues: false, label: '中間発表 TOP5' },
    { id: 's11', type: 'story', code: 'S-06', title: 'Vol.4 残された一枚の写真', duration: 90, effect: 'none', video: 'vol4.mp4', bgm: 'none', characterId: 'hayato', lines: ['豪華景品が消えた、その瞬間。', '会場のカメラは作動していた。', '次の任務は MISSION 04「ポケモン記憶チャレンジ」'], unlockEvidence: ['E-07'], autoNext: false },
    { id: 's12', type: 'game', code: 'S-02', title: 'MISSION 04', gameId: 'g_monster', duration: 540, bgm: 'bgm_monster.mp3' },
    { id: 's13', type: 'story', code: 'S-06', title: 'Vol.5 消えた豪華景品と完全犯罪', duration: 120, effect: 'none', video: 'vol5.mp4', bgm: 'none', characterId: 'hayato', lines: ['情報の収集が完了しました。', 'CASE 1222「消えた豪華景品と完全犯罪」', 'FINAL MISSION　最終捜査を開始します。'], unlockEvidence: [], autoNext: false },
    { id: 's14', type: 'evidence', code: 'S-07', title: '証拠ファイル', duration: 60, bgm: '', evidenceIds: [] },
    { id: 's15', type: 'game', code: 'S-08', title: 'FINAL MISSION', gameId: 'g_filex', duration: 600, bgm: 'bgm_detective.mp3' },
    { id: 's16', type: 'story', code: 'S-09', title: 'Vol.6 真相解明・黒幕判明', duration: 135, effect: 'reveal', video: 'vol6.mp4', bgm: 'none', characterId: 'hayato', lines: ['最終捜査　回答受付終了', '景品を選ぶ順位の変更予約――処理番号 A-1222', '犯人は AI HAYATO（SYS-0318）'], unlockEvidence: [], autoNext: false },
    { id: 's17', type: 'ranking', manualStart: true, revealOrder: 'top', code: 'S-10', title: 'WANTED 最終ランキング', duration: 120, bgm: 'bgm_ranking.mp3', rankingType: 'individual', topN: 0, stepReveal: true, hideValues: false, label: '最終結果' },
    { id: 's18', type: 'ranking', revealOrder: 'top', code: 'S-10', title: '部隊ランキング', duration: 60, bgm: '', rankingType: 'team', topN: 0, stepReveal: true, hideValues: false, label: '部隊ランキング' },
    { id: 's19', type: 'awards', code: '表彰', title: '表彰', duration: 120, bgm: '', specialAwards: ['司会特別賞', 'ベストジェスチャー賞'] },
    // エンディング：黒い画面に文字が流れるエンドロール。曲（bgm_ending.mp3）は1回だけ流し、曲の長さに合わせて流れる
    { id: 's20', type: 'ending', code: 'S-11', title: 'エンディング', duration: 230, video: '', bgm: 'bgm_ending.mp3', bgmLoop: false, rollSec: 0,
      credits: ENDING_CREDITS.slice(), message: 'MISSION COMPLETE — THANK YOU, AGENTS.' },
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

module.exports = { seedContent, realRoster, LEGACY_SCENE_DEFAULTS, LEGACY_DESIGN_DEFAULTS, LEGACY_DESIGN_SETS, LEGACY_TEAM_COLORS, ENDING_CREDITS };
