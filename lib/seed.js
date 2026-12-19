'use strict';
// =============================================================
// 初期コンテンツ（LIVANT イベント進行・ゲーム仕様書 準拠のたたき台）
// すべて運営画面から編集できる。ここはリセット時の初期値。
// ※ 参加者は公開リポジトリのため仮名。運営画面「参加者」→「名簿インポート」で本番名簿を貼り付ける。
// =============================================================

const opt = (...texts) => texts.map((text) => ({ text }));

// 秘密兵器カード10種（イラストは media-default/card_*.svg に同梱。tools/art/make_cards.py で生成）
const GADGETS = [
  ['ジェットブーツ', 'card_jetboots.svg'], ['ワープドア', 'card_warpdoor.svg'], ['透明マント', 'card_cloak.svg'],
  ['縮小ライト', 'card_shrinklight.svg'], ['タイムウォッチ', 'card_timewatch.svg'], ['翻訳マイク', 'card_mic.svg'],
  ['ロボットハンド', 'card_robothand.svg'], ['望遠ゴーグル', 'card_goggles.svg'], ['お手紙ドローン', 'card_drone.svg'],
  ['ふくらむ風船ガム', 'card_bubblegum.svg'],
];
const gadgets = () => GADGETS.map(([text, image]) => ({ text, image }));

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

