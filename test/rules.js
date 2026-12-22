'use strict';
// 本番ルールとリハーサルのテスト：
//  ・保存済みデータ（以前の初期値）が本番ルールに1回だけ更新される
//  ・チーム戦は回答代表者のスマホだけ操作できる（代表者なしのチームは全員）
//  ・子供は個人戦に出ない（チーム戦のポイントだけ入る・チームの平均にも入らない）
//  ・名簿ファイルの「代表者」
//  ・リハーサル（60倍速・ダミー参加者）：本番スタート → エンディングのあとで止まる → 部隊ランキングをはじめる → 表彰
//    5つのミッションの勝敗とポイント配布に抜けがないこと、リハーサル終了で元に戻ること
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const { io } = require('socket.io-client');
const { seedContent, TOY_RULES, TOY_NAV, TOY_NAV_OLD, KART_RULES, GESTURE_RULES, MON_RULES, FINAL_RULES, CASE_SCENE_SEC, ENDING_ROLL_SEC, FINAL_EVIDENCE, CASE_GAME } = require('../lib/seed');

const PORT = 4000 + Math.floor(Math.random() * 90);
const URL = `http://127.0.0.1:${PORT}`;
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'livant-rules-'));
const PW = 'testpw';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let server;

function startServer() {
  return new Promise((resolve, reject) => {
    server = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
      env: { ...process.env, PORT: String(PORT), DATA_DIR: TMP, MEDIA_DIR: path.join(TMP, 'media'), ADMIN_PASSWORD: PW },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    server.stdout.on('data', (d) => { out += d; if (out.includes('運営パスワード')) resolve(); });
    server.stderr.on('data', (d) => process.stderr.write(d));
    server.on('exit', (c) => { if (c) reject(new Error('server exited ' + c)); });
  });
}
const stopServer = () => new Promise((r) => { server.once('exit', r); server.kill('SIGTERM'); });

function client(auth) {
  const s = io(URL, { auth, transports: ['websocket'], forceNew: true });
  s.state = {};
  s.on('view', (v) => { s.state.view = v; });
  s.on('me', (m) => { s.state.me = m; });
  s.on('admin', (a) => { s.state.admin = a; });
  s.on('content', (c) => { s.state.content = c.content; });
  s.call = (ev, payload) => new Promise((res) => s.emit(ev, payload, (r) => setTimeout(() => res(r || {}), 90)));
  return s;
}
const waitFor = async (fn, label, ms = 4000) => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { try { const v = fn(); if (v) return v; } catch (e) { /* retry */ } await sleep(30); }
  throw new Error('timeout: ' + label);
};