function seedContent() {
  const teams = [
    { id: 'tA', name: '東京一家', unit: 'LION', color: '#e8b04a', leaderId: '' },
    { id: 'tB', name: '福岡BOYZ', unit: 'WOLF', color: '#4aa3e8', leaderId: '' },
    { id: 'tC', name: 'AAガールズ', unit: 'PHOENIX', color: '#e8566e', leaderId: '' },
  ];

  // 仮の参加者（チーム人数 6・4・6、競技対象外の乳児を含む構成を再現）
  const sample = [
    ['tA', 'エージェントA1', 'adult', true], ['tA', 'エージェントA2', 'adult', true], ['tA', 'エージェントA3', 'adult', true],
    ['tA', 'エージェントA4', 'adult', true], ['tA', 'ジュニアA5', 'child', true], ['tA', 'ベビーA6', 'child', false],
    ['tB', 'エージェントB1', 'adult', true], ['tB', 'エージェントB2', 'adult', true], ['tB', 'エージェントB3', 'adult', true],
    ['tB', 'ジュニアB4', 'child', true],
    ['tC', 'エージェントC1', 'adult', true], ['tC', 'エージェントC2', 'adult', true], ['tC', 'エージェントC3', 'adult', true],
    ['tC', 'エージェントC4', 'adult', true], ['tC', 'ジュニアC5', 'child', true], ['tC', 'ベビーC6', 'child', false],
  ];
  const participants = sample.map(([teamId, name, role, competing], i) => ({
    id: 'p' + String(i + 1).padStart(2, '0'),
    token: null, // store 側で自動生成
    agentId: 'LV-' + String(i + 1).padStart(3, '0'),
    name,
    teamId,
    role,
    competing,
    title: '',
    avatar: '',
    photo: '',
  }));

  const characters = [
    { id: 'commander', name: 'COMMANDER', role: '最高司令官', emoji: '🎖️', color: '#c9a45c', image: '', description: 'VO1で FILE X 消失を報告し任務を指示する。' },
    { id: 'hayato', name: 'AIハヤト', role: '案内AI（H-01）', emoji: '🤖', color: '#58d3ff', image: '', description: 'かわいい案内AI。参加者をゲームへ誘導する。実は…' },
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
    { id: 'E-07', title: '時系列の矛盾', detail: '任務作成が警報より 6分 早い', source: '中間ストーリー', conclusion: '事件の時系列が不自然。', image: '' },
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
    {
      id: 'g_toy', code: 'MISSION 01', title: '消えたおもちゃ', subtitle: 'TOY BOX 間違い探し',
      theme: 'toy', mode: 'sheet', scope: 'team', teamAward: 'members',
      timeLimit: 300, questionTime: 0, pointsPerCorrect: 0, draw: 0, shuffle: false, wrongLockMs: 0, goal: 0,
      introVideo: '', bgm: '', navigator: { characterId: 'hayato', text: '保管庫のおもちゃが消えちゃった！ 「前」と「後」の写真をくらべて、ちがうところを見つけてね。' },
      rules: ['チーム戦・制限時間5分', 'スマホの「後」の写真で、違うところをタップ', '1か所見つけるごとに 10 COIN（チーム全員に付与）', 'タップできる回数には上限あり。よく相談して！'],
      unlockEvidence: ['E-02', 'E-03'],
      memory: null, evolution: null, suspects: [], showEvidence: false,
      questions: [
        {
          id: 'toy_q1', type: 'tap', prompt: '保管庫の「前」と「後」— 違うところを全部見つけろ！',
          image: 'toy_before.svg', image2: 'toy_after.svg', aspect: 0.75,
          spots: [
            { x: 12.5, y: 21, r: 8, label: 'ロボットが消えている' },
            { x: 12.5, y: 46.7, r: 6, label: 'ボールの色' },
            { x: 60, y: 18.5, r: 8, label: '時計の時刻（20:10→20:16）' },
            { x: 26.3, y: 84.2, r: 12, label: 'おもちゃ箱が消えている' },
            { x: 60.8, y: 85.8, r: 9, label: '移動指示書（MOVE APPROVED）' },
          ],
          maxTaps: 8, points: 10, time: 0, explanation: '扉に破壊痕はなし。そして床には「MOVE APPROVED／承認者 H-01」の移動指示書…。', options: [], answer: null, kidCard: null,
        },
      ],
    },
    {
      id: 'g_kart', code: 'MISSION 02', title: 'ハテナボックス・ラリー', subtitle: '逃走カートを追え！ 4択なぞなぞ',
      theme: 'kart', mode: 'rush', scope: 'individual', teamAward: 'members',
      timeLimit: 180, questionTime: 0, pointsPerCorrect: 5, draw: 0, shuffle: true, wrongLockMs: 2000, goal: 15,
      introVideo: '', bgm: '', navigator: { characterId: 'hayato', text: 'ハテナボックスを開けてなぞなぞに答えると、カートが前に進むよ！ まちがえるとスピンしちゃうから気をつけて。' },
      rules: ['個人戦・回答時間3分', 'スマホに次々と出る4択なぞなぞに答える', '正解1問 = 5 COIN ＆ カートが1マス前進', '不正解は2秒スピン（回答できない）', '同点は先に到達した人が上位'],
      unlockEvidence: ['E-04'],
      memory: null, evolution: null, suspects: [], showEvidence: false,
      questions: [
        ['パンはパンでも食べられないパンは？', opt('フライパン', 'メロンパン', 'あんパン', '食パン'), 0],
        ['上は大水、下は大火事。これなーんだ？', opt('お風呂', '火山', '台風', 'やかん'), 0],
        ['逆立ちすると軽くなる動物は？', opt('イルカ', 'クジラ', 'ゾウ', 'カバ'), 0],
        ['冷蔵庫の中にいる動物は？', opt('ゾウ', 'ネコ', 'イヌ', 'サル'), 0],
        ['目が3つあるのに何も見えないものは？', opt('信号機', 'サイコロ', 'カメラ', 'メガネ'), 0],
        ['空に浮かんでいる「く」のつくものは？', opt('くも', 'くつ', 'くし', 'くり'), 0],
        ['世界の真ん中にいる虫は？', opt('カ', 'ハチ', 'アリ', 'チョウ'), 0],
        ['お父さんが嫌いな果物は？', opt('パパイヤ', 'メロン', 'バナナ', 'リンゴ'), 0],
        ['寝るときに使う「くら」は？', opt('まくら', 'さくら', 'いくら', 'くらげ'), 0],
        ['叩かれても怒らない楽器は？', opt('タイコ', 'ピアノ', 'ギター', 'ラッパ'), 0],
        ['使えば使うほど小さくなる文房具は？', opt('消しゴム', '定規', 'ハサミ', 'ホッチキス'), 0],
        ['顔と手はあるのに足がないものは？', opt('時計', 'カカシ', '手袋', 'ロボット'), 0],
        ['上から読んでも下から読んでも同じ「紙」は？', opt('しんぶんし', 'てがみ', 'おりがみ', 'ちらし'), 0],
        ['歯があるのに何も食べないものは？', opt('くし', 'スプーン', 'コップ', 'タオル'), 0],
        ['自分のものなのに、他の人の方がよく使うものは？', opt('名前', '財布', '傘', 'スマホ'), 0],
        ['入り口は1つ、出口は2つあるものは？', opt('ズボン', '帽子', 'くつした', 'マフラー'), 0],
        ['上がったり下がったりするのに動かないものは？', opt('階段', 'エレベーター', 'ブランコ', '観覧車'), 0],
        ['雨の日にだけ開く花は？', opt('かさ', 'ひまわり', 'たんぽぽ', 'チューリップ'), 0],
        ['食べると安心するケーキは？', opt('ホットケーキ', 'ショートケーキ', 'チーズケーキ', 'ロールケーキ'), 0],
        ['1つしかないのに「2本」と呼ばれる国は？', opt('日本', '中国', 'アメリカ', 'フランス'), 0],
      ].map(([prompt, options, answer], i) => ({
        id: 'kart_q' + String(i + 1).padStart(2, '0'), type: 'choice', prompt, ...permute(options, answer, i),
        points: 0, time: 0, image: '', explanation: '', kidCard: null,
      })),
    },
    {
      id: 'g_gesture', code: 'MISSION 03', title: '秘密兵器ジェスチャー', subtitle: '子供エージェントだけが知っている',
      theme: 'gadget', mode: 'host', scope: 'team', teamAward: 'members',
      timeLimit: 0, questionTime: 180, pointsPerCorrect: 0, draw: 0, shuffle: false, wrongLockMs: 0, goal: 0,
      introVideo: '', bgm: '', navigator: { characterId: 'hayato', text: '秘密兵器を見たのは子供エージェントだけ。しゃべらずにジェスチャーで大人に伝えてね！' },
      rules: ['チーム戦・3分×2ラウンド', '子供エージェントだけが秘密兵器カードを見る（大人は見ない）', '子供はジェスチャーだけで伝える。言葉・文字は禁止', '大人は10択から選んでチームで回答確定', '正解 30 COIN（チーム全員に付与）'],
      unlockEvidence: ['E-05', 'E-06'],
      memory: null, evolution: null, suspects: [], showEvidence: false,
      questions: [
        {
          id: 'gesture_q1', type: 'choice', prompt: 'ROUND 1：子供エージェントが伝えている秘密兵器はどれ？',
          options: gadgets(),
          answer: 2, points: 30, time: 180, image: '', explanation: '答えは「透明マント」。カードの裏には SIMULATION MODEL の文字が…',
          kidCard: { text: '透明マント', hint: 'ジェスチャーで伝えよう！ しゃべっちゃダメ', image: 'card_cloak.svg' },
        },
        {
          id: 'gesture_q2', type: 'choice', prompt: 'ROUND 2：子供エージェントが伝えている秘密兵器はどれ？',
          options: gadgets(),
          answer: 6, points: 30, time: 180, image: '', explanation: '答えは「ロボットハンド」。準備担当 K-02、指示者 H-01…？',
          kidCard: { text: 'ロボットハンド', hint: 'ジェスチャーで伝えよう！ しゃべっちゃダメ', image: 'card_robothand.svg' },
        },
      ],
    },
    {
      id: 'g_monster', code: 'MISSION 04', title: 'モンスター研究所', subtitle: '図鑑を記憶して機密生物を捕獲せよ',
      theme: 'monster', mode: 'host', scope: 'individual', teamAward: 'members',
      timeLimit: 0, questionTime: 30, pointsPerCorrect: 10, draw: 0, shuffle: false, wrongLockMs: 0, goal: 0,
      introVideo: '', bgm: '', navigator: { characterId: 'hayato', text: '野生の機密情報が現れました！ まずは図鑑を30秒で覚えてね。正解するとモンスターを捕獲できるよ。' },
      rules: ['個人戦', 'スクリーンの図鑑（名前・色・タイプ）を30秒で記憶', '4択×10問・各30秒', '正解ごとに 10 COIN ＆ モンスター1体を捕獲', '相棒「ライト」は正解数で進化する（4問→ライトアップ、8問→ライヴァン）'],
      unlockEvidence: ['E-08'],
      memory: { duration: 30, monsterIds: ['m_light', 'm_lightup', 'm_livan', 'm_mera', 'm_aqua', 'm_leaf', 'm_biri', 'm_koori', 'm_goro', 'm_fuwa', 'm_hagane', 'm_yume'], onPhones: false },
      evolution: { chain: ['m_light', 'm_lightup', 'm_livan'], thresholds: [0, 4, 8] },
      suspects: [], showEvidence: false,
      questions: [
        ['「アクアン」のタイプは？', opt('みず', 'こおり', 'かぜ', 'ゆめ'), 0, 'm_aqua'],
        ['あかい色のモンスターはどれ？', opt('メラビット', 'ゴロック', 'フワリン', 'ビリット'), 0, 'm_mera'],
        ['でんきタイプのモンスターはどれ？', opt('ビリット', 'ハガネロ', 'ライト', 'コオリン'), 0, 'm_biri'],
        ['「ゴロック」の色は？', opt('ちゃいろ', 'ぎんいろ', 'みどり', 'むらさき'), 0, 'm_goro'],
        ['「ライト」が進化すると何になる？', opt('ライトアップ', 'ライヴァン', 'ライトニング', 'ライトン'), 0, 'm_light'],
        ['こおりタイプのモンスターはどれ？', opt('コオリン', 'アクアン', 'フワリン', 'ユメール'), 0, 'm_koori'],
        ['「フワリン」のタイプは？', opt('かぜ', 'ゆめ', 'くさ', 'ひかり'), 0, 'm_fuwa'],
        ['【相性】みずはほのおに強い。「メラビット」に強いのはどれ？', opt('アクアン', 'リーフィ', 'ハガネロ', 'ゴロック'), 0, 'm_leaf'],
        ['「ユメール」の色は？', opt('むらさき', 'ピンク', 'しろ', 'きいろ'), 0, 'm_yume'],
        ['「ライヴァン」の能力は？', opt('TRUE VISION', 'FINAL FLASH', 'HYPER BEAM', 'SECRET CODE'), 0, 'm_livan'],
      ].map(([prompt, options, answer, capture], i) => ({
        id: 'mon_q' + String(i + 1).padStart(2, '0'), type: 'choice', prompt, ...permute(options, answer, 100 + i), capture,
        points: 0, time: 0, image: '', explanation: '', kidCard: null,
      })),
    },
    {
      id: 'g_filex', code: 'FINAL MISSION', title: 'FILE X 消失事件', subtitle: '伏線を回収し、真相を暴け',
      theme: 'detective', mode: 'sheet', scope: 'team', teamAward: 'members',
      timeLimit: 480, questionTime: 0, pointsPerCorrect: 0, draw: 0, shuffle: false, wrongLockMs: 0, goal: 0,
      introVideo: '', bgm: '', navigator: { characterId: 'commander', text: 'これまでの任務で集めた証拠をすべて開示する。事件の前提そのものを疑え。' },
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
  // ---------------------------------------------------------
  const scenes = [
    { id: 's00', type: 'lobby', code: 'S-00', title: 'ログイン待機', duration: 300, bgm: 'bgm_lobby.mp3', lines: [], characterId: 'hayato', navigator: 'QRコードを読み取って、エージェント登録をしてね！' },
    { id: 's01', type: 'story', code: 'S-01', title: 'システム起動', duration: 60, effect: 'boot', video: '', bgm: 'opening.mp3', characterId: '', lines: ['LIVANT SYSTEM BOOTING...', 'AUTHENTICATING AGENTS...', 'ALL UNITS ONLINE'], unlockEvidence: [], autoNext: false },
    { id: 's02', type: 'story', code: 'VO1', title: '緊急招集', duration: 90, effect: 'alert', video: 'V01.mp4', bgm: 'none', characterId: 'commander', lines: ['【警報】 20:16 保管庫で異常を検知', '最高機密 FILE X が消失した。', '全エージェントに告ぐ。直ちに捜索任務を開始せよ。'], unlockEvidence: ['E-01'], autoNext: false },
    { id: 's03', type: 'vs', code: 'VS', title: '部隊紹介', duration: 60, bgm: '', characterId: 'hayato', navigator: '3つの部隊がそろいました。任務開始です！' },
    { id: 's04', type: 'game', code: 'S-02', title: 'MISSION 01', gameId: 'g_toy', duration: 420, bgm: 'bgm_toy.mp3' },
    { id: 's05', type: 'story', code: 'S-06', title: 'ストーリー：次の任務へ', duration: 60, effect: 'none', video: 'V02.mp4', bgm: 'none', characterId: 'hayato', lines: ['おもちゃ箱を持った怪しい黒子を目撃！', '逃走カートが発進した…追いかけろ！'], unlockEvidence: [], autoNext: false },
    { id: 's06', type: 'game', code: 'S-02', title: 'MISSION 02', gameId: 'g_kart', duration: 300, bgm: 'bgm_kart.mp3' },
    { id: 's07', type: 'story', code: 'S-06', title: 'ストーリー：秘密兵器', duration: 120, effect: 'none', video: 'V03.mp4', bgm: 'none', characterId: 'hayato', lines: ['カートには誰も乗っていなかった…？', '犯人は秘密兵器を使ったのかもしれない。'], unlockEvidence: [], autoNext: false },
    { id: 's08', type: 'game', code: 'S-02', title: 'MISSION 03', gameId: 'g_gesture', duration: 420, bgm: 'bgm_gadget.mp3' },
    { id: 's09', type: 'story', code: 'S-06', title: '中間ストーリー', duration: 180, effect: 'alert', video: 'V04.mp4', bgm: 'none', characterId: 'commander', lines: ['ログを照合した結果、不可解な点が見つかった。', '捜索任務の作成は 20:10。警報は 20:16。', '…事件が起きる前に、任務が作られている？'], unlockEvidence: ['E-07'], autoNext: false },
    { id: 's10', type: 'ranking', code: 'WANTED', title: 'WANTED 中間発表', duration: 60, bgm: '', rankingType: 'individual', topN: 5, stepReveal: false, hideValues: false, label: '中間発表 TOP5' },
    { id: 's11', type: 'story', code: 'S-06', title: '移行演出：研究所へ', duration: 60, effect: 'none', video: 'V05.mp4', bgm: 'none', characterId: 'hayato', lines: ['次の任務地は機密生物研究所。', '研究所の記録に手がかりが残っているかも！'], unlockEvidence: [], autoNext: false },
    { id: 's12', type: 'game', code: 'S-02', title: 'MISSION 04', gameId: 'g_monster', duration: 600, bgm: 'bgm_monster.mp3' },
    { id: 's13', type: 'story', code: 'S-06', title: 'ストーリー：推理任務へ', duration: 120, effect: 'none', video: 'V06.mp4', bgm: 'none', characterId: 'commander', lines: ['ライヴァンの TRUE VISION が FILE X の保管記録を復元した。', 'すべての証拠はそろった。', '最終任務――真相を暴け。'], unlockEvidence: [], autoNext: false },
    { id: 's14', type: 'evidence', code: 'S-07', title: '証拠ファイル', duration: 60, bgm: '', evidenceIds: [] },
    { id: 's15', type: 'game', code: 'S-08', title: 'FINAL MISSION', gameId: 'g_filex', duration: 600, bgm: 'bgm_detective.mp3' },
    { id: 's16', type: 'story', code: 'S-09', title: '真相公開', duration: 120, effect: 'reveal', video: 'V07.mp4', bgm: 'none', characterId: 'hayato', lines: ['FILE X は盗まれていない。', '事件を仕組んだ黒幕は―― H-01 ＝ AIハヤト', 'みんなの力を試したかったんだ。合格だよ！'], unlockEvidence: [], autoNext: false },
    { id: 's17', type: 'ranking', code: 'S-10', title: 'WANTED 最終ランキング', duration: 120, bgm: 'bgm_ranking.mp3', rankingType: 'individual', topN: 0, stepReveal: true, hideValues: false, label: '最終結果' },
    { id: 's18', type: 'ranking', code: 'S-10', title: '部隊ランキング', duration: 60, bgm: '', rankingType: 'team', topN: 0, stepReveal: true, hideValues: false, label: '部隊ランキング' },
    { id: 's19', type: 'awards', code: '表彰', title: '表彰', duration: 120, bgm: '', specialAwards: ['司会特別賞', 'ベストジェスチャー賞'] },
    { id: 's20', type: 'ending', code: 'S-11', title: 'エンディング', duration: 180, video: 'V08.mp4', bgm: 'bgm_ending.mp3', message: 'MISSION COMPLETE — THANK YOU, AGENTS.' },
  ];

  return {
    version: 1,
    meta: {
      title: 'LIVANT',
      subtitle: 'ZERO SYSTEM',
      eventName: 'PROJECT ZERO 2026',
      startTime: '18:00',
      wantedRate: 1000000,
      wantedUnit: '円',
      teamScoreMode: 'average', // average: メンバー個人COINの平均＋チーム別管理分 / sum: 合計＋チーム別管理分
      teamSubmit: 'any', // any: チームの誰でも回答確定 / leader: 代表者のみ
      includeChildrenInTeam: true,
      publicUrl: '',
    },
    design: {
      bg: '#0a1322',
      panel: '#12203a',
      gold: '#c9a45c',
      accent: '#3fa7ff',
      danger: '#ff4d5e',
      text: '#eef2f8',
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

module.exports = { seedContent };