(async () => {
  // ---------- 以前の初期値で保存されたデータ（本番サーバーにすでにあるデータ）を用意 ----------
  const legacy = seedContent();
  Object.assign(legacy.meta, { wantedRate: 1000000, wantedUnit: '円', teamSubmit: 'any', includeChildrenInTeam: true });
  delete legacy.meta.childrenIndividual;
  for (const s of legacy.scenes) { delete s.manualStart; delete s.revealOrder; }
  // 以前のタイムライン：FINAL MISSION は g_filex（4ステージ）／MISSION 03 のあとに中間発表（s10）／
  // 最後は WANTED 最終 → 部隊 → 表彰 → エンディング
  {
    legacy.games = legacy.games.filter((g) => g.id !== 'g_case');
    Object.assign(legacy.scenes.find((x) => x.gameId === 'g_case'), { gameId: 'g_filex', duration: 645 });
    legacy.scenes.splice(legacy.scenes.findIndex((x) => x.id === 's11'), 0, { id: 's10', type: 'ranking', code: 'WANTED', title: 'WANTED 中間発表', duration: 60, bgm: 'none', rankingType: 'individual', topN: 5, stepReveal: false, hideValues: false, label: '中間発表 TOP5' });
    const take = (id) => legacy.scenes.splice(legacy.scenes.findIndex((x) => x.id === id), 1)[0];
    const [o17, o18, o19, o20] = ['s17', 's18', 's19', 's20'].map(take);
    Object.assign(o17, { bgm: 'bgm_ranking.mp3' });
    Object.assign(o18, { bgm: '' });
    legacy.scenes.push(o17, o18, o19, o20);
    legacy.scenes.find((x) => x.id === 's16').duration = 135; // 以前の Vol.6（2分15秒）
  }
  const legacyToy = legacy.games.find((g) => g.id === 'g_toy');
  delete legacyToy.teamDraft; delete legacyToy.tapTolerance; delete legacyToy.bgVideo; delete legacyToy.bgVideoWhen; delete legacyToy.bgVideoOpacity;
  legacyToy.rules[2] = '右の絵だけをタップ。チーム全員のマークが共有される';
  // 以前のデータ：HR の問題なし・東京一家は CR・15秒の待ち時間なし
  legacyToy.questions = legacyToy.questions.filter((q) => q.division !== 'HR');
  delete legacyToy.tapCooldownSec;
  legacyToy.rules = legacyToy.rules.filter((r) => !r.includes('15秒')).map((r) => r.replace('CR・アライアンス・HR は', 'CR・アライアンスは'));
  const legacyKart = legacy.games.find((g) => g.id === 'g_kart');
  legacyKart.questions = legacyKart.questions.filter((q) => q.division !== 'HR');
  legacyKart.rules = legacyKart.rules.map((r) => r.replace('CR・アライアンス・HR は', 'CR・アライアンスは'));
  legacy.teams.find((t) => t.id === 'tA').division = 'CR';
  // 以前のデータ：紋章なし・以前のチーム色（福岡BOYZ だけ運営が色を変えていた）・以前の青い画面の色
  for (const t of legacy.teams) t.logo = '';
  legacy.characters.find((x) => x.id === 'hayato').color = '#58d3ff';
  Object.assign(legacy.teams.find((t) => t.id === 'tA'), { color: '#e8b04a' });
  Object.assign(legacy.teams.find((t) => t.id === 'tB'), { color: '#123456' });
  Object.assign(legacy.teams.find((t) => t.id === 'tC'), { color: '#E8566E' });
  Object.assign(legacy.design, { bg: '#0b1e38', panel: '#13294b', gold: '#f2c55c', accent: '#4fc8ec', danger: '#ff5c6c', text: '#f5f8fc' });
  // 以前のエンディング（動画 ending.mp4・曲はくり返し・180秒）
  const legacyEnd = legacy.scenes.find((s) => s.type === 'ending');
  Object.assign(legacyEnd, { video: 'ending.mp4', duration: 180 });
  delete legacyEnd.bgmLoop; delete legacyEnd.rollSec; delete legacyEnd.credits;
  // 以前の中間ストーリー（Vol.3 のあと・証拠 E-07 を出す）
  const legacyMidAt = legacy.scenes.findIndex((s) => s.id === 's10');
  legacy.scenes.splice(legacyMidAt, 0, { id: 's09', type: 'story', code: 'S-06', title: '中間ストーリー', duration: 180, effect: 'alert', video: 'mid_story.mp4', bgm: 'none', characterId: 'commander', lines: ['ログを照合した結果、不可解な点が見つかった。'], unlockEvidence: ['E-07'], autoNext: false });
  for (const s of legacy.scenes) if (s.id === 's11') s.unlockEvidence = [];
  for (const s of legacy.scenes) if (s.id === 's10') s.bgm = '';
  legacy.evidence.find((e) => e.id === 'E-07').source = '中間ストーリー';
  // リハーサル時点のデータ：MISSION 02 は事業部ごとの問題・福岡BOYZ の事業部が空／MISSION 03 は本番2問（各50）／
  // FINAL MISSION は FILE X の話・証拠ファイルの場面あり・犯人の特定なし／子供のスマホ設定なし
  for (const q of legacyKart.questions) q.division = q.id.split('_')[1];
  legacyKart.shuffle = false; delete legacyKart.screenClockOnly;
  legacy.teams.find((t) => t.id === 'tB').division = '';
  const legacyGesture = legacy.games.find((g) => g.id === 'g_gesture');
  legacyGesture.questionTime = 180;
  legacyGesture.questions.forEach((q, i) => Object.assign(q, { spare: i >= 2, points: 50, time: 180 }));
  legacy.scenes.find((x) => x.gameId === 'g_gesture').duration = 420;
  delete legacy.meta.childrenPhones;
  legacy.games = legacy.games.filter((g) => g.id !== 'g_culprit');
  Object.assign(legacy.games.find((g) => g.id === 'g_filex'), { title: 'FILE X 消失事件', suspects: ['commander', 'kuroko_k', 'kuroko_n', 'hayato'], questions: legacy.games.find((g) => g.id === 'g_filex').questions.concat(legacy.games.find((g) => g.id === 'g_filex').questions.map((q) => ({ ...q, id: q.id + '_old' }))).slice(0, 6) });
  legacy.scenes = legacy.scenes.filter((x) => x.gameId !== 'g_culprit');
  const legacyFinal = legacy.scenes.find((x) => x.gameId === 'g_filex');
  Object.assign(legacyFinal, { duration: 600 }); delete legacyFinal.unlockEvidence;
  legacy.scenes.splice(legacy.scenes.indexOf(legacyFinal), 0, { id: 's14', type: 'evidence', code: 'S-07', title: '証拠ファイル', duration: 60, bgm: '', evidenceIds: [] });
  legacy.scenes.find((x) => x.id === 's02').unlockEvidence = ['E-01'];
  for (const e of legacy.evidence) { e.title = '旧 ' + e.id; e.detail = 'FILE X'; }
  legacy.evidence.find((e) => e.id === 'E-03').image = 'my_photo.png';
  legacy.characters.find((x) => x.id === 'hayato').role = '案内AI（H-01）';
  legacy.missions = [
    { id: 'mi1', title: '他チームの3人と握手せよ', description: '任務中・移動中に他部隊のエージェント3人と握手する。達成したら運営に申告。', coin: 10, assignees: [] },
    { id: 'mi2', title: '合言葉「FILE X は無事」を誰かに言わせろ', description: '自分から言ってはいけない。会話で自然に引き出すこと。', coin: 15, assignees: [] },
    { id: 'mi3', title: '運営が足した任務', description: '', coin: 5, assignees: [] },
  ];
  // リハーサル2回目の前のデータ：間違い探しは捜索5分30秒・順位ボーナスなし／MISSION 04 は以前の3盤面／Vol.1 は 3分／MISSION 03 の背景動画なし
  legacyToy.timeLimit = 330; delete legacyToy.rankBonus;
  legacy.scenes.find((x) => x.gameId === 'g_toy').duration = 495;
  const legacyMon = legacy.games.find((g) => g.id === 'g_monster');
  Object.assign(legacyMon, { title: 'モンスター研究所', subtitle: '盤面を記憶して答えろ', totalPoints: 100 });
  legacyMon.memory = { duration: 40, reviewTime: 20, onPhones: true, images: { ゲンガー: 'my_gengar.png' }, sets: ['01', '02', '03'].map((id) => ({ id, grid: [['A', 'B'], ['C', 'D']] })) };
  legacyMon.questions = ['01', '02', '03'].map((st) => ({ id: 'mem_old_' + st, set: st, type: 'choice', prompt: '旧 ' + st, options: [{ text: 'A' }, { text: 'B' }], answer: 0, points: 10 }));
  legacy.scenes.find((x) => x.gameId === 'g_monster').duration = 540;
  delete legacyGesture.bgVideo; delete legacyGesture.bgVideoWhen; delete legacyGesture.bgVideoOpacity;
  legacy.scenes.find((x) => x.id === 's02').duration = 180;
  // 最終調整の前のデータ：部隊紹介は60秒・QR なし／Vol.1.5 なし／説明は長め（以前の場面の長さ）／
  // MISSION 02 はスマホの背景動画なし／FINAL は1ステージ90秒・AIハヤトのひとことなし
  legacy.scenes = legacy.scenes.filter((x) => x.id !== 's03b');
  legacy.scenes.find((x) => x.id === 's03').bgm = '';
  // 子供の写真なし・「一緒に参戦する大人」なし
  for (const p of legacy.participants) if (p.role === 'child') { delete p.parentId; p.photo = ''; }
  Object.assign(legacy.scenes.find((x) => x.id === 's03'), { title: '部隊紹介', duration: 60, navigator: '3つの部隊がそろいました。任務開始です！' });
  delete legacy.scenes.find((x) => x.id === 's03').joinQr;
  delete legacyKart.phoneBgVideo;
  legacyKart.rules = ['個人戦・3分', '問題は全チーム共通（CR・アライアンス・HR の問題がランダムに出る）', 'まちがえると3秒ストップ', '正解1問 2 COIN'];
  legacyKart.steps = [{ label: '説明', sec: 60, phases: ['intro'] }, { label: '回答', sec: 180, phases: ['play'] }, { label: '集計', sec: 60, phases: ['closed', 'reveal', 'result'] }];
  legacy.scenes.find((x) => x.gameId === 'g_kart').duration = 300;
  legacyGesture.rules = ['チーム戦・10問', '子供はスマホを使わない'];
  legacy.scenes.find((x) => x.gameId === 'g_gesture').duration = 470;
  legacyMon.rules = ['個人戦・3セット'];
  for (const q of legacy.games.find((g) => g.id === 'g_filex').questions) { delete q.aside; q.time = 90; }
  // 開始の流れを変える前のデータ：ログイン待機 → システム起動 → Vol.1 → ログイン＆部隊紹介 …（開始前の待機なし）／
  // MISSION 01 は丸を付けて代表者が提出（その場で判定なし）
  {
    legacy.scenes = legacy.scenes.filter((x) => !x.standby);
    const lob = legacy.scenes.find((x) => x.id === 's00');
    legacy.scenes = legacy.scenes.filter((x) => x !== lob);
    Object.assign(lob, { duration: 300, navigator: 'QRコードを読み取って、エージェント登録をしてね！' });
    delete lob.note;
    legacy.scenes.unshift(lob, { id: 's01', type: 'story', code: 'S-01', title: 'システム起動', duration: 60, effect: 'boot', video: '', bgm: 'opening.mp3', characterId: '', lines: ['LIVANT SYSTEM BOOTING...'], unlockEvidence: [], autoNext: false, autoNextSec: 0 });
    delete legacyToy.tapInstant;
    legacyToy.navigator = { characterId: 'hayato', text: TOY_NAV_OLD[0] };
  }
  // ---------- 運営が並べ替えたデータ（いまの本番PCと同じ形）：前の FINAL（4ステージ → 犯人の特定）・エンディングをランキングの前へ ----------
  {
    const TMPU = fs.mkdtempSync(path.join(os.tmpdir(), 'livant-user-'));
    const c = seedContent();
    const ids = [...fs.readFileSync(path.join(__dirname, '..', 'lib', 'store.js'), 'utf8').matchAll(/id: '(20\d\d-\d\d-\d\d-[a-z0-9-]+)'/g)].map((m) => m[1]);
    c.upgradesApplied = ids.filter((id) => !['2026-12-22-final-case', '2026-12-22-ending-nonstop', '2026-12-22-vol6-v2'].includes(id));
    c.games = c.games.filter((g) => g.id !== 'g_case');
    const fsc = c.scenes.find((x) => x.gameId === 'g_case');
    Object.assign(fsc, { gameId: 'g_filex', duration: 645, title: 'FINAL MISSION' });
    c.scenes.splice(c.scenes.indexOf(fsc) + 1, 0, { id: 's15c', type: 'game', code: 'S-08', title: 'FINAL MISSION 犯人の特定', gameId: 'g_culprit', duration: 100, bgm: '' });
    c.scenes.find((x) => x.id === 's16').duration = 135;
    // 運営の並び：Vol.6 → エンディング → 部隊ランキング → WANTED 最終（ここで止める設定）→ 表彰
    Object.assign(c.scenes.find((x) => x.id === 's17'), { manualStart: true, bgm: 'bgm_ranking.mp3' });
    Object.assign(c.scenes.find((x) => x.id === 's18'), { manualStart: false, bgm: '' });
    Object.assign(c.scenes.find((x) => x.type === 'ending'), { rollSec: 0, title: 'エンディング（運営）' });
    // 以前の資料の文（監査ログ・初動の音声記録）
    c.evidence.find((e) => e.id === 'E-07').detail = '景品管理システム 監査ログ\n17:54　表示件数を変更（20 → 0）／処理番号 A-1222／利用者 SYS-03＊＊\n17:58　順位変更の認証を申請／処理番号 A-1222／利用者 SYS-＊＊18\n　認証の条件：V-17・Q-42・M-08・C-31\n18:38　景品を選ぶ順位の変更予約／処理番号 A-1222\n　内容：申請者が最初に景品を選べる\n※ ＊は記録が消されて読めない部分';
    c.evidence.find((e) => e.id === 'E-08').detail = '18:00 初動の音声記録（17秒）\n報告者　SYS-0318\n報告　「景品管理システムで在庫異常。景品が消えました」\n・報告者は保管室に入っていない（入室記録なし）\n・なぜ「消えた」と言い切れた？';
    c.evidence.find((e) => e.id === 'E-05').detail = '運営が書きかえた文';
    fs.writeFileSync(path.join(TMPU, 'content.json'), JSON.stringify(c));
    // 前の晩のテストで「犯人の特定」を出したまま（結果）
    const iC = c.scenes.findIndex((x) => x.id === 's15c');
    fs.writeFileSync(path.join(TMPU, 'live.json'), JSON.stringify({ sceneIndex: iC, sceneStartedAt: Date.now() - 5 * 3600 * 1000, phase: 'result', eventStartedAt: Date.now() - 6 * 3600 * 1000 }));
    const run = () => require('child_process').spawnSync(process.execPath, ['-e', `
      const { Store } = require(${JSON.stringify(path.join(__dirname, '..', 'lib', 'store'))});
      const st = new Store(); process.stdout.write(JSON.stringify({ c: st.content, L: st.live }));`],
    { env: { ...process.env, DATA_DIR: TMPU, MEDIA_DIR: path.join(TMPU, 'media') }, encoding: 'utf8' });
    const r = run();
    assert.strictEqual(r.status, 0, r.stderr);
    const { c: u, L } = JSON.parse(r.stdout);
    const order = u.scenes.map((x) => x.gameId || x.id);
    assert.deepStrictEqual(order.slice(order.indexOf('s13')), ['s13', 'g_case', 's16', 's20', 's18', 's17', 's19'], order.join(','));
    assert.ok(['2026-12-22-final-case', '2026-12-22-ending-nonstop', '2026-12-22-vol6-v2'].every((id) => u.upgradesApplied.includes(id)));
    assert.strictEqual(u.games.find((g) => g.id === 'g_case').mode, 'hunt', '謎解き捜査のゲーム');
    assert.ok(u.games.some((g) => g.id === 'g_filex') && u.games.some((g) => g.id === 'g_culprit'), '前のゲームは控えとして残る');
    const sc = u.scenes.find((x) => x.gameId === 'g_case');
    assert.strictEqual(sc.title, 'FINAL MISSION');
    assert.strictEqual(sc.duration, CASE_SCENE_SEC);
    assert.strictEqual(sc.bgm, 'bgm_detective.mp3');
    assert.deepStrictEqual(u.scenes.filter((x) => x.manualStart).map((x) => x.id), ['s18'], 'エンディングのあとの部隊ランキングだけ止まる');
    assert.strictEqual(u.scenes.find((x) => x.id === 's18').bgm, 'bgm_ranking.mp3');
    assert.strictEqual(u.scenes.find((x) => x.id === 's17').bgm, '');
    const en = u.scenes.find((x) => x.type === 'ending');
    assert.strictEqual(en.rollSec, ENDING_ROLL_SEC);
    assert.strictEqual(en.title, 'エンディング（運営）', '運営の名前はそのまま');
    assert.strictEqual(u.scenes.find((x) => x.id === 's16').duration, 72, 'Vol.6 修正版の長さ');
    const ev = (id) => u.evidence.find((e) => e.id === id).detail;
    assert.strictEqual(ev('E-07'), FINAL_EVIDENCE.find((e) => e.id === 'E-07').detail, '監査ログに暗号のメモ');
    assert.strictEqual(ev('E-08'), FINAL_EVIDENCE.find((e) => e.id === 'E-08').detail, '音声記録の文字起こし');
    assert.strictEqual(ev('E-05'), '運営が書きかえた文', '運営が書きかえた資料はそのまま');
    assert.strictEqual(L.sceneIndex, order.indexOf('g_case'), '外した「犯人の特定」を出していたら FINAL MISSION に');
    assert.strictEqual(L.phase, 'intro', 'FINAL MISSION は説明から');
    // 本番の途中（FINAL MISSION の捜査中・3時間以内）は当てない → 次の起動で当てる
    c.upgradesApplied = c.upgradesApplied.slice();
    fs.writeFileSync(path.join(TMPU, 'content.json'), JSON.stringify(c));
    const iF = c.scenes.findIndex((x) => x.gameId === 'g_filex');
    fs.writeFileSync(path.join(TMPU, 'live.json'), JSON.stringify({ sceneIndex: iF, sceneStartedAt: Date.now() - 60000, phase: 'question', eventStartedAt: Date.now() - 3000000 }));
    const r2 = run();
    assert.strictEqual(r2.status, 0, r2.stderr);
    const u2 = JSON.parse(r2.stdout).c;
    assert.ok(!u2.upgradesApplied.includes('2026-12-22-final-case'), '本番の FINAL MISSION の最中は入れ替えない');
    assert.ok(u2.scenes.some((x) => x.gameId === 'g_filex'));
    console.log('✓ 運営が並べ替えたデータ：前の FINAL → 謎解き捜査（1場面）・エンディングは Vol.6 のすぐあと・止まるのはエンディングのあとだけ・資料の文（書きかえたものはそのまま）・Vol.6 修正版・本番の最中は次の起動で');
  }
  // ---------- 個人戦の FINAL MISSION（前の版）を保存したデータ → チーム戦（12分）に。個人戦で試した記録は消す・本番の捜査中は次の起動で ----------
  {
    const OLD = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'case-individual.json'), 'utf8'));
    const TMPT = fs.mkdtempSync(path.join(os.tmpdir(), 'livant-team-'));
    const c = seedContent();
    const ids = [...fs.readFileSync(path.join(__dirname, '..', 'lib', 'store.js'), 'utf8').matchAll(/id: '(20\d\d-\d\d-\d\d-[a-z0-9-]+)'/g)].map((m) => m[1]);
    c.upgradesApplied = ids.filter((id) => id !== '2026-12-22-final-team');
    c.games = c.games.map((g) => (g.id === 'g_case' ? { ...OLD.game, bgm: 'my_case.mp3' } : g));
    const cs = c.scenes.find((x) => x.gameId === 'g_case');
    cs.duration = OLD.sceneSec;
    for (const [id, d] of Object.entries(OLD.evidence)) c.evidence.find((e) => e.id === id).detail = d;
    c.evidence.find((e) => e.id === 'E-05').detail = '運営が書きかえた文';
    fs.writeFileSync(path.join(TMPT, 'content.json'), JSON.stringify(c));
    // 前の晩に個人戦で試した記録（一人ずつ）
    const iCase = c.scenes.indexOf(cs);
    const oldLive = (extra) => ({ sceneIndex: iCase, sceneStartedAt: Date.now() - 10 * 3600 * 1000, phase: 'result', eventStartedAt: Date.now() - 11 * 3600 * 1000,
      games: { g_case: { hunt: { p01: { solved: { case_p1: 1 }, history: [{ qId: 'case_p1', value: '20', correct: true, at: 1 }], accused: null } }, answers: {}, results: {}, scoredQs: [] } },
      ledger: [
        { id: 'x1', kind: 'p', target: 'p01', amount: 10, reason: '謎', key: 'g:g_case:h:p01:case_p1', gameId: 'g_case', auto: true, at: 1 },
        { id: 'x2', kind: 'p', target: 'p01', amount: 5, reason: '手動', key: null, gameId: null, auto: false, by: 'admin', at: 2 },
      ],
      stamps: { p01: ['g_toy', 'g_case'] }, ...extra });
    fs.writeFileSync(path.join(TMPT, 'live.json'), JSON.stringify(oldLive({})));
    const run = () => require('child_process').spawnSync(process.execPath, ['-e', `
      const { Store } = require(${JSON.stringify(path.join(__dirname, '..', 'lib', 'store'))});
      const st = new Store(); process.stdout.write(JSON.stringify({ c: st.content, L: st.live }));`],
    { env: { ...process.env, DATA_DIR: TMPT, MEDIA_DIR: path.join(TMPT, 'media') }, encoding: 'utf8' });
    const r = run();
    assert.strictEqual(r.status, 0, r.stderr);
    const { c: u, L } = JSON.parse(r.stdout);
    assert.ok(u.upgradesApplied.includes('2026-12-22-final-team'));
    const g = u.games.find((x) => x.id === 'g_case');
    assert.strictEqual(g.scope, 'team', 'チーム戦に');
    assert.strictEqual(g.teamDraft, 'all');
    assert.strictEqual(g.timeLimit, 720);
    assert.deepStrictEqual(g.hunt.speedBonus, [30, 20, 10]);
    assert.ok(g.questions.some((q) => /いろは歌/.test(q.prompt + q.explanation)), '新しい謎');
    assert.ok(g.rules.some((x) => x.includes('チーム戦')));
    assert.strictEqual(g.bgm, 'my_case.mp3', '運営が選んだ曲はそのまま');
    assert.strictEqual(u.scenes.find((x) => x.gameId === 'g_case').duration, CASE_SCENE_SEC, '場面の長さ 12分の捜査に');
    const ev = (id) => u.evidence.find((e) => e.id === id).detail;
    for (const id of ['E-03', 'E-04', 'E-07', 'E-08']) assert.strictEqual(ev(id), FINAL_EVIDENCE.find((e) => e.id === id).detail, `資料 ${id} を新しい謎に合わせる`);
    assert.strictEqual(ev('E-05'), '運営が書きかえた文', '運営が書きかえた資料はそのまま');
    assert.ok(!L.games.g_case, '個人戦で試した記録は消す');
    assert.strictEqual(L.ledger.find((e) => e.id === 'x1').undone, true, '個人戦で入った COIN は取り消し');
    assert.ok(!L.ledger.find((e) => e.id === 'x2').undone, '手動の調整はそのまま');
    assert.deepStrictEqual(L.stamps.p01, ['g_toy']);
    // 本番の途中（FINAL MISSION の捜査中・3時間以内）は当てない → 次の起動で当てる
    fs.writeFileSync(path.join(TMPT, 'content.json'), JSON.stringify(c));
    fs.writeFileSync(path.join(TMPT, 'live.json'), JSON.stringify(oldLive({ sceneStartedAt: Date.now() - 60000, phase: 'play', eventStartedAt: Date.now() - 3000000 })));
    const r2 = run();
    assert.strictEqual(r2.status, 0, r2.stderr);
    const { c: u2, L: L2 } = JSON.parse(r2.stdout);
    assert.ok(!u2.upgradesApplied.includes('2026-12-22-final-team'), '本番の FINAL MISSION の最中は入れ替えない');
    assert.strictEqual(u2.games.find((x) => x.id === 'g_case').scope, 'individual');
    assert.ok(L2.games.g_case.hunt.p01, '捜査中の記録はそのまま');
    console.log('✓ 前の個人戦の FINAL MISSION → チーム戦（12分・新しい謎と資料・運営の曲と書きかえはそのまま・個人戦で試した記録と COIN は取り消し・本番の捜査中は次の起動で）');
  }
  // ---------- チーム戦の FINAL（前の版）→「AI に質問してもOK」・推理メモ・推理のまとめ を入れる（運営の書きかえはそのまま） ----------
  {
    const TMPA = fs.mkdtempSync(path.join(os.tmpdir(), 'livant-ai-'));
    const c = seedContent();
    const ids = [...fs.readFileSync(path.join(__dirname, '..', 'lib', 'store.js'), 'utf8').matchAll(/id: '(20\d\d-\d\d-\d\d-[a-z0-9-]+)'/g)].map((m) => m[1]);
    c.upgradesApplied = ids.filter((id) => id !== '2026-12-22-final-ai-link');
    const g = c.games.find((x) => x.id === 'g_case');
    delete g.hunt.tip; delete g.hunt.conclusion;
    for (const q of g.questions) delete q.lead;
    g.questions.find((q) => q.id === 'case_p2').lead = '運営が書いたメモ';
    g.rules[0] = 'チーム戦・捜査12分（スマホで調べてOK）';
    g.navigator.text = '運営が書きかえた説明';
    // 前の初期データの文（答え・ヒント・地図のピン）。1つは運営が書きかえたもの
    const oldQ = (id) => g.questions.find((q) => q.id === id);
    oldQ('case_p4').answer = '0\n0人\nゼロ\nれい\nいない\nだれもいない\n誰もいない';
    oldQ('case_p5').hints[0] = '「いろはにほへと ちりぬるを…」の何番目の文字かを表している。゛は濁点';
    oldQ('case_final').answer = 'AIハヤト\nAIはやと\nAI HAYATO\nエーアイハヤト\nAI隼人';
    oldQ('case_final').prompt = 'SYS-0318 の正体――景品をひとり占めしようとした黒幕の名前を入力せよ';
    oldQ('case_p1').answer = '20\n運営が足した答え';
    g.hunt.map.pins.find((x) => x.id === 'm7').detail = 'ステージ（CAM 02）\n17:45〜18:05　中倉がステージ横で MISSION 01 の画面を進行している姿が、ずっと映っている';
    fs.writeFileSync(path.join(TMPA, 'content.json'), JSON.stringify(c));
    const r = require('child_process').spawnSync(process.execPath, ['-e', `
      const { Store } = require(${JSON.stringify(path.join(__dirname, '..', 'lib', 'store'))});
      const st = new Store(); process.stdout.write(JSON.stringify(st.content));`],
    { env: { ...process.env, DATA_DIR: TMPA, MEDIA_DIR: path.join(TMPA, 'media') }, encoding: 'utf8' });
    assert.strictEqual(r.status, 0, r.stderr);
    const u = JSON.parse(r.stdout);
    assert.ok(u.upgradesApplied.includes('2026-12-22-final-ai-link'));
    const ug = u.games.find((x) => x.id === 'g_case');
    assert.ok(/AI に質問してもOK/.test(ug.hunt.tip), 'スマホに「AI に質問してもOK」');
    assert.ok(/AI に質問してもOK/.test(ug.rules[0]), 'ルールにも');
    assert.ok(/SYS-0318/.test(ug.hunt.conclusion) && !/AIハヤト|AI HAYATO/.test(ug.hunt.conclusion), '推理のまとめ（名前は書かない）');
    assert.ok(ug.questions.filter((q) => !q.final).every((q) => q.lead), '謎ごとの「わかったこと」');
    assert.strictEqual(ug.questions.find((q) => q.id === 'case_p2').lead, '運営が書いたメモ', '運営が書いたものはそのまま');
    assert.strictEqual(ug.navigator.text, '運営が書きかえた説明', '運営が書きかえた説明はそのまま');
    const uq = (id) => ug.questions.find((q) => q.id === id);
    assert.ok(uq('case_p4').answer.split('\n').includes('0名'), '謎4：「0名」も正解');
    assert.ok(/ゐ・ゑ/.test(uq('case_p5').hints[0]), '謎5のヒント：ゐ・ゑ も数える');
    assert.ok(uq('case_final').answer.split('\n').includes('AIハヤトくん'), '告発：「AIハヤトくん」も正解');
    assert.ok(!uq('case_final').answer.split('\n').some((x) => ['はやと', 'ハヤト', 'HAYATO'].includes(x)), '「はやと」だけは不正解のまま');
    assert.ok(/名札/.test(uq('case_final').prompt), '告発の問い：名札と同じ名前で');
    assert.strictEqual(uq('case_p1').answer, '20\n運営が足した答え', '運営が書きかえた答えはそのまま');
    assert.ok(/本番の準備/.test(ug.hunt.map.pins.find((x) => x.id === 'm7').detail), 'ピン7：本番の準備');
    console.log('✓ FINAL MISSION：「AI に質問してもOK」・推理メモ・推理のまとめ を保存済みデータに追加（運営の書きかえはそのまま）');
  }
  // ---------- FINAL の謎「棚の重さ」：前の版（20点）→ Vol.1 の映像と同じ 16点 に（運営の書きかえはそのまま・本番の捜査中は次の起動で） ----------
  {
    const TMP16 = fs.mkdtempSync(path.join(os.tmpdir(), 'livant-p16-'));
    const c = seedContent();
    const ids = [...fs.readFileSync(path.join(__dirname, '..', 'lib', 'store.js'), 'utf8').matchAll(/id: '(20\d\d-\d\d-\d\d-[a-z0-9-]+)'/g)].map((m) => m[1]);
    c.upgradesApplied = ids.filter((id) => id !== '2026-12-22-final-prize16');
    const g = c.games.find((x) => x.id === 'g_case');
    const q1 = g.questions.find((q) => q.id === 'case_p1');
    const lb = (t) => t.replace(/85\.98 lb/g, '106.26 lb');
    q1.prompt = lb(q1.prompt);
    q1.answer = '20\n20点\n20こ\n20個\n二十\n二十点\nにじゅう\n20品';
    q1.hints[1] = '1 lb ＝ 約 0.4536 kg。106.26 lb ≒ 48.2 kg。(48.2 − 2.2) ÷ 2.3 ＝ ？';
    q1.explanation = '106.26 ポンドは約 48.2kg。板の 2.2kg を引くと 46kg、÷ 2.3kg ＝ 20点。景品は20点とも棚にのったまま！ 消えたのは在庫画面の「数字」だけだった。（豆知識：1ポンドは、ちょうど 0.45359237kg と決められている）';
    q1.lead = '運営が書いたメモ';
    const m2 = g.hunt.map.pins.find((x) => x.id === 'm2');
    m2.detail = lb(m2.detail);
    const e3 = c.evidence.find((e) => e.id === 'E-03');
    e3.detail = lb(e3.detail);
    fs.writeFileSync(path.join(TMP16, 'content.json'), JSON.stringify(c));
    const run = () => require('child_process').spawnSync(process.execPath, ['-e', `
      const { Store } = require(${JSON.stringify(path.join(__dirname, '..', 'lib', 'store'))});
      const st = new Store(); process.stdout.write(JSON.stringify(st.content));`],
    { env: { ...process.env, DATA_DIR: TMP16, MEDIA_DIR: path.join(TMP16, 'media') }, encoding: 'utf8' });
    // 本番の FINAL MISSION の捜査中は入れ替えない
    const iCase = c.scenes.findIndex((x) => x.gameId === 'g_case');
    fs.writeFileSync(path.join(TMP16, 'live.json'), JSON.stringify({ sceneIndex: iCase, sceneStartedAt: Date.now() - 60000, phase: 'play', eventStartedAt: Date.now() - 3000000, games: {}, ledger: [] }));
    const r0 = run();
    assert.strictEqual(r0.status, 0, r0.stderr);
    assert.ok(!JSON.parse(r0.stdout).upgradesApplied.includes('2026-12-22-final-prize16'), '捜査中は次の起動で');
    fs.unlinkSync(path.join(TMP16, 'live.json'));
    const r = run();
    assert.strictEqual(r.status, 0, r.stderr);
    const u = JSON.parse(r.stdout);
    assert.ok(u.upgradesApplied.includes('2026-12-22-final-prize16'));
    const ug = u.games.find((x) => x.id === 'g_case');
    const sq = CASE_GAME.questions.find((q) => q.id === 'case_p1');
    const uq = ug.questions.find((q) => q.id === 'case_p1');
    for (const k of ['prompt', 'answer', 'explanation']) assert.strictEqual(uq[k], sq[k], `謎1の ${k} を 16点 に`);
    assert.strictEqual(uq.hints[1], sq.hints[1], 'ヒント2も 16点 に');
    assert.strictEqual(uq.lead, '運営が書いたメモ', '運営が書いたものはそのまま');
    assert.ok(uq.answer.split('\n').includes('16') && !uq.answer.split('\n').includes('20'));
    assert.ok(/85\.98 lb/.test(ug.hunt.map.pins.find((x) => x.id === 'm2').detail), '地図のピンも 85.98 lb');
    assert.ok(/85\.98 lb/.test(u.evidence.find((e) => e.id === 'E-03').detail) && !/106\.26/.test(u.evidence.find((e) => e.id === 'E-03').detail), '資料 E-03 も');
    console.log('✓ FINAL の謎「棚の重さ」：保存済みデータの 20点 → Vol.1 の映像と同じ 16点 に（運営の書きかえはそのまま・捜査中は次の起動で）');
  }
  // ---------- MISSION 02：保存済みデータにスタートまでの秒数（20.4秒）を入れる・場面を 20秒 のばす ----------
  {
    const TMPK = fs.mkdtempSync(path.join(os.tmpdir(), 'livant-kart-'));
    const c = seedContent();
    const ids = [...fs.readFileSync(path.join(__dirname, '..', 'lib', 'store.js'), 'utf8').matchAll(/id: '(20\d\d-\d\d-\d\d-[a-z0-9-]+)'/g)].map((m) => m[1]);
    c.upgradesApplied = ids.filter((id) => id !== '2026-12-22-kart-start-lead');
    delete c.games.find((x) => x.id === 'g_kart').startLead;
    c.scenes.find((x) => x.gameId === 'g_kart').duration = 270;
    fs.writeFileSync(path.join(TMPK, 'content.json'), JSON.stringify(c));
    const r = require('child_process').spawnSync(process.execPath, ['-e', `
      const { Store } = require(${JSON.stringify(path.join(__dirname, '..', 'lib', 'store'))});
      const st = new Store(); process.stdout.write(JSON.stringify(st.content));`],
    { env: { ...process.env, DATA_DIR: TMPK, MEDIA_DIR: path.join(TMPK, 'media') }, encoding: 'utf8' });
    assert.strictEqual(r.status, 0, r.stderr);
    const u = JSON.parse(r.stdout);
    assert.ok(u.upgradesApplied.includes('2026-12-22-kart-start-lead'));
    assert.strictEqual(u.games.find((x) => x.id === 'g_kart').startLead, 20.4);
    assert.strictEqual(u.scenes.find((x) => x.gameId === 'g_kart').duration, 290);
    console.log('✓ MISSION 02：保存済みデータにスタートまでの 20.4秒 を入れる・場面を 20秒 のばす');
  }

  legacy.upgradesApplied = ['2026-12-20-hayato-kart-start'];
  fs.writeFileSync(path.join(TMP, 'content.json'), JSON.stringify(legacy));
  // 最終ランキングの直前の場面（Vol.6）に動画がある。会場画面がないので「動画が終わった」は届かない
  fs.mkdirSync(path.join(TMP, 'media'), { recursive: true });
  fs.writeFileSync(path.join(TMP, 'media', 'vol6.mp4'), Buffer.alloc(2048));
  fs.writeFileSync(path.join(TMP, 'media', 'member-p10.webp'), Buffer.alloc(64)); // しゅうとの写真（同梱）

  // ---------- 間違い探しの順位ボーナス（個数 → 提出の早い順・時間切れどうしは同じ順位・0個はなし） ----------
  {
    const { Engine } = require('../lib/engine');
    const content = seedContent();
    const eng = new Engine({ content, live: { games: {}, ledger: [] }, save() {}, saveLive() {} });
    const g = content.games.find((x) => x.id === 'g_toy');
    g.tapInstant = false; // まず「代表者が提出」の形
    const gs = eng.gstate('g_toy');
    const qid = g.questions[0].id;
    const ranks = () => eng.rankBonusRows(g).map((x) => [x.sid, x.rank, x.bonus]);
    gs.results = { tA: { [qid]: { hits: [1, 2, 3] } }, tB: { [qid]: { hits: [1, 2, 3] } }, tC: { [qid]: { hits: [1, 2, 3, 4] } } };
    gs.submitted = { tA: { at: 2000, auto: false }, tB: { at: 1000, auto: false }, tC: { at: 3000, auto: true } };
    assert.deepStrictEqual(ranks(), [['tC', 1, 30], ['tB', 2, 20], ['tA', 3, 10]], '個数が多いほうが上（時間切れでも）→ 同じ個数なら先に提出したほう');
    gs.results.tC = { [qid]: { hits: [1] } };
    gs.submitted = { tA: { at: 2000, auto: true }, tB: { at: 2001, auto: true }, tC: { at: 1500, auto: false } };
    assert.deepStrictEqual(ranks(), [['tA', 1, 30], ['tB', 1, 30], ['tC', 3, 10]], '時間切れどうしで同じ個数なら同じ順位');
    gs.submitted.tB = { at: 9000, auto: false };
    assert.deepStrictEqual(ranks(), [['tB', 1, 30], ['tA', 2, 20], ['tC', 3, 10]], '提出したほうが時間切れより上');
    gs.results.tC = {};
    assert.deepStrictEqual(ranks()[2], ['tC', 3, 0], '0個ならボーナスなし');
    // その場で判定：見つけた数 → その数に着いた早さ（最後に ○ を見つけた時刻）。提出はない
    g.tapInstant = true;
    const mk = (n, t0) => Array.from({ length: n }, (_, i) => ({ x: 1, y: 1, s: i, at: t0 + i * 10 }));
    gs.answers = { [qid]: { tA: { value: mk(3, 5000) }, tB: { value: mk(3, 4000) }, tC: { value: mk(4, 9000) } } };
    gs.results = { tA: { [qid]: { hits: [0, 1, 2] } }, tB: { [qid]: { hits: [0, 1, 2] } }, tC: { [qid]: { hits: [0, 1, 2, 3] } } };
    gs.submitted = { tA: { at: 99999, auto: true }, tB: { at: 99999, auto: true }, tC: { at: 9031, auto: false, complete: true } };
    assert.deepStrictEqual(ranks(), [['tC', 1, 30], ['tB', 2, 20], ['tA', 3, 10]], 'その場で判定：個数 → 先にその数を見つけたほう');
    console.log('✓ 間違い探しの順位ボーナス（個数 → 提出の早い順・時間切れどうしは同じ順位・0個はなし／その場で判定は 個数 → 見つけた早さ）');
  }

  // ---------- はじまりの流れ：開始前の待機は「本番スタート」待ち／ログイン待機は全員そろったら自動で次へ ----------
  {
    const { Engine } = require('../lib/engine');
    const content = seedContent();
    content.meta.autoPilot = true;
    const live = { games: {}, ledger: [], logins: {}, loginOrder: [], sceneIndex: 0, sceneStartedAt: Date.now(), eventStartedAt: null, phase: 'idle', sceneLog: {}, video: {}, bgm: { cmdId: 0 } };
    const eng = new Engine({ content, live, save() {}, saveLive() {}, saveSoon() {} });
    eng.onChange = () => {};
    assert.ok(content.scenes[0].standby);
    let plan = eng.autoPlan();
    assert.strictEqual(plan.wait, 'manual', '開始前の待機は運営のスタート待ち');
    assert.ok(eng.nextAction().start && /本番スタート/.test(eng.nextAction().label));
    const li = content.scenes.findIndex((x) => x.id === 's00');
    Object.assign(live, { sceneIndex: li, sceneStartedAt: Date.now(), eventStartedAt: Date.now() - 90000 });
    assert.ok(!eng.nextAction().start && /部隊紹介/.test(eng.nextAction().label), 'ログイン待機の「次へ」は部隊紹介へ');
    const phones = content.participants.filter((p) => eng.usesPhone(p));
    assert.ok(phones.length >= 10);
    phones.slice(0, -1).forEach((p) => { live.logins[p.id] = { firstAt: Date.now() - 20000 }; });
    plan = eng.autoPlan();
    assert.ok(plan.at && Math.abs(plan.at - (live.sceneStartedAt + content.scenes[li].duration * 1000)) < 50, 'そろうまでは場面の長さで次へ');
    assert.ok(/ログイン \d+ \/ \d+ 人/.test(plan.note), plan.note);
    const last = Date.now();
    live.logins[phones[phones.length - 1].id] = { firstAt: last };
    const plan2 = eng.autoPlan();
    assert.notStrictEqual(plan2.key, plan.key, 'ログインで予定を立て直す');
    assert.ok(plan2.at - last >= 5000 && plan2.at - last <= 7000, '全員そろったら参戦演出のあと（約6秒）で次へ：' + (plan2.at - last));
    // 子供（スマホを使わない）はログインしなくても「全員」に数えない
    assert.ok(content.participants.some((p) => p.role === 'child' && !live.logins[p.id]));
    console.log('✓ はじまりの流れ（開始前の待機 →「本番スタート」→ Vol.1 → ログイン待機は全員そろったら約6秒で部隊紹介へ・そろわなくても場面の長さで次へ）');
  }

  await startServer();
  const admin = client({ role: 'admin', password: PW });
  const nextPush = (s, ev, ms = 400) => new Promise((res) => { const t = setTimeout(res, ms); s.once(ev, () => { clearTimeout(t); setTimeout(res, 5); }); });
  const act = async (type, p = {}) => {
    const pushed = nextPush(admin, 'admin');
    const r = await admin.call('admin:action', { type, ...p });
    assert.ok(r.ok, `${type}: ${r.error}`);
    await pushed; await sleep(60);
    return r;
  };
  await waitFor(() => admin.state.content && admin.state.admin, 'admin connect');
  const C = () => admin.state.content;
  const A = () => admin.state.admin;

  // ---------- 保存済みデータの更新 ----------
  {
    const m = C().meta;
    assert.strictEqual(m.wantedRate, 1);
    assert.strictEqual(m.wantedUnit, 'COIN');
    assert.strictEqual(m.teamSubmit, 'leader');
    assert.strictEqual(m.includeChildrenInTeam, false);
    assert.strictEqual(m.childrenIndividual, false);
    const s17 = C().scenes.find((s) => s.id === 's17');
    const s18 = C().scenes.find((s) => s.id === 's18');
    assert.ok(!s17.manualStart, 'WANTED 最終ランキングの前では止まらない（部隊ランキングから続けて）');
    assert.strictEqual(s18.manualStart, true, 'エンディングのあとの部隊ランキングの前で止まる');
    assert.strictEqual(s17.revealOrder, 'top');
    assert.strictEqual(s18.revealOrder, 'top');
    assert.ok(C().upgradesApplied.includes('2026-12-20-rules-60min'));
    const toy = C().games.find((g) => g.id === 'g_toy');
    assert.strictEqual(toy.teamDraft, 'all', '間違い探しはチーム全員が丸を付けられる');
    assert.strictEqual(toy.tapTolerance, 1.6);
    assert.deepStrictEqual(toy.rules, TOY_RULES, 'ルールの文は短く（説明は映像で）');
    // HR（東京一家）
    // チームの紋章と黒金の色
    assert.ok(C().upgradesApplied.includes('2026-12-21-team-emblems'));
    const tm = (name) => C().teams.find((t) => t.name === name);
    assert.strictEqual(tm('東京一家').logo, '/assets/livant/emblem_tokyo.webp', '東京一家の紋章');
    assert.strictEqual(tm('福岡BOYZ').logo, '/assets/livant/emblem_fukuoka.webp');
    assert.strictEqual(tm('AAガールズ').logo, '/assets/livant/emblem_alliance.webp');
    assert.strictEqual(tm('東京一家').color, '#d9b45f', '以前の初期色 → 紋章に合わせた色');
    assert.strictEqual(tm('AAガールズ').color, '#c8473c', '大文字の色コードでも更新');
    assert.strictEqual(tm('福岡BOYZ').color, '#123456', '運営が変えた色はそのまま');
    assert.strictEqual(C().characters.find((x) => x.id === 'hayato').color, '#d6b46a', 'AIハヤトの丸枠は金');
    const sd = seedContent().design;
    for (const k of ['bg', 'panel', 'gold', 'accent', 'danger', 'text']) assert.strictEqual(C().design[k], sd[k], `画面の色 ${k} は黒と金に`);
    assert.ok(C().upgradesApplied.includes('2026-12-21-hr-division'));
    assert.strictEqual(C().teams.find((t) => t.name === '東京一家').division, 'HR', '東京一家は HR');
    const hrToy = toy.questions.filter((q) => q.division === 'HR');
    assert.strictEqual(hrToy.length, 1, 'HR の間違い探し');
    assert.strictEqual(hrToy[0].spots.length, 10);
    assert.ok(/HR_right\.png$/.test(hrToy[0].image2));
    const kartQs = C().games.find((g) => g.id === 'g_kart').questions;
    const hrKart = kartQs.filter((q) => q.id.startsWith('kart_HR_'));
    assert.strictEqual(hrKart.length, 70, 'HR の4択70問');
    assert.strictEqual(hrKart.filter((q) => !q.spare).length, 50, '本番50問・予備20問');
    assert.strictEqual(toy.tapCooldownSec, 10, 'はずれたら10秒ストップ');
    assert.ok(toy.rules.some((x) => x.includes('10秒ストップ')), '待ち時間のルール');
    // MISSION 01 はその場で判定（当たり ○・はずれ ×）
    assert.ok(C().upgradesApplied.includes('2026-12-22-toy-instant'));
    assert.strictEqual(toy.tapInstant, true, 'その場で判定');
    assert.strictEqual(toy.navigator.text, TOY_NAV, '案内のせりふ');
    // リハーサルの修正①：MISSION 02 は全チーム共通の問題（CR1・アライアンス1・HR1… の順に混ぜ、毎回シャッフル）
    const kartG = C().games.find((g) => g.id === 'g_kart');
    assert.ok(C().upgradesApplied.includes('2026-12-22-kart-shared'));
    assert.ok(kartQs.every((q) => !q.division), 'MISSION 02 の問題は事業部の区別なし');
    assert.deepStrictEqual(kartQs.slice(0, 4).map((q) => q.id), ['kart_CR_01', 'kart_Alliance_01', 'kart_HR_01', 'kart_CR_02']);
    assert.strictEqual(kartQs.filter((q) => !q.spare).length, 150, '本番は3事業部の 150問');
    assert.ok(kartQs.slice(150).every((q) => q.spare), '予備はうしろ');
    assert.strictEqual(kartG.shuffle, true);
    assert.strictEqual(kartG.screenClockOnly, true, '会場画面は指示とタイマー');
    assert.deepStrictEqual(kartG.rules, KART_RULES, kartG.rules.join(' / '));
    assert.ok(!kartG.rules.some((r) => r.includes('自分の事業部の問題')));
    assert.strictEqual(C().teams.find((t) => t.name === '福岡BOYZ').division, 'Alliance', '空の事業部はチーム名から');
    assert.strictEqual(C().teams.find((t) => t.name === 'AAガールズ').division, 'CR');
    // リハーサルの修正②：MISSION 03 は秘密兵器10個すべて・1問30秒・各10 COIN／子供はスマホを使わない
    const gest = C().games.find((g) => g.id === 'g_gesture');
    assert.ok(gest.questions.length === 10 && gest.questions.every((q) => !q.spare && q.points === 10 && q.time === 0), '10問・各10 COIN');
    assert.strictEqual(gest.questionTime, 30);
    assert.strictEqual(C().scenes.find((x) => x.gameId === 'g_gesture').duration, 455);
    assert.deepStrictEqual(gest.rules, GESTURE_RULES);
    assert.strictEqual(C().meta.childrenPhones, false, '子供はスマホを使わない');
    // リハーサルの修正④：FINAL MISSION（CASE 1222・黒幕 AI HAYATO）
    assert.ok(C().upgradesApplied.includes('2026-12-22-final-hayato'));
    const fx = C().games.find((g) => g.id === 'g_filex');
    assert.strictEqual(fx.title, '消えた豪華景品と完全犯罪');
    assert.strictEqual(fx.questions.length, 4);
    assert.strictEqual(fx.mode, 'host', '4つのステージを1問ずつ');
    assert.deepStrictEqual(fx.suspects, ['kuroko_n', 'prize_staff', 'nakakura']);
    assert.ok(fx.questions.every((q) => q.clue), '各ステージに手がかりカード');
    assert.deepStrictEqual(fx.questions.map((q) => q.points), [20, 20, 30, 30]);
    assert.deepStrictEqual(C().evidence.map((e) => e.title), ['関係者台帳', '保管室', '棚と端末', '当日の記録', '管理規程', 'ミッション履歴', '監査ログ', '初動の音声記録']);
    assert.ok(!C().evidence.some((e) => /FILE X|H-01/.test(e.detail)), '以前の FILE X の話は残らない');
    assert.strictEqual(C().evidence.find((e) => e.id === 'E-03').image, 'my_photo.png', '運営が入れた画像はそのまま');
    const order = C().scenes.map((x) => x.gameId || x.id);
    assert.ok(!order.includes('s14'), '証拠ファイルの場面はなくなる');
    // FINAL MISSION の作り直し：謎解き捜査（g_case）の1場面。前の4ステージと「犯人の特定」は控え（タイムラインには出ない）
    assert.ok(C().upgradesApplied.includes('2026-12-22-final-case'));
    assert.ok(!order.includes('g_filex') && !order.includes('g_culprit'), '前の FINAL MISSION と犯人の特定の場面はなし');
    assert.strictEqual(C().games.filter((g) => g.id === 'g_case').length, 1);
    assert.strictEqual(C().games.find((g) => g.id === 'g_case').mode, 'hunt');
    assert.strictEqual(order.indexOf('g_case') + 1, order.indexOf('s16'), 'FINAL MISSION のあとは Vol.6');
    assert.strictEqual(order.indexOf('s13') + 1, order.indexOf('g_case'), 'Vol.5 のあとが FINAL MISSION');
    assert.deepStrictEqual(C().scenes.find((x) => x.gameId === 'g_case').unlockEvidence, ['E-01', 'E-02', 'E-03', 'E-04', 'E-05', 'E-06', 'E-07', 'E-08']);
    assert.strictEqual(C().scenes.find((x) => x.gameId === 'g_case').duration, CASE_SCENE_SEC, 'FINAL は説明30秒＋捜査12分＋集計');
    assert.strictEqual(C().scenes.find((x) => x.gameId === 'g_case').bgm, 'bgm_detective.mp3');
    assert.ok(C().evidence.find((e) => e.id === 'E-07').detail.includes('申請者メモ：のいにくにみくらとにに'), '監査ログに暗号のメモ（かな入力）');
    assert.ok(C().evidence.find((e) => e.id === 'E-07').detail.includes('モールス信号'), '監査ログの番号はモールス信号');
    assert.ok(C().evidence.find((e) => e.id === 'E-08').detail.includes('いろは歌'), '音声記録の最後に「いろは歌」の番号');
    // FINAL MISSION はチーム戦（12分・調べないと解けない謎）
    assert.ok(C().upgradesApplied.includes('2026-12-22-final-team'));
    const cg = C().games.find((g) => g.id === 'g_case');
    assert.strictEqual(cg.scope, 'team', 'FINAL はチーム戦');
    assert.strictEqual(cg.teamDraft, 'all');
    assert.strictEqual(cg.timeLimit, 720, '捜査12分');
    assert.deepStrictEqual(cg.hunt.speedBonus, [30, 20, 10]);
    assert.ok(cg.rules.some((x) => x.includes('チーム戦')), cg.rules.join(' / '));
    assert.ok(cg.questions.some((q) => /いろは歌/.test(q.prompt + q.explanation)), '新しい謎');
    // Vol.1 からエンディングまで止まらない：エンディングは Vol.6 のすぐあと → 部隊ランキング（運営がスタート）→ WANTED → 表彰
    assert.ok(C().upgradesApplied.includes('2026-12-22-ending-nonstop'));
    assert.deepStrictEqual(order.slice(order.indexOf('g_case')), ['g_case', 's16', 's20', 's18', 's17', 's19'], order.join(','));
    assert.deepStrictEqual(C().scenes.filter((x) => x.manualStart).map((x) => x.id), ['s18'], '止まるのはエンディングのあとだけ');
    assert.strictEqual(s18.bgm, 'bgm_ranking.mp3', 'エンディングの曲のあと、ランキングの曲を流し直す');
    assert.strictEqual(s17.bgm, '', '2つ目のランキングは曲を流しっぱなし');
    assert.ok(!order.includes('s10'), '中間発表はなし（ランキングはエンディングのあと）');
    assert.strictEqual(C().scenes.find((x) => x.id === 's16').duration, 72, 'Vol.6 修正版は1分12秒');
    assert.deepStrictEqual(C().scenes.find((x) => x.id === 's02').unlockEvidence, [], 'Vol.1 では資料を出さない');
    assert.deepStrictEqual(['g_toy', 'g_kart', 'g_gesture', 'g_monster'].map((id) => C().games.find((g) => g.id === id).unlockEvidence.join()), ['E-03', 'E-02', 'E-08', 'E-04'], '任務ごとに資料1点');
    assert.strictEqual(C().characters.find((x) => x.id === 'hayato').role, '案内AI（SYS-0318）');
    assert.deepStrictEqual(C().missions.map((m) => m.id), ['mi3'], 'サイドミッション2つ（握手・合言葉）は外す。運営が足したものはそのまま');
    const end = C().scenes.find((s) => s.type === 'ending');
    assert.strictEqual(end.video, '', 'エンディングは動画なし（黒い画面のエンドロール）');
    assert.strictEqual(end.bgm, 'bgm_ending.mp3');
    assert.strictEqual(end.bgmLoop, false, 'エンディングの曲は1回だけ');
    assert.strictEqual(end.duration, 230);
    assert.strictEqual(end.rollSec, ENDING_ROLL_SEC, 'エンドロールは少し早く');
    assert.ok(Array.isArray(end.credits) && end.credits.length, 'エンドロールの文');
    assert.ok(!C().scenes.some((s) => s.title === '中間ストーリー' || s.video === 'mid_story.mp4'), '中間ストーリーはなくなる');
    assert.deepStrictEqual(C().scenes.find((s) => s.id === 's11').unlockEvidence, [], 'Vol.4 では資料を出さない（MISSION 04 の結果で 04 当日の記録）');
    assert.strictEqual(C().scenes[C().scenes.findIndex((s) => s.gameId === 'g_gesture') + 1].id, 's11', 'MISSION 03 のあとは Vol.4');
    // リハーサル2回目の修正：間違い探し4分＋順位ボーナス／MISSION 04 は3セット／FINAL は4ステージ／Vol.1 は1分30秒／MISSION 03 の背景動画
    assert.ok(C().upgradesApplied.includes('2026-12-22-rehearsal2'));
    assert.strictEqual(toy.timeLimit, 240, '捜索4分');
    assert.deepStrictEqual(toy.rankBonus, [30, 20, 10]);
    assert.ok(toy.rules.some((x) => x.includes('捜索4分')), toy.rules.join(' / '));
    assert.strictEqual(C().scenes.find((x) => x.gameId === 'g_toy').duration, 305);
    const mon = C().games.find((g) => g.id === 'g_monster');
    assert.deepStrictEqual(mon.memory.sets.filter((st) => !st.spare).map((st) => st.id), ['w1', '12', '02']);
    assert.ok(!mon.questions.some((q) => q.id.startsWith('mem_old_')), '以前の問題は残らない');
    assert.ok(mon.questions.some((q) => q.type === 'grid' && q.set === '02'), '盤面うめ');
    assert.strictEqual(mon.memory.images['ゲンガー'], 'my_gengar.png', '運営が入れた画像はそのまま');
    assert.ok(/^pk_.*\.webp$/.test(mon.memory.images['ポッポ']), '同梱のポケモン画像');
    assert.strictEqual(mon.title, 'ポケモン記憶チャレンジ');
    assert.strictEqual(mon.totalPoints, 0);
    assert.strictEqual(C().scenes.find((x) => x.gameId === 'g_monster').duration, 530);
    assert.ok(['prize_staff', 'nakakura'].every((id) => C().characters.some((x) => x.id === id)), '新しい容疑者');
    assert.strictEqual(C().scenes.find((x) => x.id === 's02').duration, 90, 'Vol.1 は1分30秒');
    assert.strictEqual(gest.bgVideo, 'bg_gesture.mp4', 'MISSION 03 の背景動画');
    assert.strictEqual(gest.bgVideoWhen, 'play');
    // 最終調整：オープニング → ログイン＆部隊紹介（QR）→ Vol.1.5 → MISSION 01／説明は短く／MISSION 02 はスマホにも背景動画／FINAL は2分＋ひとこと
    assert.ok(C().upgradesApplied.includes('2026-12-22-final-polish'));
    const ids = C().scenes.map((x) => x.id);
    // はじまりの流れ：開始前の待機 → Vol.1 → ログイン待機 → 部隊紹介 → Vol.1.5 → MISSION 01（システム起動はなし）
    assert.ok(C().upgradesApplied.includes('2026-12-22-opening-order'));
    assert.ok(C().scenes[0].type === 'lobby' && C().scenes[0].standby, '最初は開始前の待機');
    assert.deepStrictEqual(ids.slice(1, 5), ['s02', 's00', 's03', 's03b']);
    assert.ok(!ids.includes('s01'), 'システム起動はなし');
    const lob = C().scenes.find((x) => x.id === 's00');
    assert.strictEqual(lob.duration, 180, 'ログイン待機は最長3分');
    assert.strictEqual(lob.bgm, 'bgm_lobby.mp3');
    assert.strictEqual(ids.indexOf('s03b') + 1, C().scenes.findIndex((x) => x.gameId === 'g_toy'), 'Vol.1.5 は MISSION 01 の直前');
    assert.strictEqual(C().scenes.filter((x) => x.video === 'vol1_5.mp4').length, 1);
    const vs = C().scenes.find((x) => x.id === 's03');
    assert.strictEqual(vs.joinQr, true);
    assert.strictEqual(vs.title, '部隊紹介');
    assert.strictEqual(vs.duration, 25, '部隊紹介は短め');
    assert.strictEqual(vs.navigator, '3つの部隊がそろった！ いよいよ任務開始です！');
    assert.strictEqual(vs.bgm, 'bgm_lobby.mp3', '部隊紹介はログイン待機の曲（空欄だと無音）');
    // 子供は「一緒に参戦する大人」といっしょに出る（あいと＝前田社長・しゅうと＝中倉・おうせい＝小田）
    assert.ok(C().upgradesApplied.includes('2026-12-22-kids-with-parent'));
    const byName = (n) => C().participants.find((p) => p.name === n);
    assert.strictEqual(byName('しゅうと').parentId, byName('中倉').id);
    assert.strictEqual(byName('あいと').parentId, byName('前田社長').id);
    assert.strictEqual(byName('おうせい').parentId, byName('小田').id);
    assert.strictEqual(byName('しゅうと').photo, 'member-p10.webp', '同梱の写真');
    assert.strictEqual(byName('あいと').photo, '', '写真のファイルがなければ入れない');
    assert.strictEqual(kartG.phoneBgVideo, 'bg_kart_phone.mp4', 'スマホの背景動画');
    assert.strictEqual(kartG.bgVideo, 'bg_kart.mp4');
    assert.strictEqual(kartG.steps[0].sec, 30, '説明は短く');
    assert.strictEqual(C().scenes.find((x) => x.gameId === 'g_kart').duration, 290, 'MISSION 02 の場面：曲の「スタート！」まで待つ分 20秒 のばす');
    assert.strictEqual(kartG.startLead, 20.4, 'MISSION 02：曲の「3・2・1・スタート！」で問題を出す');
    assert.deepStrictEqual(mon.rules, MON_RULES);
    assert.deepStrictEqual(fx.rules, FINAL_RULES);
    assert.strictEqual(fx.questionTime, 120);
    assert.ok(fx.questions.every((q) => q.time === 120 && q.aside), 'FINAL は1ステージ2分・AIハヤトのひとこと');
    assert.strictEqual(fx.fastBonus, 5, '早押しボーナス');
    assert.strictEqual(fx.drumrollSec, 4, 'ドラムロール');
    assert.strictEqual(fx.revealSec, 20);
    console.log('✓ 保存済みデータを本番ルールに更新（WANTEDはポイント・代表者のみ・子供はチームのみ・1位から公開・最終ランキングの前で停止・エンディングはエンドロール・中間ストーリーなし・東京一家は HR）');
  }

  await act('autoPilot', { on: false });
  // 初期データの代表者（名簿ファイルがあるとき）はいったん外し、このテストの中で付け直して確かめる
  for (const t of C().teams) await act('setLeader', { teamId: t.id, pid: '' });
  const sceneIdx = (gid) => C().scenes.findIndex((s) => s.gameId === gid);
  const G = (id) => C().games.find((g) => g.id === id);
  const coins = (pid) => A().scores.individual.concat(A().scores.junior).find((r) => r.pid === pid)?.coins || 0;
  const person = (pid) => C().participants.find((p) => p.id === pid);

  // 参加者ログイン（p01・p02＝東京一家の大人、p05＝東京一家の子供、p07＝福岡BOYZの大人）
  const P = {};
  for (const pid of ['p01', 'p02', 'p05', 'p07']) {
    const s = client({ role: 'player' });
    await waitFor(() => s.connected, 'player connect');
    const r = await s.call('player:claim', { pid });
    assert.ok(r.ok && r.token, 'claim ' + pid);
    P[pid] = s;
  }
  await waitFor(() => P.p07.state.me, 'me arrives');
  // スマホ・会場画面にもチームの紋章が届く
  assert.ok(P.p07.state.me.team && /^\/assets\/livant\/emblem_\w+\.webp$/.test(P.p07.state.me.team.logo), 'スマホにチームの紋章');
  assert.ok(P.p07.state.view.teams.every((t) => /emblem_\w+\.webp$/.test(t.logo)), '全チームの紋章');

  // ---------- チーム戦：回答代表者のスマホだけ ----------
  await act('setLeader', { teamId: 'tA', pid: 'p01' });
  assert.strictEqual(C().teams.find((t) => t.id === 'tA').leaderId, 'p01');
  const bad = await admin.call('admin:action', { type: 'setLeader', teamId: 'tA', pid: 'p07' });
  assert.ok(!bad.ok, '別のチームの人は代表者にできない');
  await act('goto', { index: sceneIdx('g_gesture') });
  await act('next'); // Q1
  const gq = G('g_gesture').questions[0];
  await waitFor(() => P.p02.state.me.play && P.p02.state.me.play.qId === gq.id, 'gesture q');
  assert.deepStrictEqual(P.p02.state.me.play.watchOnly, { leaderName: person('p01').name }, '代表者以外は見るだけ');
  assert.ok(!P.p01.state.me.play.watchOnly, '代表者は操作できる');
  assert.ok(P.p05.state.me.play.kidCard && P.p05.state.me.play.watchOnly, '子供は演者カード（回答はしない）');
  assert.ok(!P.p07.state.me.play.watchOnly, '代表者のいないチームは全員操作できる');
  let r = await P.p02.call('player:draft', { gameId: 'g_gesture', qId: gq.id, value: gq.answer });
  assert.ok(!r.ok && /代表/.test(r.error), '代表者以外は選べない');
  r = await P.p02.call('player:answer', { gameId: 'g_gesture', qId: gq.id, value: gq.answer });
  assert.ok(!r.ok, '代表者以外は確定できない');
  r = await P.p05.call('player:answer', { gameId: 'g_gesture', qId: gq.id, value: gq.answer });
  assert.ok(!r.ok, '子供も確定できない');
  r = await P.p01.call('player:draft', { gameId: 'g_gesture', qId: gq.id, value: gq.answer });
  assert.ok(r.ok, r.error);
  await waitFor(() => P.p02.state.me.play.draft && P.p02.state.me.play.draft.value === gq.answer, '代表者の選択がチームに見える');
  r = await P.p01.call('player:answer', { gameId: 'g_gesture', qId: gq.id, value: gq.answer });
  assert.ok(r.ok, r.error);
  r = await P.p07.call('player:answer', { gameId: 'g_gesture', qId: gq.id, value: (gq.answer + 1) % 10 });
  assert.ok(r.ok, r.error);
  const tA = C().participants.filter((p) => p.teamId === 'tA' && p.competing !== false).map((p) => p.id);
  const before = Object.fromEntries(tA.map((pid) => [pid, coins(pid)]));
  await act('next'); // close
  await act('next'); // reveal
  for (const pid of tA) assert.strictEqual(coins(pid) - before[pid], 10, `チームの全員（子供も）に +10：${pid}`);
  // 代表者のスマホが使えない → その場で代表者を変える
  await act('setLeader', { teamId: 'tA', pid: 'p02' });
  await waitFor(() => !P.p02.state.me.play.watchOnly && P.p01.state.me.play.watchOnly, '代表者の切り替え');
  await act('setLeader', { teamId: 'tA', pid: 'p01' });
  // 代表者がまだログインしていない（ログインの記録がない）チームは、大人のメンバーが代わりに操作できる（子供はできない）
  {
    const out = await P.p01.call('player:logout', {});
    assert.ok(out.ok, out.error);
  }
  await act('clearLogin', { pid: 'p01' });
  await waitFor(() => !P.p02.state.me.play.watchOnly && P.p02.state.me.play.canSubmit, '代表者が未ログインなら大人のメンバーが操作できる');
  assert.ok(P.p05.state.me.play.watchOnly && !P.p05.state.me.play.canSubmit, '子供は代わりにならない');
  assert.strictEqual(P.p02.state.me.play.leaderName, person('p01').name);
  {
    const back = await P.p01.call('player:claim', { pid: 'p01' });
    assert.ok(back.ok, back.error);
  }
  await waitFor(() => P.p02.state.me.play.watchOnly && !P.p02.state.me.play.canSubmit, '代表者がログインしたら代表者だけに戻る');
  // 子供は代表者にできない。代表者が削除・別チームへ移動された（古い ID が残っている）チームは「代表者なし」＝全員が操作できる
  r = await admin.call('admin:action', { type: 'setLeader', teamId: 'tA', pid: 'p05' });
  assert.ok(!r.ok && /子供/.test(r.error), '子供は代表者にできない');
  {
    const teams = JSON.parse(JSON.stringify(C().teams));
    teams.find((t) => t.id === 'tA').leaderId = 'p_deleted';
    await act('saveContent', { key: 'teams', value: teams });
    await waitFor(() => !P.p02.state.me.play.watchOnly && !P.p01.state.me.play.watchOnly && P.p02.state.me.play.canSubmit, '古い代表者 ID のチームは全員が操作できる');
    assert.strictEqual(P.p02.state.me.play.leaderName, '');
    assert.strictEqual(P.p02.state.me.team.leaderId, '');
  }
  await act('setLeader', { teamId: 'tA', pid: 'p01' });
  await act('do', { id: 'result' });
  console.log('✓ チーム戦は代表者のスマホだけ操作（代表者の選択は全員に表示・代表者なしのチームは全員・代表者が未ログインなら大人が代わり・その場で代表者を変更・子供は代表者にしない・削除された代表者は無効）');

  // ---------- 間違い探し：丸はチーム全員で付けて全員に共有・提出は代表者・指のずれも当たり ----------
  // （運営画面で「その場で判定」を OFF にしたときの形。ON の形はこのあとで確かめる）
  {
    await act('saveContent', { key: 'games', value: C().games.map((g) => (g.id === 'g_toy' ? { ...g, tapInstant: false, tapCooldownSec: 15 } : g)) });
    await act('goto', { index: sceneIdx('g_toy') });
    await act('next'); // スタート（3秒のカウントダウン）
    await sleep(3100);
    const toy = G('g_toy');
    const pq = await waitFor(() => P.p02.state.me.play && P.p02.state.me.play.questions && P.p02.state.me.play.questions[0], 'toy question');
    assert.ok(!P.p02.state.me.play.watchOnly, '代表者以外も丸を付けられる');
    assert.strictEqual(P.p02.state.me.play.canSubmit, false, '提出は代表者だけ');
    assert.strictEqual(P.p01.state.me.play.canSubmit, true);
    assert.ok(!pq.spots || !pq.spots.length, '答えの位置はスマホに送らない');
    const q = toy.questions.find((x) => x.id === pq.id);
    const [s1, s2, s3] = q.spots;
    const tap = (who, x, y, qid = q.id, remove = false) => P[who].call('player:tap', { gameId: 'g_toy', qId: qid, x, y, remove });
    const marks = (who, qid = q.id) => ((P[who].state.me.play.drafts || {})[qid] || {}).value || [];
    const setCool = (sec) => act('saveContent', { key: 'games', value: C().games.map((g) => (g.id === 'g_toy' ? { ...g, tapCooldownSec: sec } : g)) });
    // あてずっぽう防止：だれかが丸を1つ付けたら、チームの全員が15秒は次の丸を付けられない（消すのはいつでも・別のチームは関係なし）
    {
      assert.strictEqual(P.p01.state.me.play.tapCooldownSec, 15);
      r = await tap('p02', s1.x, s1.y); assert.ok(r.ok, r.error);
      r = await tap('p01', s2.x, s2.y);
      assert.ok(!r.ok && r.locked && r.wait >= 14 && r.wait <= 15, '15秒は次の丸を付けられない：' + JSON.stringify(r));
      assert.ok(r.error.includes(person('p02').name), '付けた人の名前：' + r.error);
      await waitFor(() => P.p05.state.me.play.tapLock && P.p05.state.me.play.tapLock[q.id] && P.p05.state.me.play.tapLock[q.id].by === 'p02', 'チーム全員のスマホに待ち時間');
      assert.strictEqual(P.p05.state.me.play.tapLock[q.id].byName, person('p02').name);
      r = await tap('p02', s3.x, s3.y); assert.ok(!r.ok && r.locked, '付けた本人も待つ');
      r = await tap('p02', s1.x, s1.y, q.id, true); assert.ok(r.ok && r.removed, '待ち中でも丸は消せる');
      r = await tap('p02', s1.x, s1.y); assert.ok(!r.ok && r.locked, '消しても待ち時間は戻らない');
      const oq = P.p07.state.me.play.questions[0].id;
      assert.ok(!(P.p07.state.me.play.tapLock || {})[oq], '別のチームは待たない');
      r = await tap('p07', 50, 50, oq); assert.ok(r.ok && !r.dup, r.error);
      r = await tap('p07', 50, 50, oq, true); assert.ok(r.ok && r.removed);
      // 待ち時間が終われば、また付けられる（1秒にして確かめる）
      await setCool(1);
      await sleep(1100);
      r = await tap('p01', s2.x, s2.y); assert.ok(r.ok, '設定を変えると、すぐその秒数になる：' + r.error);
      r = await tap('p05', s3.x, s3.y); assert.ok(!r.ok && r.locked && r.wait === 1);
      await sleep(1100);
      r = await tap('p05', s3.x, s3.y); assert.ok(r.ok, '待ち時間が終われば付けられる：' + r.error);
      r = await tap('p01', s2.x, s2.y, q.id, true); assert.ok(r.ok && r.removed);
      r = await tap('p05', s3.x, s3.y, q.id, true); assert.ok(r.ok && r.removed);
      await setCool(0); // ここから先は待ちなしで確かめる
      await waitFor(() => marks('p01').length === 0 && !P.p01.state.me.play.tapLock, '丸なし・待ちなし');
    }
    // 代表者ではない p02 が、1か所目を少しずらして押す（データの円の 1.3 倍の位置）
    r = await tap('p02', s1.x + s1.r * 1.3, s1.y);
    assert.ok(r.ok, r.error);
    await waitFor(() => marks('p01').some((t) => t.by === 'p02'), '代表者のスマホにすぐ出る');
    await waitFor(() => marks('p05').some((t) => t.by === 'p02'), '子供のスマホにも出る');
    // 代表者が2か所目、子供が3か所目
    r = await tap('p01', s2.x, s2.y); assert.ok(r.ok, r.error);
    r = await tap('p05', s3.x, s3.y); assert.ok(r.ok, r.error);
    // 同じ丸をもう一度押すと消える → もう一度付ける
    // 2人がほぼ同じ所を同時に押しても、丸は消えない（重ならないように1つにまとめる）
    r = await tap('p02', s2.x + 0.8, s2.y); assert.ok(r.ok && r.dup && !r.removed, '同じ所を押しても消えない：' + JSON.stringify(r));
    assert.strictEqual(marks('p01').length, 3);
    // ほかの人が付けたばかり（1.5秒以内）の丸は、消すタップでも消さない
    const s2mark = marks('p01').find((t) => t.by === 'p01' && Math.abs(t.x - s2.x) < 0.01);
    r = await tap('p02', s2mark.x, s2mark.y, q.id, true); assert.ok(r.ok && !r.removed && r.recent, '付けたばかりの丸は守る：' + JSON.stringify(r));
    // 自分の丸は、丸の上をタップすると消える → もう一度付ける
    r = await tap('p01', s2mark.x, s2mark.y, q.id, true); assert.ok(r.ok && r.removed, '丸の上をタップすると消える');
    await waitFor(() => marks('p02').length === 2, '消えたのも共有');
    r = await tap('p01', s2.x, s2.y); assert.ok(r.ok && !r.removed);
    // 古いページ（丸の一覧ごと送る）からの上書きは受け付けない（ほかの人の丸が消えるため）
    r = await P.p02.call('player:draft', { gameId: 'g_toy', qId: q.id, value: [] });
    assert.ok(!r.ok && /読み込み直/.test(r.error), '丸の一覧の上書きは不可');
    await sleep(1600);
    // 1.5秒たてば、ほかの人の丸も消せる（消して付け直す）
    r = await tap('p02', s2.x, s2.y, q.id, true); assert.ok(r.ok && r.removed, 'ほかの人の丸も消せる');
    r = await tap('p01', s2.x, s2.y); assert.ok(r.ok);
    // 違いのない所（どの違いからも遠い所）
    const far = [];
    for (let x = 3; x < 100 && far.length < 12; x += 6) for (let y = 3; y < 100 && far.length < 12; y += 9) {
      if (q.spots.every((sp) => Math.hypot(sp.x - x, (sp.y - y) * q.aspect) > sp.r * 2.5)) far.push([x, y]);
    }
    r = await tap('p02', far[0][0], far[0][1]); assert.ok(r.ok, r.error);
    await waitFor(() => marks('p01').length === 4, '4つの丸が共有');
    // 別のチームには見えない
    const otherQ = P.p07.state.me.play.questions[0].id;
    assert.ok(!marks('p07', otherQ).some((t) => ['p01', 'p02', 'p05'].includes(t.by)), '別のチームには見えない');
    // 丸は最大10個（代表者のいないチーム p07）
    for (let i = 0; i < 10; i++) { r = await tap('p07', far[i][0], far[i][1], otherQ); assert.ok(r.ok, r.error); }
    r = await tap('p07', far[10][0], far[10][1], otherQ);
    assert.ok(!r.ok && /最大 10/.test(r.error), '11個目は付けられない');
    // p07 のチームは丸を消して、自分の絵の違いを 3か所（東京一家と同じ個数）。提出は東京一家のあと
    for (let i = 0; i < 10; i++) { r = await tap('p07', far[i][0], far[i][1], otherQ, true); assert.ok(r.ok && r.removed, '自分の丸を消す ' + i); }
    const oSpots = toy.questions.find((x) => x.id === otherQ).spots;
    for (let i = 0; i < 3; i++) { r = await tap('p07', oSpots[i].x, oSpots[i].y, otherQ); assert.ok(r.ok, r.error); }
    // 提出は代表者だけ
    r = await P.p02.call('player:submitSheet', { gameId: 'g_toy' });
    assert.ok(!r.ok && /代表/.test(r.error), '代表者以外は提出できない');
    r = await P.p01.call('player:submitSheet', { gameId: 'g_toy' });
    assert.ok(r.ok, r.error);
    r = await tap('p02', s3.x, s3.y);
    assert.ok(!r.ok, '提出後は丸を変えられない');
    await sleep(20);
    r = await P.p07.call('player:submitSheet', { gameId: 'g_toy' });
    assert.ok(r.ok, r.error);
    const before = Object.fromEntries(tA.concat('p07').map((pid) => [pid, coins(pid)]));
    await act('next'); // 締切
    await act('next'); // 答え
    for (const pid of tA) assert.strictEqual(coins(pid) - before[pid], 60, `3か所正解 +30 ＋ 1位ボーナス +30 → チーム全員：${pid}`);
    assert.strictEqual(coins('p07') - before.p07, 50, '3か所正解 +30 ＋ 2位ボーナス +20（同じ個数で提出があと）');
    await waitFor(() => P.p01.state.view.game.teamRank, 'team rank');
    assert.deepStrictEqual(P.p01.state.view.game.teamRank.map((x) => [x.sid, x.rank, x.found, x.bonus]), [['tA', 1, 3, 30], ['tB', 2, 3, 20], ['tC', 3, 0, 0]], '同じ個数なら先に提出したチームが上');
    const res = P.p02.state.me.play.results[q.id];
    assert.ok(res && res.score === 30 && res.hits && res.hits.length === 3, '代表者以外のスマホにも結果：' + JSON.stringify(res));
    // 会場画面：事業部ごとの答え（正解の位置とチームの丸）
    const scr = client({ role: 'screen' });
    const sol = await waitFor(() => scr.state.view && scr.state.view.game && scr.state.view.game.solutions, 'screen solutions');
    const mine = sol.find((x) => x.id === q.id);
    assert.ok(mine && mine.spots.length === 10 && mine.teams.some((t) => t.tid === 'tA' && t.marks.length === 4 && t.hits.length === 3), '会場画面に答えとチームの丸');
    scr.close();
    await act('do', { id: 'result' });
    console.log('✓ 間違い探し・その場で判定 OFF（丸を付けたらチーム全員15秒待ち・消すのはいつでも・別チームは関係なし・チーム全員が丸を付けて全員に共有・同時に押しても消えない・丸の上で消す・最大10個・提出は代表者・指のずれも当たり・会場に答え）');
  }

  // ---------- 間違い探し・その場で判定（当たり ○ はチームで共有・はずれ × はチーム全員10秒ストップ・全部見つけたら自動で終わり） ----------
  {
    await act('saveContent', { key: 'games', value: C().games.map((g) => (g.id === 'g_toy' ? { ...g, tapInstant: true, tapCooldownSec: 10 } : g)) });
    // AAガールズ（tC）の人もログイン（全チームが全部見つけたら時間を待たずに締切）
    const tcPid = C().participants.find((p) => p.teamId === 'tC' && p.role !== 'child' && p.competing !== false).id;
    const pc = client({ role: 'player' });
    await waitFor(() => pc.connected, 'tC connect');
    assert.ok((await pc.call('player:claim', { pid: tcPid })).ok);
    await act('resetGame', { gameId: 'g_toy' });
    await act('goto', { index: sceneIdx('g_toy') });
    await act('next'); // スタート
    await sleep(3100);
    const toy = G('g_toy');
    const pq = await waitFor(() => P.p02.state.me.play && P.p02.state.me.play.tapInstant && P.p02.state.me.play.questions && P.p02.state.me.play.questions[0], 'toy question');
    const q = toy.questions.find((x) => x.id === pq.id);
    const tap = (who, x, y, qid = q.id, remove = false) => (who === 'pc' ? pc : P[who]).call('player:tap', { gameId: 'g_toy', qId: qid, x, y, remove });
    const marks = (who, qid = q.id) => ((P[who].state.me.play.drafts || {})[qid] || {}).value || [];
    const far = (qq) => { for (let y = 3; y < 98; y += 4) for (let x = 3; x < 98; x += 4) if (qq.spots.every((sp) => Math.hypot(sp.x - x, (sp.y - y) * (qq.aspect || 0.75)) > sp.r * 2.5)) return [x, y]; return null; };
    const [fx0, fy0] = far(q);
    // 当たり：指のずれ（半径の 1.3 倍）でも当たり。○ は違いの場所に付き、チーム全員に出る。待ち時間なし
    r = await tap('p02', q.spots[0].x + q.spots[0].r * 1.3, q.spots[0].y);
    assert.ok(r.ok && r.hit && r.count === 1 && !r.done, '当たり：' + JSON.stringify(r));
    await waitFor(() => marks('p05').length === 1, '子供のスマホにも ○');
    assert.deepStrictEqual([marks('p01')[0].x, marks('p01')[0].y], [q.spots[0].x, q.spots[0].y], '○ は違いの場所に');
    r = await tap('p01', q.spots[1].x, q.spots[1].y); assert.ok(r.ok && r.hit, '当たりのあとは待たない');
    r = await tap('p05', q.spots[0].x, q.spots[0].y); assert.ok(r.ok && r.dup, 'もう見つけた場所');
    r = await tap('p01', q.spots[0].x, q.spots[0].y, q.id, true); assert.ok(r.ok && !r.removed && marks('p01').length === 2, '○ は消せない');
    // はずれ：× ・チーム全員が10秒ストップ（別のチームは関係なし）
    r = await tap('p02', fx0, fy0);
    assert.ok(r.ok && r.miss && r.wait === 10, 'はずれ：' + JSON.stringify(r));
    r = await tap('p01', q.spots[2].x, q.spots[2].y);
    assert.ok(!r.ok && r.locked && r.wait >= 9 && r.wait <= 10, '10秒ストップ：' + JSON.stringify(r));
    assert.ok(r.error.includes(person('p02').name), 'はずれた人の名前：' + r.error);
    await waitFor(() => P.p05.state.me.play.tapLock && P.p05.state.me.play.tapLock[q.id] && P.p05.state.me.play.tapLock[q.id].by === 'p02', 'チーム全員のスマホに待ち時間');
    await waitFor(() => P.p01.state.me.play.tapMiss && P.p01.state.me.play.tapMiss[q.id] && P.p01.state.me.play.tapMiss[q.id][0].by === 'p02', 'チームのスマホに ×');
    const oq = P.p07.state.me.play.questions[0];
    const oFull = toy.questions.find((x) => x.id === oq.id);
    r = await tap('p07', oFull.spots[0].x, oFull.spots[0].y, oq.id); assert.ok(r.ok && r.hit, '別のチームは待たない');
    r = await P.p01.call('player:submitSheet', { gameId: 'g_toy' });
    assert.ok(!r.ok && /自動で終わり/.test(r.error), '提出ボタンはない');
    // 待ち時間を 1 秒にして、のこりを全部見つける → 自動で終わり（その時刻が記録される）
    await act('saveContent', { key: 'games', value: C().games.map((g) => (g.id === 'g_toy' ? { ...g, tapCooldownSec: 1 } : g)) });
    await sleep(1100);
    for (let i = 2; i < q.spots.length; i++) { r = await tap(i % 2 ? 'p01' : 'p02', q.spots[i].x, q.spots[i].y); assert.ok(r.ok && r.hit, 'spot ' + i + ' ' + JSON.stringify(r)); }
    assert.ok(r.done, '全部見つけた');
    await waitFor(() => P.p05.state.me.play.submitted && P.p05.state.me.play.submitted.complete, 'チーム全員に「全部見つけた」');
    r = await tap('p05', fx0, fy0); assert.ok(!r.ok && /全部見つけました/.test(r.error));
    const scr = client({ role: 'screen' });
    const lv = await waitFor(() => scr.state.view && scr.state.view.game && scr.state.view.game.tapLive, 'venue live frames');
    const mineLive = lv.find((t) => t.tid === 'tA');
    assert.ok(mineLive.done && mineLive.found.length === 10 && mineLive.sec >= 0, '会場画面：全部見つけた ' + JSON.stringify({ ...mineLive, found: mineLive.found.length }));
    assert.strictEqual(lv.find((t) => t.tid === 'tB').found.length, 1);
    assert.strictEqual(A().live.phase, 'play', 'ほかのチームがまだなので続く');
    // 残りの2チームも全部見つける → 時間を待たずに締切
    for (let i = 1; i < oFull.spots.length; i++) { r = await tap('p07', oFull.spots[i].x, oFull.spots[i].y, oq.id); assert.ok(r.ok && r.hit, JSON.stringify(r)); }
    const cq = await waitFor(() => pc.state.me && pc.state.me.play && pc.state.me.play.questions && pc.state.me.play.questions[0], 'tC question');
    const cFull = toy.questions.find((x) => x.id === cq.id);
    for (let i = 0; i < cFull.spots.length; i++) { r = await tap('pc', cFull.spots[i].x, cFull.spots[i].y, cq.id); assert.ok(r.ok && r.hit, JSON.stringify(r)); }
    await waitFor(() => A().live.phase === 'closed', '全チームが全部見つけたら締切');
    const before = Object.fromEntries(tA.map((pid) => [pid, coins(pid)]));
    await act('next'); // 答え
    await waitFor(() => P.p01.state.view.game.teamRank, 'team rank');
    const tr = P.p01.state.view.game.teamRank;
    assert.deepStrictEqual(tr.map((x) => [x.sid, x.rank, x.found, x.done]), [['tA', 1, 10, true], ['tB', 2, 10, true], ['tC', 3, 10, true]], '同じ数なら先に見つけたチームが上');
    for (const pid of tA) assert.strictEqual(coins(pid) - before[pid], 130, `10か所 +100 ＋ 1位 +30：${pid}`);
    scr.close();
    pc.close();
    await act('do', { id: 'result' });
    await act('saveContent', { key: 'games', value: C().games.map((g) => (g.id === 'g_toy' ? { ...g, tapCooldownSec: 10 } : g)) });
    console.log('✓ 間違い探し・その場で判定（当たり ○ は違いの場所に・チームで共有・消せない／はずれ × はチーム全員10秒ストップ・別チームは関係なし／提出なし・全部見つけたら自動で終わり・全チームそろったら締切／会場に各チームの絵と ○／順位は 個数 → 早さ）');
  }

  // ---------- 子供は個人戦に出ない ----------
  await act('saveContent', { key: 'games', value: C().games.map((g) => (g.id === 'g_kart' ? { ...g, startLead: 3 } : g)) });
  await act('goto', { index: sceneIdx('g_kart') });
  await act('next');
  await sleep(3100);
  await waitFor(() => P.p05.state.me.play && P.p05.state.me.play.sitOut, 'kid sits out');
  assert.ok(!P.p05.state.me.play.rush, '子供には問題が出ない');
  const kq = G('g_kart').questions.find((q) => q.id.startsWith('kart_CR_'));
  r = await P.p05.call('player:rush', { gameId: 'g_kart', qId: kq.id, value: kq.answer });
  assert.ok(!r.ok && /大人の個人戦/.test(r.error), '子供は回答できない');
  await waitFor(() => P.p01.state.me.play.rush && P.p01.state.me.play.rush.question, 'adult rush');
  assert.ok(!P.p01.state.me.play.sitOut);
  assert.ok(!P.p01.state.view.game.race.some((x) => x.pid === 'p05'), 'レースに子供は並ばない');
  assert.strictEqual(P.p01.state.view.game.progress === undefined || P.p01.state.view.game.progress.total !== undefined, true);
  await act('next'); // close
  await act('next'); // result
  await act('goto', { index: sceneIdx('g_monster') });
  await act('next'); // memory
  await act('next'); // Q1
  const mq = await waitFor(() => P.p05.state.view.game.question, 'monster q');
  r = await P.p05.call('player:answer', { gameId: 'g_monster', qId: mq.id, value: 0 });
  assert.ok(!r.ok && /大人の個人戦/.test(r.error), '記憶ゲームも子供は回答できない');
  assert.ok(P.p05.state.me.play.sitOut);
  const kidLedger = A().live.ledger.filter((e) => !e.undone && e.target === 'p05');
  assert.ok(kidLedger.length && kidLedger.every((e) => /（チーム）$/.test(e.reason)), '子供のポイントはチーム戦の分だけ');
  const tAScore = A().scores.teams.find((t) => t.tid === 'tA');
  const adults = C().participants.filter((p) => p.teamId === 'tA' && p.competing !== false && p.role !== 'child');
  assert.strictEqual(tAScore.members, adults.length, 'チームの平均は大人だけ');
  console.log('✓ 子供は個人戦に出ない（回答不可・レースに並ばない）・ポイントはチーム戦の分だけ・チーム平均は大人だけ');

  // ---------- ミッション中の背景動画（会場画面） ----------
  {
    const sv = client({ role: 'screen' });
    await waitFor(() => sv.state.view, 'screen view');
    const bgv = () => sv.state.view.bgVideo;
    assert.strictEqual(C().games.find((g) => g.id === 'g_toy').bgVideo, 'bg_toy.mp4', 'MISSION 01 の背景動画');
    assert.strictEqual(C().games.find((g) => g.id === 'g_monster').bgVideo, 'bg_monster.mp4', 'MISSION 04 の背景動画');
    await act('goto', { index: sceneIdx('g_toy') });
    await act('resetGame', { gameId: 'g_toy' });
    await waitFor(() => sv.state.view.phase === 'intro', 'toy intro');
    await act('next'); // スタート
    await waitFor(() => sv.state.view.phase === 'play', 'toy play');
    assert.strictEqual(bgv(), null, 'ファイルが置かれていなければ流さない');
    fs.writeFileSync(path.join(TMP, 'media', 'bg_toy.mp4'), 'x');
    await sleep(2100); // ファイルの有無の確認は 2 秒ごと
    await act('resetGame', { gameId: 'g_toy' });
    await waitFor(() => sv.state.view.phase === 'intro', 'toy intro');
    assert.strictEqual(bgv(), null, 'ルール説明の間は流さない');
    await act('next'); // スタート
    await waitFor(() => bgv() && /bg_toy\.mp4$/.test(bgv().url), 'ゲーム中は背景動画');
    assert.strictEqual(bgv().opacity, 0.75);
    for (let k = 0; k < 8 && A().live.phase !== 'result'; k++) await act('next');
    await waitFor(() => sv.state.view.phase === 'result', 'toy result');
    assert.strictEqual(bgv(), null, '結果発表では流さない');
    const gi = C().games.findIndex((g) => g.id === 'g_toy');
    await act('saveContent', { key: 'games', value: C().games.map((g, i) => (i === gi ? { ...g, bgVideoWhen: 'all', bgVideoOpacity: 5 } : g)) });
    await waitFor(() => bgv() && bgv().opacity === 1, '「ずっと」なら結果発表でも流す（明るさは 1 まで）');
    const story = C().scenes.findIndex((x, i) => i > sceneIdx('g_toy') && x.type === 'story');
    await act('goto', { index: story });
    await waitFor(() => bgv() === null, 'ストーリーでは流さない');
    await act('saveContent', { key: 'games', value: C().games.map((g, i) => (i === gi ? { ...g, bgVideoWhen: 'play', bgVideoOpacity: 0.75 } : g)) });
    await act('resetGame', { gameId: 'g_toy' });
    sv.close();
    console.log('✓ ミッション中の背景動画（ゲーム中だけ・説明と結果発表は除く・「ずっと」・明るさ・ストーリーでは止める・ファイルがなければ流さない）');
  }

  // ---------- 応援スタンプ（スマホ → 会場画面） ----------
  {
    const sv = client({ role: 'screen' });
    const got = [];
    sv.on('cheer', (c) => got.push(c));
    await waitFor(() => sv.state.view, 'screen view');
    await act('goto', { index: sceneIdx('g_kart') });
    await act('resetGame', { gameId: 'g_kart' });
    await act('next'); // スタート（回答中）
    await waitFor(() => sv.state.view.phase === 'play' || sv.state.view.phase === 'question', 'kart play');
    assert.strictEqual(sv.state.view.cheers, false, '回答中は応援スタンプなし');
    let r = await P.p01.call('player:cheer', { e: '🔥' });
    assert.ok(!r.ok, '回答中は送れない');
    const rank = C().scenes.findIndex((x) => x.type === 'ranking');
    await act('goto', { index: rank });
    await waitFor(() => sv.state.view.cheers === true, 'ランキングでは応援スタンプ');
    r = await P.p01.call('player:cheer', { e: '🔥' });
    assert.ok(r.ok, r.error);
    await waitFor(() => got.length === 1, '会場画面に届く');
    assert.deepStrictEqual(got[0], { e: '🔥', name: person('p01').name, color: C().teams.find((t) => t.id === person('p01').teamId).color });
    r = await P.p01.call('player:cheer', { e: '<b>x</b>' });
    assert.ok(!r.ok, '決まったスタンプ以外は送れない');
    for (let k = 0; k < 6; k++) r = await P.p02.call('player:cheer', { e: '👏' });
    assert.ok(r.ok && r.limited, '3秒に5回まで');
    await sleep(200);
    assert.strictEqual(got.filter((c) => c.e === '👏').length, 5);
    assert.ok(P.p01.state.view.cheers === true, 'スマホにも「送れる」が届く');
    await act('saveContent', { key: 'meta', value: { ...C().meta, cheers: false } });
    await waitFor(() => sv.state.view.cheers === false, 'OFF にできる');
    r = await P.p07.call('player:cheer', { e: '🎉' });
    assert.ok(!r.ok);
    await act('saveContent', { key: 'meta', value: { ...C().meta, cheers: true } });
    assert.strictEqual(sv.state.view.meta.confetti, true, '紙吹雪は既定で ON');
    await act('resetGame', { gameId: 'g_kart' });
    sv.close();
    console.log('✓ 応援スタンプ（ランキングなどで送れる・回答中は送れない・会場画面だけに届く・連打の制限・OFF）');
  }

  // ---------- リハーサル（60倍速・ダミー参加者） ----------
  for (const s of Object.values(P)) s.close();
  await sleep(200);
  const realLogins = Object.keys(A().live.logins).sort();
  await act('rehearsal', { on: true, speed: 60, bots: true });
  assert.deepStrictEqual(A().live.rehearsal && [A().live.rehearsal.on, A().live.rehearsal.speed, A().live.rehearsal.bots], [true, 60, true]);
  assert.strictEqual(A().live.autoPilot, true, 'リハーサルは自動進行');
  assert.strictEqual(A().live.sceneIndex, 0);
  assert.strictEqual(A().live.ledger.length, 0, 'ポイントはリセット');
  assert.deepStrictEqual(Object.keys(A().live.logins).filter((pid) => realLogins.includes(pid)).sort(), realLogins, 'スマホのログインはそのまま');
  const view = client({ role: 'screen' });
  await waitFor(() => view.state.view && view.state.view.rehearsal && view.state.view.rehearsal.speed === 60, '会場画面にリハーサル表示');
  const competing = C().participants.filter((p) => p.competing !== false).map((p) => p.id);
  assert.strictEqual(A().live.auto.wait, 'manual', '開始前の待機は「本番スタート」待ち');
  assert.ok(A().nextAction.start && /本番スタート/.test(A().nextAction.label));
  await sleep(600);
  assert.ok(!competing.every((pid) => A().live.logins[pid]), '開始前の待機ではダミーはログインしない');
  const t0 = Date.now();
  await act('next'); // 本番スタート → Vol.1 → ログイン待機（ダミーがログイン → 全員そろったら自動で部隊紹介へ）
  const iLobby = C().scenes.findIndex((s) => s.id === 's00');
  await waitFor(() => A().live.sceneIndex >= iLobby, 'ログイン待機', 20000);
  await waitFor(() => competing.every((pid) => A().live.logins[pid]), 'ダミー参加者がログイン', 8000);
  await waitFor(() => A().live.sceneIndex > iLobby, '全員そろったら部隊紹介へ', 8000);
  const iEnd = C().scenes.findIndex((s) => s.type === 'ending');
  const s18 = C().scenes.findIndex((s) => s.id === 's18');
  assert.strictEqual(s18, iEnd + 1, 'エンディングのあとに部隊ランキング');
  await waitFor(() => A().live.sceneIndex === iEnd && A().live.auto && A().live.auto.wait === 'manual', 'Vol.6 のあとエンディングまで止まらずに進む', 240000);
  const blockSec = (Date.now() - t0) / 1000;
  assert.ok(A().live.sceneLog.s16, 'Vol.6 を通った');
  assert.ok(A().nextAction.start && /はじめる/.test(A().nextAction.label));
  // エンディングの長さが過ぎても進まない（ランキングは後ほど・運営がスタート）
  await sleep(5000);
  assert.strictEqual(A().live.sceneIndex, iEnd, '止まったまま（自動ではランキングに進まない）');
  // 5つのミッションすべてで勝敗が決まり、ポイントが入っている
  const st = A().live.gamesStatus;
  const ledger = A().live.ledger.filter((e) => !e.undone);
  const kids = C().participants.filter((p) => p.role === 'child' && p.competing !== false).map((p) => p.id);
  const babies = C().participants.filter((p) => p.competing === false).map((p) => p.id);
  const usedIds = new Set(C().scenes.filter((s) => s.type === 'game').map((s) => s.gameId));
  for (const g of C().games.filter((x) => usedIds.has(x.id))) {
    assert.ok(st[g.id] && st[g.id].finishedAt, `${g.title}：結果発表まで進んだ`);
    const es = ledger.filter((e) => e.gameId === g.id);
    assert.ok(es.length > 0, `${g.title}：ポイントが入った`);
    if (g.scope === 'individual') assert.ok(!es.some((e) => kids.includes(e.target)), `${g.title}：子供には入らない`);
    assert.ok(!es.some((e) => babies.includes(e.target)), `${g.title}：競技対象外（乳児）には入らない`);
  }
  // チーム戦の答えは代表者（tA は p01）だけ
  const liveFile = JSON.parse(fs.readFileSync(path.join(TMP, 'live.json'), 'utf8'));
  // （その場で判定の間違い探しは提出がなく、チームのだれが見つけてもよい）
  for (const g of C().games.filter((x) => usedIds.has(x.id) && x.scope === 'team' && !x.tapInstant)) {
    const gs = liveFile.games[g.id];
    const bys = [];
    for (const byQ of Object.values(gs.answers)) for (const [sid, a] of Object.entries(byQ)) if (sid === 'tA') bys.push(a.by);
    for (const [sid, sub] of Object.entries(gs.submitted)) if (sid === 'tA' && sub.by) bys.push(sub.by);
    assert.ok(bys.length && bys.every((b) => b === 'p01'), `${g.title}：東京一家の回答は代表者だけ（${bys.join(',')}）`);
  }
  // 間違い探し：はずれのあとの待ち時間（10秒・60倍速で0.17秒）があっても、ダミーは待ってから次の ○ を見つける
  const toyMarks = Object.values(liveFile.games.g_toy.answers).flatMap((byQ) => Object.values(byQ).map((a) => (a.value || []).length));
  assert.ok(Math.max(0, ...toyMarks) >= 2, '待ち時間のあとも丸を付けられる：' + toyMarks.join(','));
  // 子供のポイント＝チーム戦でチームが得たポイント
  for (const kid of kids) {
    const es = ledger.filter((e) => e.target === kid);
    assert.ok(es.every((e) => C().games.find((g) => g.id === e.gameId).scope === 'team'), '子供はチーム戦のポイントだけ');
  }
  // FINAL MISSION（謎解き捜査）：ダミーも謎を解いて告発し、答えは Vol.6 で採点
  const caseLedger = ledger.filter((e) => e.gameId === 'g_case');
  assert.ok(caseLedger.some((e) => /謎「/.test(e.reason)), 'FINAL：謎を解いた COIN');
  assert.ok(caseLedger.some((e) => /告発/.test(e.reason) || e.key && /final/.test(e.key)), 'FINAL：告発の採点・早さボーナス：' + caseLedger.map((e) => e.reason).slice(0, 5).join(' / '));
  console.log(`✓ リハーサル 60倍速：本番スタート → 5ミッション（勝敗・ポイント配布）→ Vol.6 → エンディングまで止まらず、エンディングで停止（${blockSec.toFixed(0)}秒）`);

  // はじめる → 部隊ランキング（1位から公開）→ WANTED 最終ランキング → 表彰
  await act('next');
  assert.strictEqual(A().live.sceneIndex, s18);
  await waitFor(() => A().live.rankReveal > 0, 'ランキングを自動で公開', 10000);
  const last = C().scenes.length - 1;
  assert.strictEqual(C().scenes[last].id, 's19', '最後は表彰');
  await waitFor(() => A().live.sceneIndex === last, '表彰まで', 60000);
  for (const id of ['s18', 's17', 's19', 's20']) assert.ok(A().live.sceneLog[id], id + ' を通った');
  assert.strictEqual(A().nextAction, null, '最後の場面');
  console.log('✓ 「はじめる」→ 部隊ランキング・WANTED 最終ランキング・表彰まで自動');

  // リハーサル終了：元に戻る
  await act('rehearsal', { on: false });
  assert.strictEqual(A().live.rehearsal || null, null);
  assert.strictEqual(A().live.sceneIndex, 0);
  assert.strictEqual(A().live.ledger.length, 0);
  assert.deepStrictEqual(Object.keys(A().live.logins).sort(), realLogins, 'ダミー参加者のログインは消え、本物のスマホのログインは残る');
  await waitFor(() => view.state.view && !view.state.view.rehearsal, '会場画面のリハーサル表示が消える');
  // 本番は等倍（タイマーが早送りにならない）
  await act('goto', { index: sceneIdx('g_kart') });
  await act('next');
  const tm = A().live.timer;
  assert.ok(tm && Math.abs(tm.duration - Number(G('g_kart').timeLimit || tm.duration)) < 0.01 && tm.duration >= 60, '本番のタイマーは等倍：' + (tm && tm.duration));
  await act('goto', { index: 0 });
  console.log('✓ リハーサル終了で本番の準備（ロビー・ポイント0・ダミーのログイン消去・等倍）に戻る');

  // ---------- 名簿ファイルの「代表者」 ----------
  {
    const H2 = { 'x-admin-password': PW, 'Content-Type': 'application/json' };
    const pack = { participants: [
      { team: 'チームα', name: '一郎', role: 'adult' },
      { team: 'チームα', name: '二郎', role: 'adult', leader: true },
      { team: 'チームα', name: 'さくら', role: 'child' },
      { team: 'チームβ', name: '三郎', role: 'adult' },
    ] };
    const rp = await fetch(`${URL}/api/import/roster-pack`, { method: 'POST', headers: H2, body: JSON.stringify(pack) }).then((x) => x.json());
    assert.ok(rp.ok && rp.count === 4, JSON.stringify(rp));
    await waitFor(() => C().participants.length === 4, 'roster');
    const ta = C().teams.find((t) => t.name === 'チームα');
    const tb = C().teams.find((t) => t.name === 'チームβ');
    assert.strictEqual(ta.leaderId, C().participants.find((p) => p.name === '二郎').id, '名簿の代表者');
    assert.strictEqual(tb.leaderId, '', '代表者なしのチーム');
    // 代表者の印がない名簿を読み直しても、同じ人がいれば代表者はそのまま
    pack.participants[1].leader = false;
    await fetch(`${URL}/api/import/roster-pack`, { method: 'POST', headers: H2, body: JSON.stringify(pack) });
    await sleep(200);
    assert.strictEqual(C().teams.find((t) => t.name === 'チームα').leaderId, ta.leaderId, '読み直しても代表者はそのまま');
    // 貼り付けの名簿で「代表」
    r = await admin.call('admin:action', { type: 'importRoster', text: 'チームα\t一郎\t大人・代表\t\nチームα\t二郎\t大人\t', layout: 'rows', mode: 'replace' });
    assert.ok(r.ok, r.error);
    await waitFor(() => C().participants.length === 2, 'pasted');
    assert.strictEqual(C().teams.find((t) => t.name === 'チームα').leaderId, C().participants.find((p) => p.name === '一郎').id, '貼り付けの「代表」');
    console.log('✓ 名簿ファイル・貼り付けの「代表者」（読み直しても引き継ぐ）');
  }

  // ---------- 「○秒後に自動で次へ」の設定があっても、エンディングのあと（ランキングの前）では止まる ----------
  {
    const scenes = JSON.parse(JSON.stringify(C().scenes));
    const iE = scenes.findIndex((x) => x.type === 'ending');
    assert.ok(scenes[iE + 1] && scenes[iE + 1].manualStart, 'エンディングの次は運営がスタート');
    scenes[iE].autoNextSec = 1;
    await act('saveContent', { key: 'scenes', value: scenes });
    await act('goto', { index: iE });
    await sleep(2500);
    assert.strictEqual(A().live.sceneIndex, iE, '「○秒後に自動で次へ」でもランキングには進まない');
    scenes[iE].autoNextSec = 0;
    await act('saveContent', { key: 'scenes', value: scenes });
    await act('goto', { index: 0 });
    console.log('✓ 「○秒後に自動で次へ」の設定があっても、エンディングのあと（ランキングの前）で止まる');
  }

  // ---------- 本番データ一式（.zip）：名簿ファイル（写真つき）・BGM・画像をまとめて読み込む ----------
  {
    const zlib = require('zlib');
    // テスト用の zip を作る（UTF-8 の印あり・なし（Shift_JIS）・Mac の濁点分解・deflate・無圧縮・__MACOSX）
    const makeZip = (items) => {
      const locals = []; const centrals = []; let off = 0;
      for (const it of items) {
        const raw = Buffer.isBuffer(it.data) ? it.data : Buffer.from(it.data);
        const comp = it.deflate ? zlib.deflateRawSync(raw) : raw;
        const nameBuf = it.sjis ? it.sjis : Buffer.from(it.name, 'utf8');
        const flags = it.sjis || it.noFlag ? 0 : 0x800;
        const crc = zlib.crc32 ? zlib.crc32(raw) : 0;
        const lh = Buffer.alloc(30);
        lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(flags, 6); lh.writeUInt16LE(it.deflate ? 8 : 0, 8);
        lh.writeUInt32LE(crc >>> 0, 14); lh.writeUInt32LE(comp.length, 18); lh.writeUInt32LE(raw.length, 22); lh.writeUInt16LE(nameBuf.length, 26);
        const ch = Buffer.alloc(46);
        ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(flags, 8); ch.writeUInt16LE(it.deflate ? 8 : 0, 10);
        ch.writeUInt32LE(crc >>> 0, 16); ch.writeUInt32LE(comp.length, 20); ch.writeUInt32LE(raw.length, 24); ch.writeUInt16LE(nameBuf.length, 28); ch.writeUInt32LE(off, 42);
        locals.push(lh, nameBuf, comp); centrals.push(ch, nameBuf);
        off += 30 + nameBuf.length + comp.length;
      }
      const cd = Buffer.concat(centrals);
      const end = Buffer.alloc(22);
      end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(items.length, 8); end.writeUInt16LE(items.length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(off, 16);
      return Buffer.concat([...locals, cd, end]);
    };
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
    const roster = { participants: [
      { team: '東京一家', name: '山田', role: 'adult', photo: 'data:image/png;base64,' + png.toString('base64') },
      { team: '東京一家', name: '佐藤', role: 'adult', leader: true, photo: 'しゃしん.png' },
      { team: '東京一家', name: 'たろう', role: 'child' },
      { team: '福岡BOYZ', name: '鈴木', role: 'adult', leader: true },
    ] };
    const zip = makeZip([
      { name: 'LIVANT本番データ/LIVANT名簿_写真つき.json', data: JSON.stringify(roster), deflate: true },
      { name: 'LIVANT本番データ/bgm_test.mp3', data: Buffer.alloc(5000, 7) },
      { name: 'LIVANT本番データ/bgm_test2.mp3', data: Buffer.alloc(3000, 9), deflate: true, noFlag: true },
      { name: 'LIVANT本番データ/しゃしん.png'.normalize('NFD'), data: png, noFlag: true }, // Mac（濁点が分かれている）
      { name: 'x', sjis: Buffer.concat([Buffer.from([0x8e, 0xca, 0x90, 0x5e]), Buffer.from('.png')]), data: png }, // Windows（Shift_JIS）→ 写真.png
      { name: '__MACOSX/LIVANT本番データ/._bgm_test.mp3', data: 'junk' },
      { name: 'LIVANT本番データ/よんでね.txt', data: 'memo' },
    ]);
    const H3 = { 'x-admin-password': PW, 'Content-Type': 'application/octet-stream' };
    const up = await fetch(`${URL}/api/upload/chunk?id=ubundle1&name=${encodeURIComponent('LIVANT_本番データ一式.zip')}&offset=0&total=${zip.length}`, { method: 'PUT', headers: H3, body: zip }).then((x) => x.json());
    assert.ok(up.done && up.bundle, JSON.stringify(up));
    const b = up.bundle;
    assert.deepStrictEqual(b.files.map((f) => f.file).sort(), ['bgm_test.mp3', 'bgm_test2.mp3', 'しゃしん.png', '写真.png'].sort(), JSON.stringify(b.files));
    assert.ok(b.roster && b.roster.count === 4 && b.roster.photos === 2 && b.roster.leaders === 2, JSON.stringify(b.roster));
    assert.ok(b.skipped.includes('よんでね.txt') && !b.skipped.some((x) => /^\._/.test(x)), JSON.stringify(b.skipped));
    assert.strictEqual(fs.readFileSync(path.join(TMP, 'media', 'bgm_test2.mp3')).length, 3000);
    assert.ok(!fs.readdirSync(path.join(TMP, 'media')).some((f) => /\.zip$/.test(f)), 'zip 自体は残さない');
    await waitFor(() => C().participants.length === 4 && C().participants.some((p) => p.name === '佐藤'), 'bundle roster');
    const naka = C().participants.find((p) => p.name === '佐藤');
    assert.strictEqual(naka.photo, 'しゃしん.png', '名簿の写真をファイル名で指定');
    assert.ok(/^agent-.+\.png$/.test(C().participants.find((p) => p.name === '山田').photo));
    assert.strictEqual(C().teams.find((t) => t.name === '東京一家').leaderId, naka.id, '代表者');
    // 本番の進行中（ロビー以外の場面）は、名簿は読み込まない（その場で変えた代表者などが元に戻らないように）。ファイルは読み込む
    await act('goto', { index: 2 });
    const zip2 = makeZip([
      { name: 'roster.json', data: JSON.stringify({ participants: [{ team: 'X', name: 'だれか', role: 'adult' }] }) },
      { name: 'bgm_test3.mp3', data: Buffer.alloc(100, 1) },
    ]);
    const up2 = await fetch(`${URL}/api/upload/chunk?id=ubundle3&name=b2.zip&offset=0&total=${zip2.length}`, { method: 'PUT', headers: H3, body: zip2 }).then((x) => x.json());
    assert.ok(up2.done && up2.bundle && !up2.bundle.roster && up2.bundle.files.length === 1 && up2.bundle.skipped.some((x) => /本番中/.test(x)), JSON.stringify(up2));
    assert.strictEqual(C().participants.length, 4, '名簿はそのまま');
    await act('goto', { index: 0 });
    // 中身が壊れた zip（CRC が合わない）は何も変えない
    const zip3 = makeZip([{ name: 'bgm_test4.mp3', data: Buffer.alloc(100, 2) }]);
    zip3[30 + 'bgm_test4.mp3'.length + 5] ^= 0xff;
    const bad3 = await fetch(`${URL}/api/upload/chunk?id=ubundle4&name=b3.zip&offset=0&total=${zip3.length}`, { method: 'PUT', headers: H3, body: zip3 });
    assert.strictEqual(bad3.status, 400);
    assert.ok(!fs.existsSync(path.join(TMP, 'media', 'bgm_test4.mp3')), '壊れた zip のファイルは保存しない');
    // 壊れた zip はエラー（何も変えない）
    const badZip = Buffer.from('this is not a zip file at all, really');
    const bad2 = await fetch(`${URL}/api/upload/chunk?id=ubundle2&name=bad.zip&offset=0&total=${badZip.length}`, { method: 'PUT', headers: H3, body: badZip });
    assert.strictEqual(bad2.status, 400);
    assert.ok(/zip/.test((await bad2.json()).error));
    assert.strictEqual(C().participants.length, 4);
    console.log('✓ 本番データ一式（.zip）：名簿・写真・代表者・BGM・画像をまとめて読み込み（Mac・Windows の zip・不要なファイルは読み込まない・本番中は名簿を読まない・壊れた zip は何も変えない）');
  }

  // ---------- 本番の名簿ファイル（lib/data/roster.json）を保存済みのデータに入れる ----------
  {
    const { realRoster } = require('../lib/seed');
    const RD = fs.mkdtempSync(path.join(os.tmpdir(), 'livant-rosterfile-'));
    const names = [['tA', '一郎', 'adult'], ['tA', '二郎', 'adult'], ['tA', '三郎', 'adult', true], ['tA', '花子', 'adult'], ['tA', 'こども1', 'child'], ['tA', 'あかちゃん1', 'child', false, false],
      ['tB', '四郎', 'adult'], ['tB', '五郎', 'adult', true], ['tB', '六郎', 'adult'], ['tB', 'こども2', 'child'],
      ['tC', '七子', 'adult'], ['tC', '八子', 'adult', true], ['tC', '九子', 'adult'], ['tC', '十子', 'adult'], ['tC', 'こども3', 'child'], ['tC', 'あかちゃん2', 'child', false, false]];
    const rosterFile = path.join(RD, 'roster.json');
    fs.writeFileSync(rosterFile, JSON.stringify({ participants: names.map(([teamId, name, role, leader, competing], i) => {
      const id = 'p' + String(i + 1).padStart(2, '0');
      return { id, teamId, name, role, competing: competing !== false, ...(leader ? { leader: true } : {}), ...(role === 'adult' ? { photo: `member-${id}.webp` } : {}) };
    }) }));
    const prevEnv = process.env.ROSTER_FILE;
    process.env.ROSTER_FILE = path.join(RD, 'none.json');
    assert.strictEqual(realRoster(), null, '名簿ファイルがなければ使わない');
    process.env.ROSTER_FILE = rosterFile;
    const R = realRoster();
    assert.strictEqual(R.length, 16);
    assert.deepStrictEqual(R.filter((r) => r.leader).map((r) => r.name), ['三郎', '五郎', '八子']);
    const seeded = seedContent();
    assert.deepStrictEqual(seeded.participants.map((p) => p.name), R.map((r) => r.name), '名簿ファイルがあれば初期データの参加者になる');
    assert.deepStrictEqual(seeded.teams.map((t) => (seeded.participants.find((p) => p.id === t.leaderId) || {}).name), ['三郎', '五郎', '八子'], '初期データの代表者');
    const leaderNames = (c) => c.teams.map((t) => (c.participants.find((p) => p.id === t.leaderId) || {}).name || '');
    // 以前の版で保存したデータ（サンプルの名簿・代表者なし）を、この版の Store で読み込む
    const load = (dir, content, live, env = {}) => {
      fs.mkdirSync(path.join(dir, 'media'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'content.json'), JSON.stringify(content));
      if (live) fs.writeFileSync(path.join(dir, 'live.json'), JSON.stringify(live));
      const r = require('child_process').spawnSync(process.execPath, ['-e', `
        const { Store } = require(${JSON.stringify(path.join(__dirname, '..', 'lib', 'store'))});
        process.stdout.write(JSON.stringify(new Store().content));`],
      { env: { ...process.env, DATA_DIR: dir, MEDIA_DIR: path.join(dir, 'media'), ...env }, encoding: 'utf8' });
      assert.strictEqual(r.status, 0, r.stderr);
      return JSON.parse(r.stdout);
    };
    const files = R.filter((r) => r.photo).map((r) => r.photo);
    const putMedia = (dir, list) => { fs.mkdirSync(path.join(dir, 'media'), { recursive: true }); for (const f of list) fs.writeFileSync(path.join(dir, 'media', f), 'img'); };
    const legacy = () => {
      process.env.ROSTER_FILE = path.join(RD, 'none.json');
      const c = seedContent();
      process.env.ROSTER_FILE = rosterFile;
      assert.strictEqual(c.participants[0].name, 'エージェントA1', '名簿ファイルがなければサンプル');
      c.participants.forEach((p, i) => { p.token = 'tok' + i; p.avatar = '🦊'; });
      c.upgradesApplied = ['2026-12-20-hayato-kart-start', '2026-12-20-rules-60min'];
      return c;
    };

    // 0) 名簿ファイルがまだない → 何も変えず、あとで置かれたら入れる
    const D0 = fs.mkdtempSync(path.join(os.tmpdir(), 'livant-roster-'));
    let c = load(D0, legacy(), null, { ROSTER_FILE: path.join(RD, 'none.json') });
    assert.strictEqual(c.participants[0].name, 'エージェントA1');
    assert.ok(!c.upgradesApplied.includes('2026-12-21-real-roster'), '名簿ファイルが置かれるまで待つ');
    c = load(D0, c);
    assert.strictEqual(c.participants[0].name, '一郎', '置かれたあとの起動で入る');

    // 1) サンプルの名簿 → 本番の名簿に入れ替わる（ID・ログインの鍵・エージェント番号は引き継ぐ）
    const D1 = fs.mkdtempSync(path.join(os.tmpdir(), 'livant-roster-'));
    putMedia(D1, files);
    const before = legacy();
    c = load(D1, before, { sceneIndex: 4, sceneStartedAt: Date.now() - 2 * 86400000 });
    assert.deepStrictEqual(c.participants.map((p) => p.name), R.map((r) => r.name), '本番の名前');
    assert.deepStrictEqual(c.participants.map((p) => p.id), before.participants.map((p) => p.id), 'ID はそのまま');
    assert.deepStrictEqual(c.participants.map((p) => p.token), before.participants.map((p) => p.token), 'ログインの鍵はそのまま');
    assert.deepStrictEqual(c.participants.map((p) => p.agentId), before.participants.map((p) => p.agentId));
    assert.deepStrictEqual(c.participants.map((p) => p.role + (p.competing ? '' : '-nc')), R.map((r) => r.role + (r.competing ? '' : '-nc')), '大人・子供・競技対象');
    assert.deepStrictEqual(c.participants.map((p) => p.photo), R.map((r) => r.photo), 'キャラ画像');
    assert.ok(c.participants.every((p) => p.avatar === ''), 'サンプルの人のアバターは引き継がない');
    assert.deepStrictEqual(leaderNames(c), ['三郎', '五郎', '八子'], '代表者');
    assert.deepStrictEqual(c.teams.map((t) => t.name), ['東京一家', '福岡BOYZ', 'AAガールズ']);
    assert.ok(c.upgradesApplied.includes('2026-12-21-real-roster'));
    // 1回だけ：そのあと運営画面で名前を直しても、次の起動で戻らない
    c.participants[0].name = '一郎さん';
    c = load(D1, c);
    assert.strictEqual(c.participants[0].name, '一郎さん', '直した名前はそのまま');

    // 2) 名簿ファイルを読み込み済み（写真は agent-LV-001.webp など）→ 人はそのまま。写真のない人・代表者のないチームだけ埋める
    const D2 = fs.mkdtempSync(path.join(os.tmpdir(), 'livant-roster-'));
    putMedia(D2, files.concat('agent-LV-001.webp'));
    const imported = legacy();
    imported.participants.forEach((p, i) => { p.name = R[i].name; p.id = 'px' + i; p.photo = i === 0 ? 'agent-LV-001.webp' : ''; });
    imported.participants.push({ id: 'pnew', token: 'tnew', agentId: 'LV-017', name: '追加した人', teamId: 'tB', role: 'adult', competing: true, photo: '' });
    imported.teams[1].leaderId = 'px6'; // 福岡BOYZ は四郎を代表者にしている
    c = load(D2, imported);
    assert.strictEqual(c.participants.length, 17, '追加した人は消さない');
    assert.strictEqual(c.participants[0].photo, 'agent-LV-001.webp', '読み込んだ写真はそのまま');
    assert.strictEqual(c.participants[1].photo, 'member-p02.webp', '写真のない人に入る');
    assert.deepStrictEqual(leaderNames(c), ['三郎', '四郎', '八子'], '決めてある代表者はそのまま');

    // 3) 本番の進行中（ロビー以外・リハーサルではない・さっき進めた）→ 入れ替えない。ロビーに戻して起動し直すと入る
    const D3 = fs.mkdtempSync(path.join(os.tmpdir(), 'livant-roster-'));
    putMedia(D3, files);
    c = load(D3, legacy(), { sceneIndex: 6, sceneStartedAt: Date.now() - 60000 });
    assert.strictEqual(c.participants[0].name, 'エージェントA1', '進行中は名前を変えない');
    assert.ok(!c.upgradesApplied.includes('2026-12-21-real-roster'), 'あとで当てる');
    // 起動したあと（運営画面で保存したときなど）には入れ替えない
    fs.writeFileSync(path.join(D3, 'live.json'), JSON.stringify({ sceneIndex: 6, sceneStartedAt: Date.now() - 60000 }));
    const rt = require('child_process').spawnSync(process.execPath, ['-e', `
      const { Store } = require(${JSON.stringify(path.join(__dirname, '..', 'lib', 'store'))});
      const s = new Store(); s.live.sceneIndex = 0; s.normalizeContent();
      process.stdout.write(s.content.participants[0].name);`],
    { env: { ...process.env, DATA_DIR: D3, MEDIA_DIR: path.join(D3, 'media') }, encoding: 'utf8' });
    assert.strictEqual(rt.status, 0, rt.stderr);
    assert.strictEqual(rt.stdout, 'エージェントA1', '起動中の保存では入れ替えない');
    c = load(D3, c, { sceneIndex: 0, sceneStartedAt: Date.now() });
    assert.strictEqual(c.participants[0].name, '一郎', 'ロビーに戻して起動し直すと入る');
    // リハーサル中なら入れ替える
    const D4 = fs.mkdtempSync(path.join(os.tmpdir(), 'livant-roster-'));
    putMedia(D4, files);
    c = load(D4, legacy(), { sceneIndex: 6, sceneStartedAt: Date.now() - 60000, rehearsal: { on: true, speed: 10 } });
    assert.strictEqual(c.participants[0].name, '一郎', 'リハーサル中は入れ替える');
    // 画像ファイルがまだ無い → 名前は入れ、写真は空（アバター表示）
    const D5 = fs.mkdtempSync(path.join(os.tmpdir(), 'livant-roster-'));
    c = load(D5, legacy());
    assert.strictEqual(c.participants[2].name, '三郎');
    assert.ok(c.participants.every((p) => p.photo === ''), '無い画像は指定しない');
    for (const d of [RD, D0, D1, D2, D3, D4, D5]) fs.rmSync(d, { recursive: true, force: true });
    if (prevEnv === undefined) delete process.env.ROSTER_FILE; else process.env.ROSTER_FILE = prevEnv;
    console.log('✓ 本番の名簿ファイル（lib/data/roster.json）：初期データ・サンプルの名簿は入れ替え（ID・ログインは引き継ぎ）・読み込み済みの名簿は写真と代表者だけ補う・本番の進行中は入れ替えない');
  }

  // ---------- MISSION 02：スタートの曲の「3・2・1・スタート！」（20.4秒）まで問題を出さない・そこから 3分 ----------
  {
    const { Engine } = require('../lib/engine');
    const content = seedContent();
    const live = { games: {}, ledger: [], sceneIndex: content.scenes.findIndex((x) => x.gameId === 'g_kart'), phase: 'intro', bgm: { cmdId: 0 } };
    const eng = new Engine({ content, live, save() {}, saveLive() {}, appendLedgerLog() {} });
    eng.changed = () => {};
    eng.startPlay();
    const t = eng.L.timer;
    assert.ok(Math.abs(t.startsAt - Date.now() - 20400) < 300, 'スタートは 20.4秒後');
    assert.strictEqual(Math.round((t.endsAt - t.startsAt) / 1000), 180, 'そこから 3分');
    assert.ok(t.lead > 20, '会場画面：長いカウントダウン（最後の3秒だけ数字）');
    assert.strictEqual(eng.L.bgm.file, 'bgm_kart_start.mp3', 'スタートの曲はすぐ流す');
    const pid = content.participants.find((p) => p.role !== 'child' && p.competing !== false).id;
    const g = content.games.find((x) => x.id === 'g_kart');
    let me = eng.playerPlay(pid, eng.participant(pid));
    assert.ok(me.rush && me.rush.waiting && !me.rush.question, 'スタート前はスマホに問題を出さない');
    const rs = eng.rushState(g, pid);
    let r = eng.rushAnswer(pid, { gameId: 'g_kart', qId: rs.order[0], value: 0 });
    assert.ok(r.error && /スタート前/.test(r.error), 'スタート前は答えられない');
    // スタート（時計を進めたことにする）
    t.startsAt -= 20400; t.endsAt -= 20400;
    me = eng.playerPlay(pid, eng.participant(pid));
    assert.ok(me.rush.question && !me.rush.waiting, 'スタートで問題が出る');
    r = eng.rushAnswer(pid, { gameId: 'g_kart', qId: me.rush.question.id, value: g.questions.find((q) => q.id === me.rush.question.id).answer });
    assert.ok(r.ok && r.correct, 'スタート後は答えられる');
    eng.clearTimer();
    console.log('✓ MISSION 02：スタートの曲の「3・2・1・スタート！」（20.4秒）まで問題を出さない・答えられない → スタートで問題が出て、そこから 3分');
  }

  // ---------- FINAL MISSION：答えの書き方（よくある書き方は正解・子どもの「はやと」や「SYS-0318」だけは不正解） ----------
  {
    const { Engine } = require('../lib/engine');
    const content = seedContent();
    const eng = new Engine({ content, live: { games: {}, ledger: [] }, save() {}, saveLive() {} });
    const g = content.games.find((x) => x.id === 'g_case');
    const ok = (id, v) => eng.evaluate(g, g.questions.find((q) => q.id === id), v).correct;
    const yes = [['case_final', 'AIハヤト'], ['case_final', 'ＡＩ　はやと'], ['case_final', 'AIハヤトくん'], ['case_final', '案内ＡＩ・ハヤト'], ['case_final', 'エーアイ・ハヤト'],
      ['case_p1', '１６'], ['case_p1', 'じゅうろく'], ['case_p1', '16点'], ['case_p2', 'サーバ'], ['case_p2', 'Server Room'], ['case_p3', 'SYSー0318'], ['case_p3', 'sys－0318'],
      ['case_p4', '0名'], ['case_p4', '〇'], ['case_p4', '０人'], ['case_p5', 'ボクノシワザ'], ['case_p5', 'ぼくのしわざだ'], ['case_p6', 'けいひん欲しい']];
    const no = [['case_final', 'はやと'], ['case_final', 'ハヤト'], ['case_final', 'HAYATO'], ['case_final', 'SYS-0318'], ['case_final', '案内AI'], ['case_final', 'AI'],
      ['case_p1', '17'], ['case_p1', '20'], ['case_p2', '司令室'], ['case_p3', '0312'], ['case_p4', '1'], ['case_p5', 'ぼやおひわぎ']];
    for (const [id, v] of yes) assert.ok(ok(id, v), `${id}「${v}」は正解`);
    for (const [id, v] of no) assert.ok(!ok(id, v), `${id}「${v}」は不正解`);
    console.log('✓ FINAL MISSION の答えの書き方（0名・SYSー0318・AIハヤトくん などは正解／はやと・ハヤト・SYS-0318 だけでは不正解）');
  }

  // ---------- 会場画面の「つながらない人は読み直してね」QR（運営画面のボタンで出す・消す） ----------
  {
    assert.ok(!view.state.view.joinQr && !(A().joinQr || {}).on, 'ふだんは出さない');
    await act('joinQr', { on: true });
    await waitFor(() => view.state.view.joinQr, 'QR を出す');
    assert.ok(A().joinQr.on && A().joinQr.until - Date.now() > 9 * 60 * 1000, '運営画面：表示中（10分）');
    assert.ok(/\/play$/.test(view.state.view.joinUrl), 'QR は参加用の URL');
    await act('joinQr', { on: false });
    await waitFor(() => !view.state.view.joinQr, 'QR を消す');
    console.log('✓ 会場画面のログインQR（途中で URL が変わったとき用）：運営画面のボタンで出す（10分）・消す');
  }

  admin.close(); view.close();
  await stopServer();
  fs.rmSync(TMP, { recursive: true, force: true });
  console.log('\nRULES TESTS PASSED');
  process.exit(0);
})().catch(async (e) => {
  console.error('\nTEST FAILED:', e);
  try { await stopServer(); } catch (x) { /* noop */ }
  process.exit(1);
});
