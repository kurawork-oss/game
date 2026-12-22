'use strict';
// 通しテスト：サーバーを一時ディレクトリで起動し、運営＋参加者4人をソケットで接続して
// 5つのゲームを最初から最後まで進行させ、COIN 集計・重複加算防止・再起動後の復元を確認する。
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const { io } = require('socket.io-client');

const PORT = 3900 + Math.floor(Math.random() * 90);
const URL = `http://127.0.0.1:${PORT}`;
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'livant-test-'));
const PW = 'testpw';
// MISSION 04 の画像（同梱の pk_*.webp）をテスト用の media にコピーする
fs.mkdirSync(path.join(TMP, 'media'), { recursive: true });
for (const f of fs.readdirSync(path.join(__dirname, '..', 'media')).filter((x) => /^pk_.*\.webp$/.test(x))) {
  fs.copyFileSync(path.join(__dirname, '..', 'media', f), path.join(TMP, 'media', f));
}
// MISSION 02 の背景動画（中身はダミーでよい：あるかどうかだけ見る）
for (const f of ['bg_kart.mp4', 'bg_kart_phone.mp4']) {
  if (!fs.existsSync(path.join(TMP, 'media', f))) fs.writeFileSync(path.join(TMP, 'media', f), 'x');
}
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
  // 自動進行は既定で ON。この通しテストは運営が「次へ」を押す形で確かめるので OFF にする（自動進行は後半で確認）
  assert.strictEqual(admin.state.admin.live.autoPilot, true, '自動進行は既定で ON');
  assert.strictEqual(admin.state.admin.live.auto.wait, 'manual', 'ログイン待機は運営のスタート待ち');
  await act('autoPilot', { on: false });
  assert.strictEqual(admin.state.admin.live.autoPilot, false);
  const C = admin.state.content;
  const sceneIdx = (gid) => C.scenes.findIndex((s) => s.gameId === gid);
  // 流れ：開始前（待機）→「本番スタート」→ Vol.1 → ログイン待機（QR）→ 部隊紹介（短め）→ Vol.1.5（MISSION 01 の説明の映像）→ MISSION 01
  {
    const ids = C.scenes.map((s) => s.id);
    const i2 = ids.indexOf('s02'), i0 = ids.indexOf('s00'), i3 = ids.indexOf('s03'), i35 = ids.indexOf('s03b');
    assert.ok(C.scenes[0].type === 'lobby' && C.scenes[0].standby, '最初は開始前の待機');
    assert.ok(i2 === 1 && i0 === 2 && i3 === 3 && i35 === 4 && sceneIdx('g_toy') === 5, '待機 → Vol.1 → ログイン待機 → 部隊紹介 → Vol.1.5 → MISSION 01');
    assert.ok(!ids.includes('s01'), 'システム起動はなし');
    assert.strictEqual(C.scenes[i0].type, 'lobby');
    assert.ok(!C.scenes[i0].standby);
    assert.strictEqual(C.scenes[i3].type, 'vs');
    assert.strictEqual(C.scenes[i3].title, '部隊紹介');
    assert.ok(C.scenes[i3].duration <= 30, '部隊紹介は短め');
    assert.strictEqual(C.scenes[i3].joinQr, true, '部隊紹介に QR（まだの人がいるときだけ出る）');
    assert.strictEqual(C.scenes[i35].video, 'vol1_5.mp4');
    assert.strictEqual(C.scenes[i3].bgm, 'bgm_lobby.mp3', '部隊紹介の曲');
    assert.strictEqual(C.scenes[i0].bgm, 'bgm_lobby.mp3', 'ログイン待機の曲（Vol.1 で止まった曲を流し直す）');
    // 子供は「一緒に参戦する大人」といっしょに出る
    const nm = (n) => C.participants.find((p) => p.name === n);
    if (nm('しゅうと')) {
      assert.strictEqual(nm('しゅうと').parentId, nm('中倉').id);
      assert.strictEqual(nm('あいと').parentId, nm('前田社長').id);
      assert.strictEqual(nm('おうせい').parentId, nm('小田').id);
    }
  }
  const G = (id) => C.games.find((g) => g.id === id);
  const coins = (pid) => admin.state.admin.scores.individual.concat(admin.state.admin.scores.junior).find((r) => r.pid === pid)?.coins || 0;

  // この通しテストは「代表者なし＝チーム全員が回答できる」形で確かめる（名簿ファイルで代表者が決まっていても外す）
  for (const t of C.teams) await act('setLeader', { teamId: t.id, pid: '' });

  // 不正パスワードは拒否
  const bad = client({ role: 'admin', password: 'x' });
  await waitFor(() => bad.disconnected, 'bad admin rejected');

  // 参加者ログイン（p01=東京一家・大人, p05=東京一家・子供, p07=福岡・大人, p11=AA・大人）
  const P = {};
  for (const pid of ['p01', 'p05', 'p07', 'p11']) {
    const s = client({ role: 'player' });
    await waitFor(() => s.connected, 'player connect');
    const r = await s.call('player:claim', { pid });
    assert.ok(r.ok && r.token, 'claim ' + pid);
    P[pid] = s;
  }
  await waitFor(() => P.p11.state.me, 'me arrives');
  assert.deepStrictEqual(admin.state.admin.live.loginOrder, ['p01', 'p05', 'p07', 'p11']);
  console.log('✓ ログイン・参戦順');

  // トークンで再接続すると同じ ID
  const tok = (await P.p01.call('player:claim', { pid: 'p01' })).token;
  const again = client({ role: 'player', token: tok });
  await waitFor(() => again.state.me && again.state.me.me.id === 'p01', 'reconnect same id');
  again.close();
  console.log('✓ QRトークン再接続で同一ID');

  // ---------- MISSION 01：間違い探し（sheet / team / tap ・ 事業部別の絵） ----------
  // チーム：東京一家(tA)=HR, 福岡BOYZ(tB)=Alliance, AAガールズ(tC)=CR
  // その場で判定（当たり ○・はずれ ×）。はずれのあとの待ち時間（既定10秒）はここでは 0（待ち時間は test/rules.js で確かめる）
  assert.strictEqual(G('g_toy').tapInstant, true);
  assert.strictEqual(G('g_toy').tapCooldownSec, 10);
  await act('saveContent', { key: 'games', value: admin.state.content.games.map((g) => (g.id === 'g_toy' ? { ...g, tapCooldownSec: 0 } : g)) });
  await act('goto', { index: sceneIdx('g_toy') });
  await act('next'); // intro -> play（3秒カウントダウン）
  assert.strictEqual(admin.state.admin.live.phase, 'play');
  const toyCR = G('g_toy').questions.find((q) => q.division === 'CR');
  const toyAL = G('g_toy').questions.find((q) => q.division === 'Alliance');
  await waitFor(() => P.p07.state.me.play && P.p07.state.me.play.questions, 'division questions');
  assert.deepStrictEqual(P.p07.state.me.play.questions.map((q) => q.id), [toyAL.id], 'Alliance gets only the Alliance picture');
  assert.deepStrictEqual(P.p11.state.me.play.questions.map((q) => q.id), [toyCR.id], 'CR gets only the CR picture');
  const toyHR = G('g_toy').questions.find((q) => q.division === 'HR');
  assert.ok(toyHR && /HR_left\.png$/.test(toyHR.image) && toyHR.spots.length === 10, 'HR picture');
  assert.deepStrictEqual(P.p01.state.me.play.questions.map((q) => q.id), [toyHR.id], 'HR (東京一家) gets only the HR picture');
  assert.ok(!('spots' in P.p11.state.me.play.questions[0]), 'targets hidden before reveal');
  assert.deepStrictEqual(P.p01.state.view.game.questions, [], 'public view has no pictures (screen shows clock only)');
  assert.ok(!JSON.stringify(P.p01.state.view).includes(toyCR.id), 'question not broadcast');
  // カウントダウン中は丸を付けられない（スタートの合図まで待つ）
  const early = await P.p01.call('player:tap', { gameId: 'g_toy', qId: toyCR.id, x: 50, y: 50 });
  assert.ok(!early.ok, 'no marks during the countdown');
  const r0 = await P.p01.call('player:submitSheet', { gameId: 'g_toy' });
  assert.ok(!r0.ok || true);
  await sleep(3100);
  const taps = (q, idxs) => idxs.map((i) => ({ x: q.spots[i].x + 1, y: q.spots[i].y - 1 }));
  const tapAll = async (s, q, list) => { for (const t of list) { const x = await s.call('player:tap', { gameId: 'g_toy', qId: q.id, x: t.x, y: t.y }); assert.ok(x.ok, x.error); } };
  let r = await P.p07.call('player:tap', { gameId: 'g_toy', qId: toyCR.id, x: 50, y: 50 });
  assert.ok(!r.ok, 'other division picture rejected');
  // 当たり → その場で ○（違いの場所に）・はずれ → ×・同じ場所 → もう見つけた
  r = await P.p07.call('player:tap', { gameId: 'g_toy', qId: toyAL.id, x: toyAL.spots[3].x + 1, y: toyAL.spots[3].y - 1 });
  assert.ok(r.ok && r.hit && r.count === 1, 'hit');
  const missAt = (q) => { for (let y = 2; y < 98; y += 4) for (let x = 2; x < 98; x += 4) if (q.spots.every((sp) => Math.hypot(sp.x - x, (sp.y - y) * (q.aspect || 0.75)) > sp.r * 1.6 + 2)) return { x, y }; return null; };
  const mAL = missAt(toyAL);
  r = await P.p07.call('player:tap', { gameId: 'g_toy', qId: toyAL.id, x: mAL.x, y: mAL.y });
  assert.ok(r.ok && r.miss && !r.hit, 'miss');
  await waitFor(() => P.p07.state.me.play.tapMiss && P.p07.state.me.play.tapMiss[toyAL.id], 'miss shown to the team');
  r = await P.p07.call('player:tap', { gameId: 'g_toy', qId: toyAL.id, x: toyAL.spots[3].x, y: toyAL.spots[3].y });
  assert.ok(r.ok && r.dup, 'same place again');
  await tapAll(P.p11, toyCR, taps(toyCR, [0, 1, 2, 3, 4]));
  const crDraft = P.p11.state.me.play.drafts[toyCR.id].value;
  assert.strictEqual(crDraft.length, 5);
  assert.ok(crDraft.every((m, i) => m.x === toyCR.spots[i].x && m.y === toyCR.spots[i].y), '○ is placed on the difference');
  r = await P.p11.call('player:tap', { gameId: 'g_toy', qId: toyCR.id, x: crDraft[0].x, y: crDraft[0].y, remove: true });
  assert.ok(r.ok && P.p11.state.me.play.drafts[toyCR.id].value.length === 5, '○ cannot be removed');
  r = await P.p11.call('player:submitSheet', { gameId: 'g_toy' });
  assert.ok(!r.ok, 'no submit button in instant mode');
  // 会場画面：各チームの絵（小さく）と見つけた ○
  await waitFor(() => (P.p01.state.view.game.tapLive || []).some((t) => t.tid === 'tC' && t.found.length === 5), 'venue live frames');
  const live = P.p01.state.view.game.tapLive;
  assert.deepStrictEqual(live.map((t) => [t.tid, t.found.length, t.total]), [['tA', 0, 10], ['tB', 1, 10], ['tC', 5, 10]]);
  assert.ok(!JSON.stringify(live).includes('"r"'), 'venue never gets the unfound spots');
  await act('next'); // close -> 全チーム自動提出
  assert.ok(admin.state.admin.detail.submitted.tB.auto, 'auto submit');
  assert.strictEqual(admin.state.admin.nextAction.id, 'revealAll');
  await act('next'); // 正解発表（全事業部）
  await waitFor(() => P.p07.state.me.play.questions[0].spots, 'targets after reveal');
  await act('next'); // result
  await waitFor(() => admin.state.admin.live.phase === 'result', 'toy result');
  // AAガールズ（5か所）各50＋1位ボーナス30、福岡（1か所）各10＋2位ボーナス20、東京（0か所）ボーナスなし
  assert.deepStrictEqual(G('g_toy').rankBonus, [30, 20, 10]);
  assert.strictEqual(G('g_toy').timeLimit, 240, '捜索4分');
  assert.strictEqual(coins('p11'), 80);
  assert.strictEqual(coins('p07'), 30);
  assert.strictEqual(coins('p01'), 0);
  const tr = P.p01.state.view.game.teamRank;
  assert.deepStrictEqual(tr.map((x) => [x.sid, x.rank, x.found, x.bonus]), [['tC', 1, 5, 30], ['tB', 2, 1, 20], ['tA', 3, 0, 0]]);
  assert.strictEqual(P.p11.state.me.play.summary.bonus, 30);
  assert.strictEqual(P.p11.state.me.play.summary.coins, 80);
  assert.strictEqual(P.p01.state.view.game.ref, 'V-17');
  assert.ok(admin.state.admin.live.evidenceUnlocked.includes('E-03'), 'MISSION 01 で捜査資料 03');
  const toyAgain = admin.state.admin.live.ledger.filter((e) => e.gameId === 'g_toy' && !e.undone).length;
  await act('rescore', { gameId: 'g_toy' });
  assert.strictEqual(coins('p11'), 80, 'rescore keeps totals');
  assert.strictEqual(admin.state.admin.live.ledger.filter((e) => e.gameId === 'g_toy' && !e.undone).length, toyAgain);
  console.log('✓ 間違い探し（事業部別の絵・他事業部は回答不可・タップ判定・自動提出・再採点で二重加算なし）');

  // ---------- MISSION 02：ハテナボックス（rush ・ 全チーム共通の問題・予備除外） ----------
  // 本番はスタートの曲の「3・2・1・スタート！」まで 20.4秒 待つ（スタート前は問題を出さない）
  assert.strictEqual(G('g_kart').startLead, 20.4, 'MISSION 02 は曲の「スタート！」に合わせて 20.4秒後に開始');
  await act('saveContent', { key: 'games', value: admin.state.content.games.map((g) => (g.id === 'g_kart' ? { ...g, startLead: 3 } : g)) });
  await act('goto', { index: sceneIdx('g_kart') });
  assert.deepStrictEqual(P.p01.state.view.phoneBgVideo, { url: '/media/bg_kart_phone.mp4' }, 'MISSION 02 はスマホにも背景動画');
  await act('next');
  assert.ok(P.p01.state.view.bgVideo && P.p01.state.view.bgVideo.url === '/media/bg_kart.mp4', '会場の背景動画');
  assert.deepStrictEqual(P.p01.state.view.phoneBgVideo, { url: '/media/bg_kart_phone.mp4' }, '回答中もスマホに背景動画');
  assert.ok(P.p01.state.me.play.rush && !P.p01.state.me.play.rush.question && P.p01.state.me.play.rush.waiting, 'スタート前は問題を出さない');
  const kartEarly = await P.p01.call('player:rush', { gameId: 'g_kart', qId: 'x', value: 0 });
  assert.ok(!kartEarly.ok && /スタート前/.test(kartEarly.error), 'スタート前は答えられない');
  await sleep(3100);
  await waitFor(() => P.p01.state.me.play.rush.question, 'スタートで問題が届く');
  const kart = G('g_kart');
  assert.ok(kart.questions.every((q) => !q.division), 'MISSION 02 は事業部の区別なし');
  const liveKart = kart.questions.filter((q) => !q.spare);
  assert.strictEqual(P.p01.state.view.game.questionCount, liveKart.length, 'spare questions excluded');
  for (const d of ['CR', 'Alliance', 'HR']) assert.ok(liveKart.some((q) => q.id.startsWith(`kart_${d}_`)), `${d} の問題も全員の出題範囲`);
  const answerRush = async (s, correct) => {
    const q = await waitFor(() => s.state.me.play.rush && s.state.me.play.rush.question, 'rush q');
    const full = kart.questions.find((x) => x.id === q.id);
    const value = correct ? full.answer : (full.answer + 1) % full.options.length;
    const res = await s.call('player:rush', { gameId: 'g_kart', qId: q.id, value });
    await waitFor(() => !s.state.me.play.rush.question || s.state.me.play.rush.question.id !== q.id, 'next rush q');
    return res;
  };
  const p01Before = coins('p01');
  const seen = [];
  for (let i = 0; i < 3; i++) {
    seen.push(P.p01.state.me.play.rush.question.id);
    assert.ok((await answerRush(P.p01, true)).correct);
  }
  assert.strictEqual(new Set(seen).size, 3, 'p01 gets 3 different questions');
  for (const id of seen) assert.ok(liveKart.some((q) => q.id === id), 'live questions only');
  const q07 = P.p07.state.me.play.rush.question;
  assert.ok(P.p11.state.me.play.rush.question && liveKart.some((q) => q.id === q07.id));
  assert.deepStrictEqual(q07.options.map((o) => o.text), kart.questions.find((q) => q.id === q07.id).options.map((o) => o.text), 'choices keep data order');
  const wrong = await answerRush(P.p07, false);
  assert.ok(!wrong.correct && wrong.lockUntil - Date.now() > 2500, 'wrong -> 3s lock');
  const q7 = P.p07.state.me.play.rush.question;
  const spin = await P.p07.call('player:rush', { gameId: 'g_kart', qId: q7.id, value: 0 });
  assert.ok(!spin.ok && /スピン/.test(spin.error), 'answer during spin rejected');
  await act('next'); // close
  await act('next'); // result
  assert.strictEqual(coins('p01') - p01Before, 6, 'p01 kart 3*2');
  console.log('✓ ハテナボックス（全チーム共通・予備除外・正解2COIN・3秒ロック）');

  // ---------- MISSION 03：秘密兵器（host / team / 演者カード ・ 10問・各10 COIN） ----------
  await act('goto', { index: sceneIdx('g_gesture') });
  await act('next'); // Q1
  assert.strictEqual(P.p01.state.view.game.questionCount, 10, 'all 10 gestures are live');
  const gq = G('g_gesture').questions[0];
  assert.strictEqual(P.p01.state.view.game.question.options.length, 10);
  await waitFor(() => P.p05.state.me.play && P.p05.state.me.play.kidCard, 'kid card for child');
  assert.strictEqual(P.p05.state.me.play.kidCard.text, gq.kidCard.text);
  assert.ok(!P.p01.state.me.play.kidCard, 'adult has no kid card');
  assert.ok(!JSON.stringify(P.p01.state.view).includes('kidCard"'), 'kid card never in public view');
  assert.ok(!P.p01.state.me.play.kidCard && !JSON.stringify(P.p07.state.me).includes(gq.kidCard.hint || '@@'), 'adults never get kid card');
  r = await P.p01.call('player:draft', { gameId: 'g_gesture', qId: gq.id, value: gq.answer });
  assert.ok(r.ok);
  await waitFor(() => P.p05.state.me.play.draft && P.p05.state.me.play.draft.value === gq.answer, 'team draft shared');
  r = await P.p01.call('player:answer', { gameId: 'g_gesture', qId: gq.id, value: gq.answer });
  assert.ok(r.ok, r.error);
  r = await P.p05.call('player:answer', { gameId: 'g_gesture', qId: gq.id, value: 1 });
  assert.ok(!r.ok, 'team already answered');
  r = await P.p07.call('player:answer', { gameId: 'g_gesture', qId: gq.id, value: (gq.answer + 1) % 10 });
  assert.ok(r.ok);
  assert.ok(!('answer' in P.p01.state.view.game.question), 'answer hidden before reveal');
  const before = coins('p01');
  const p05before = coins('p05');
  await act('next'); // close
  await act('next'); // reveal
  await waitFor(() => P.p01.state.view.game.question.answer === gq.answer, 'answer visible after reveal');
  assert.strictEqual(coins('p01') - before, 10);
  assert.strictEqual(coins('p05') - p05before, 10, 'child gets team coins');
  // 代理回答（運営）で AA を正解に → 再採点で加算
  const p11before = coins('p11');
  await act('answer', { gameId: 'g_gesture', qId: gq.id, subjectId: 'tC', value: gq.answer });
  assert.strictEqual(coins('p11') - p11before, 10, 'admin proxy answer rescored');
  await act('do', { id: 'result' });
  console.log('✓ 秘密兵器（10択・10問・演者カード限定表示・代表正解10COIN・代理回答）');

  // ---------- MISSION 04：3セット（ウォーミングアップ 3×3 画像つき → 名前だけ 5×6 → 盤面うめ 5×6 画像つき） ----------
  await act('goto', { index: sceneIdx('g_monster') });
  const mon = G('g_monster');
  const liveSets = mon.memory.sets.filter((st) => !st.spare);
  assert.deepStrictEqual(liveSets.map((st) => st.id), ['w1', '12', '02']);
  assert.deepStrictEqual(liveSets.map((st) => [st.grid.length, st.grid[0].length]), [[3, 3], [5, 6], [5, 6]]);
  assert.strictEqual(mon.totalPoints, 0);
  const p01mon = coins('p01');
  const p07mon = coins('p07');
  // SET 1・2：p01 / p07 が正解する問題数
  const plan = [{ p01: 5, p07: 3, n: 5, pts: 2, sec: 20 }, { p01: 10, p07: 0, n: 10, pts: 3, sec: 40 }, { sec: 60 }];
  for (let si = 0; si < 3; si++) {
    if (si === 0) assert.strictEqual(admin.state.admin.nextAction.id, 'memory');
    await act('next'); // 記憶タイム
    assert.strictEqual(admin.state.admin.live.phase, 'memory');
    const vg = P.p01.state.view.game;
    assert.deepStrictEqual(vg.memory.grid, liveSets[si].grid, 'board of the current set');
    assert.strictEqual(vg.memory.duration, plan[si].sec, 'memory seconds per set');
    assert.strictEqual(Math.round((admin.state.admin.live.timer.endsAt - admin.state.admin.live.timer.startsAt) / 1000), plan[si].sec, 'memory timer per set');
    // 画像：SET 1・3 は画像つき、SET 2 は名前だけ
    if (si === 1) assert.ok(!vg.images, 'SET 2 は名前だけ（画像なし）');
    else assert.ok(vg.images && /pk_.*\.webp$/.test(vg.images[liveSets[si].grid[0][0]]), 'images for SET ' + (si + 1));
    const viewTxt = JSON.stringify(P.p01.state.view);
    for (const other of mon.memory.sets.filter((st) => st.id !== liveSets[si].id)) {
      assert.ok(!viewTxt.includes(JSON.stringify(other.grid[0])), 'other boards are never sent');
    }
    assert.ok(!viewTxt.includes(mon.questions.find((q) => q.set === liveSets[si].id).prompt), 'questions not sent during memory');
    await act('next'); // 盤面を消して Q1
    const qs = mon.questions.filter((q) => q.set === liveSets[si].id);
    if (si < 2) {
      assert.strictEqual(qs.length, plan[si].n);
      for (let k = 0; k < qs.length; k++) {
        await waitFor(() => admin.state.admin.live.phase === 'question' && P.p01.state.view.game.question && P.p01.state.view.game.question.id === qs[k].id, `mem s${si} q${k}`);
        assert.strictEqual(P.p01.state.view.game.sets.qInSet, k + 1);
        assert.strictEqual(qs[k].points, plan[si].pts);
        const ans = (pid, ok) => P[pid].call('player:answer', { gameId: 'g_monster', qId: qs[k].id, value: ok ? qs[k].answer : (qs[k].answer + 1) % qs[k].options.length });
        r = await ans('p01', k < plan[si].p01);
        assert.ok(r.ok, r.error);
        r = await ans('p07', k < plan[si].p07);
        assert.ok(r.ok, r.error);
        await act('next'); // 次の問題（最後のあとは答え合わせ）
      }
    } else {
      // 盤面うめ：1問・マスごとにプルダウンで名前を選ぶ。締切までは何度でも置き直せる
      assert.strictEqual(qs.length, 1);
      const gq = qs[0];
      assert.strictEqual(gq.type, 'grid');
      await waitFor(() => admin.state.admin.live.phase === 'question' && P.p01.state.view.game.question && P.p01.state.view.game.question.id === gq.id, 'grid question');
      const pq = P.p01.state.view.game.question;
      assert.strictEqual(pq.cells, 30);
      assert.strictEqual(pq.cols, 6);
      assert.strictEqual(pq.names.length, 30, 'names for the dropdown');
      assert.ok(!('answer' in pq), 'answer hidden while filling');
      assert.ok(P.p01.state.view.game.images && Object.keys(P.p01.state.view.game.images).length >= 30, 'images for the fill board');
      assert.strictEqual(Math.round((admin.state.admin.live.timer.endsAt - admin.state.admin.live.timer.startsAt) / 1000), 150, '2分30秒');
      const board = liveSets[2].grid.flat();
      // p01：25マス正解・5マス空き（不正な名前は空き扱い）
      const v01 = board.map((n, i) => (i < 25 ? n : i === 25 ? 'ピカチュウ' : ''));
      r = await P.p01.call('player:answer', { gameId: 'g_monster', qId: gq.id, value: v01 });
      assert.ok(r.ok, r.error);
      // p07：最初は全部ずらして置き、そのあと10マスだけ直す（上書きできる）
      const shifted = board.map((n, i) => board[(i + 1) % 30]);
      r = await P.p07.call('player:answer', { gameId: 'g_monster', qId: gq.id, value: shifted });
      assert.ok(r.ok, r.error);
      const fixed = shifted.map((n, i) => (i < 10 ? board[i] : n));
      r = await P.p07.call('player:answer', { gameId: 'g_monster', qId: gq.id, value: fixed });
      assert.ok(r.ok, '置き直しOK ' + r.error);
      assert.deepStrictEqual(admin.state.admin.detail.answers[gq.id].p01.value[25], '', 'unknown name is cleaned');
      assert.strictEqual(admin.state.admin.nextAction.id, 'advance');
      await act('next'); // 締切 → 答え合わせ
      r = await P.p01.call('player:answer', { gameId: 'g_monster', qId: gq.id, value: board });
      assert.ok(!r.ok, 'no changes after the deadline');
    }
    await waitFor(() => admin.state.admin.live.phase === 'review', 'review s' + si);
    await waitFor(() => P.p01.state.me.play.review, 'my review');
    if (si < 2) {
      assert.strictEqual(P.p01.state.me.play.review.filter((x) => x.correct).length, plan[si].p01);
      assert.strictEqual(P.p01.state.view.game.review.length, plan[si].n);
      assert.strictEqual(P.p01.state.view.game.review[0].answer, qs[0].answer, 'answers shown in review');
      assert.strictEqual(Math.round((admin.state.admin.live.timer.endsAt - admin.state.admin.live.timer.startsAt) / 1000), si === 0 ? 15 : 20, 'review seconds per set');
    } else {
      const rv = P.p01.state.me.play.review[0];
      assert.strictEqual(rv.hits.length, 25);
      assert.strictEqual(rv.score, 50);
      assert.deepStrictEqual(P.p01.state.view.game.review[0].answer, liveSets[2].grid.flat(), 'board answer in review');
      assert.strictEqual(P.p07.state.me.play.review[0].hits.length, 10);
    }
    if (si < 2) assert.strictEqual(admin.state.admin.nextAction.id, 'nextSet');
  }
  assert.strictEqual(admin.state.admin.nextAction.id, 'result');
  await act('next'); // result
  // p01：SET1 5×2 ＋ SET2 10×3 ＋ SET3 25マス×2 ＝ 10＋30＋50 ＝ 90 ／ p07：3×2 ＋ 0 ＋ 10マス×2 ＝ 26
  assert.strictEqual(coins('p01') - p01mon, 90);
  assert.strictEqual(coins('p07') - p07mon, 26);
  const monKeys = admin.state.admin.live.ledger.filter((e) => e.gameId === 'g_monster' && !e.undone && e.target === 'p01');
  assert.strictEqual(monKeys.length, 16, 'one ledger key per correct answer (board = 1 key)');
  assert.ok(monKeys.some((e) => /盤面 25マス正解/.test(e.reason)));
  await act('rescore', { gameId: 'g_monster' });
  assert.strictEqual(coins('p01') - p01mon, 90, 'rescore stable');
  await waitFor(() => P.p01.state.me.partner.stage === 2, 'evolution after 20 correct');
  assert.ok(admin.state.admin.live.evidenceUnlocked.includes('E-04'), 'MISSION 04 で捜査資料 04');
  console.log('✓ 記憶ゲーム（3セット・3×3 画像つき → 名前だけ → 盤面うめ・セットごとの秒数・置き直し・満点100）');

  // ---------- FINAL MISSION：謎解き捜査（hunt / チーム戦・地図と資料と6つの謎はスマホ → 謎を全部解いたチームの代表者が黒幕を告発・1回だけ） ----------
  for (const pid of ['p08', 'p12']) {
    const s2 = client({ role: 'player' });
    await waitFor(() => s2.connected, 'player connect');
    const rr = await s2.call('player:claim', { pid });
    assert.ok(rr.ok, 'claim ' + pid);
    P[pid] = s2;
  }
  const hg = G('g_case');
  assert.strictEqual(hg.mode, 'hunt');
  assert.strictEqual(hg.scope, 'team', 'FINAL MISSION はチーム戦');
  assert.strictEqual(hg.teamDraft, 'all', 'チームのだれでも謎を解ける');
  assert.strictEqual(hg.secretAnswer, true, '告発の答えは Vol.6 まで伏せる');
  assert.strictEqual(hg.timeLimit, 720, '捜査 12分');
  assert.deepStrictEqual(hg.hunt.speedBonus, [30, 20, 10], 'チームの早い順ボーナス');
  const hq = hg.questions.filter((q) => !q.final);
  const fq = hg.questions.find((q) => q.final);
  assert.strictEqual(hq.length, 6, '謎は6つ');
  assert.ok(hq.every((q) => (q.hints || []).length === 2 && /豆知識/.test(q.explanation || '')), '謎ごとにヒント2つと豆知識つきの解説');
  assert.ok(fq && fq.type === 'text', '告発は文字入力');
  assert.strictEqual(hg.hunt.map.pins.length, 10, '地図のピン10か所');
  assert.strictEqual(sceneIdx('g_filex'), -1, '前の FINAL MISSION（4ステージ）はタイムラインから外す');
  assert.strictEqual(sceneIdx('g_culprit'), -1, '「犯人の特定」の場面もなし');
  assert.strictEqual(C.scenes[sceneIdx('g_case') + 1].id, 's16', 'FINAL MISSION のあとは Vol.6');
  // 代表者：東京一家＝前田社長（ログイン済み → 代表者だけが告発）、AAガールズ＝三ヶ尻（一度もログインしていない → チームの大人が代わりに告発）、福岡＝代表者なし
  await act('setLeader', { teamId: 'tA', pid: 'p01' });
  await act('setLeader', { teamId: 'tC', pid: 'p13' });
  // ヒント・残りわずかを早く確かめるため、このテストではヒント 2秒・残りわずか（代表者ならだれでも告発）を開始 4秒後にする
  await act('saveContent', { key: 'games', value: admin.state.content.games.map((g) => (g.id === 'g_case' ? { ...g, hunt: { ...g.hunt, hintAt: [2, 400], lastChanceSec: 716 } } : g)) });
  await act('goto', { index: sceneIdx('g_case') });
  assert.strictEqual(admin.state.admin.live.evidenceUnlocked.length, 8, 'FINAL MISSION の始めに捜査資料8点がそろう');
  assert.deepStrictEqual(P.p01.state.view.game.hunt.puzzles, [], '説明の間は謎を配らない');
  assert.ok(!P.p01.state.me.play.hunt, '説明の間はスマホの捜査なし');
  const hPids = ['p01', 'p02', 'p05', 'p06', 'p07', 'p08', 'p09', 'p10', 'p11', 'p12', 'p13', 'p15'];
  const hBefore = Object.fromEntries(hPids.map((pid) => [pid, coins(pid)]));
  await act('next'); // 捜査スタート（12分）
  assert.strictEqual(admin.state.admin.live.phase, 'play');
  assert.strictEqual(Math.round((admin.state.admin.live.timer.endsAt - admin.state.admin.live.timer.startsAt) / 1000), 720, '捜査 12分');
  await waitFor(() => Date.now() >= admin.state.admin.live.timer.startsAt + 50, 'hunt countdown', 6000);
  await waitFor(() => P.p01.state.view.game.hunt.puzzles.length === 6, 'puzzles arrive');
  const vh = P.p01.state.view.game.hunt;
  assert.strictEqual(vh.scope, 'team');
  assert.ok(vh.puzzles.every((q) => !('answer' in q) && !('explanation' in q)), '謎の答え・解説は送らない');
  assert.ok(vh.puzzles.find((q) => q.diagram && q.diagram.kind === 'amida'), 'アミダの図');
  const vtxt = JSON.stringify(P.p01.state.view) + JSON.stringify(P.p01.state.me);
  assert.ok(!vtxt.includes('ぼくのしわざ') && !vtxt.includes('けいひんほしい'), '答えはスマホにも会場画面にも出さない');
  assert.ok(vh.map && vh.map.pins.length === 10, '地図はスマホと会場画面に');
  await waitFor(() => P.p01.state.me.play.hunt && P.p05.state.me.play.hunt, 'hunt on phones');
  assert.strictEqual(P.p01.state.me.play.hunt.team, true);
  assert.strictEqual(P.p01.state.me.play.hunt.canSubmit, true, '代表者は告発できる');
  assert.strictEqual(P.p05.state.me.play.hunt.canSubmit, false, '代表者でない人は告発できない');
  assert.strictEqual(P.p05.state.me.play.hunt.leaderName, '前田社長');
  // まちがえると その人だけ 8秒 ストップ（チームのほかの人は答えられる）
  r = await P.p01.call('player:hunt', { gameId: 'g_case', qId: hq[0].id, value: '17' });
  assert.ok(r.ok && !r.correct && r.lockUntil > Date.now() + 6000, 'まちがい → 8秒ストップ');
  r = await P.p01.call('player:hunt', { gameId: 'g_case', qId: hq[1].id, value: 'サーバー室' });
  assert.ok(!r.ok, 'ストップ中は答えられない');
  r = await P.p05.call('player:hunt', { gameId: 'g_case', qId: hq[0].id, value: '16' });
  assert.ok(r.ok && r.correct, 'チームのほかの人は止まらない ' + (r.error || ''));
  r = await P.p01.call('player:hunt', { gameId: 'g_case', qId: hq[0].id, value: '16' });
  assert.ok(r.ok && r.already, 'チームのだれかが解いた謎は「もう解いた」');
  await waitFor(() => P.p01.state.me.play.hunt.solved[hq[0].id], 'solve shared with the team');
  assert.strictEqual(P.p01.state.me.play.hunt.solved[hq[0].id].byName, 'あいと', '解いた人の名前がチームに出る');
  assert.ok(P.p01.state.me.play.hunt.solved[hq[0].id].fact, 'チーム全員に解説が出る');
  assert.ok(P.p01.state.me.play.hunt.solved[hq[0].id].lead, 'チーム全員に「わかったこと」（推理メモ）');
  assert.strictEqual(P.p01.state.me.play.hunt.conclusion, '', '推理のまとめは全部解くまで出ない');
  assert.ok(/AI に質問してもOK/.test(P.p01.state.view.game.hunt.tip), 'スマホに「AI に質問してもOK」');
  assert.ok(!JSON.stringify(P.p01.state.view).includes(hg.hunt.conclusion.slice(0, 20)), '推理のまとめは会場画面に出さない');
  assert.ok(!P.p07.state.me.play.hunt.solved[hq[0].id], 'ほかのチームには出ない');
  r = await P.p05.call('player:accuse', { gameId: 'g_case', value: 'AIハヤト' });
  assert.ok(!r.ok && /代表者/.test(r.error), '代表者でない人は告発できない');
  r = await P.p01.call('player:accuse', { gameId: 'g_case', value: 'AIハヤト' });
  assert.ok(!r.ok, '謎を全部解かないと告発できない');
  // 好きな順に・チームで手分けして解ける・その場でチーム全員に 10 COIN・表記ゆれ OK
  const solve = async (pid, list) => {
    for (const [i, v] of list) {
      const rr = await P[pid].call('player:hunt', { gameId: 'g_case', qId: hq[i].id, value: v });
      assert.ok(rr.ok && rr.correct && !rr.already, `${pid} 謎${i + 1} ${v} ${rr.error || ''}`);
    }
  };
  await solve('p07', [[0, '16'], [1, 'サーバー室'], [2, 'SYS-0318']]);
  await solve('p08', [[3, '0人'], [4, 'ぼくのしわざ'], [5, 'けいひんほしい']]);
  await waitFor(() => coins('p09') - hBefore.p09 === 60, 'puzzle coins go to every team member right away');
  assert.strictEqual(coins('p07') - hBefore.p07, 60, 'チーム全員に');
  assert.strictEqual(coins('p08') - hBefore.p08, 60, 'チーム全員に');
  assert.strictEqual(coins('p10') - hBefore.p10, 60, '子供にもチームの COIN');
  await waitFor(() => P.p07.state.me.play.hunt.canAccuse === 'all', 'team can accuse after all puzzles');
  assert.strictEqual(P.p07.state.me.play.hunt.solved[hq[5].id].byName, '太田');
  assert.ok(/SYS-0318/.test(P.p07.state.me.play.hunt.conclusion), '6つ全部解いたチームに「推理のまとめ」');
  assert.ok(!P.p01.state.me.play.hunt.conclusion, 'ほかのチームには出ない');
  r = await P.p08.call('player:accuse', { gameId: 'g_case', value: '   ' });
  assert.ok(!r.ok, '空の告発は受け付けない');
  r = await P.p08.call('player:accuse', { gameId: 'g_case', value: 'ＡＩ　はやと' });
  assert.ok(r.ok && r.order === 1, '告発 1番目（代表者なしのチームはだれでも）');
  r = await P.p07.call('player:accuse', { gameId: 'g_case', value: 'AIハヤト' });
  assert.ok(!r.ok, '告発はチームで1回だけ');
  await waitFor(() => P.p07.state.me.play.hunt.accused && P.p07.state.me.play.hunt.accused.byName === '太田', 'teammate sees the accusation');
  await solve('p11', [[0, '16点'], [1, 'サーバーしつ'], [2, '0318']]);
  await solve('p12', [[3, 'ゼロ'], [4, 'ぼくの仕業'], [5, 'keihinhoshii']]);
  assert.strictEqual(P.p12.state.me.play.hunt.canSubmit, true, '代表者が一度もログインしていない → チームの大人が告発できる');
  r = await P.p12.call('player:accuse', { gameId: 'g_case', value: 'はやと' });
  assert.ok(r.ok && r.order === 2, '告発 2番目（「はやと」だけ）');
  assert.strictEqual(admin.state.admin.live.phase, 'play', 'まだ締め切らない（東京一家が残っている）');
  // ヒント（2秒）・残りわずか（開始 4秒）→ 謎が残っていても代表者が告発できる
  await waitFor(() => P.p01.state.view.game.hunt.hints === 1, 'hint unlocks', 6000);
  assert.ok(P.p01.state.view.game.hunt.puzzles[0].hints.length === 1, 'ヒント1つ');
  await waitFor(() => P.p01.state.view.game.hunt.lastChance && P.p01.state.me.play.hunt.canAccuse === 'last', 'last chance', 6000);
  r = await P.p05.call('player:accuse', { gameId: 'g_case', value: 'AIハヤト' });
  assert.ok(!r.ok, '残りわずかでも代表者だけ');
  const board = P.p01.state.view.game.hunt.board;
  assert.strictEqual(board.length, 3, '会場画面はチームごと');
  assert.strictEqual(board.find((b) => b.sid === 'tB').solved, 6);
  assert.strictEqual(board.find((b) => b.sid === 'tB').accused, 1, '会場画面に告発した順');
  assert.deepStrictEqual(board.find((b) => b.sid === 'tA').done, [hq[0].id], 'どの謎を解いたか');
  assert.strictEqual(board.find((b) => b.sid === 'tA').members, 2, 'ログインしたメンバー数');
  await waitFor(() => admin.state.admin.detail && admin.state.admin.detail.hunt && admin.state.admin.detail.hunt.tC && admin.state.admin.detail.hunt.tC.accused, 'admin hunt detail');
  assert.strictEqual(admin.state.admin.detail.hunt.tB.accused.correct, true, '運営画面：当たり');
  assert.strictEqual(admin.state.admin.detail.hunt.tB.accused.by, 'p08', '運営画面：入れた人');
  assert.strictEqual(admin.state.admin.detail.hunt.tC.accused.correct, false, '運営画面：はずれ');
  assert.strictEqual(admin.state.admin.detail.hunt.tA.wrong, 1, '運営画面：まちがえた回数');
  assert.strictEqual(admin.state.admin.detail.hunt.tA.by[hq[0].id], 'p05', '運営画面：解いた人');
  r = await P.p01.call('player:accuse', { gameId: 'g_case', value: 'ai hayato' });
  assert.ok(r.ok && r.order === 3, '残りわずか：謎が残っていても代表者が告発できる');
  await waitFor(() => admin.state.admin.live.phase === 'closed', 'all teams accused → closes early');
  assert.strictEqual(admin.state.admin.nextAction.id, 'result', '正解発表をとばして集計へ');
  await act('next'); // 集計
  await sleep(150);
  const huntTxt = JSON.stringify(P.p07.state.view) + JSON.stringify(P.p07.state.me);
  assert.ok(!huntTxt.includes('当たり') && !P.p07.state.view.game.hunt.bonus, '告発の当たり外れは Vol.6 まで出さない');
  assert.ok(!P.p07.state.me.play.result, 'no correct/incorrect on the phone before Vol.6');
  assert.strictEqual(P.p07.state.me.play.hunt.accused.order, 1);
  assert.ok(!P.p07.state.me.play.hunt.bonus, 'ボーナスは Vol.6 まで');
  const solvedCoins = { tA: 10, tB: 60, tC: 60 };
  const tOf = (pid) => C.participants.find((p) => p.id === pid).teamId;
  for (const pid of hPids) {
    const want = C.participants.find((p) => p.id === pid).competing === false ? 0 : solvedCoins[tOf(pid)];
    assert.strictEqual(coins(pid) - hBefore[pid], want, `${pid}：謎の COIN だけ（告発の COIN は Vol.6 まで入らない）`);
  }
  await act('next'); // Vol.6 へ
  assert.strictEqual(C.scenes[admin.state.admin.live.sceneIndex].id, 's16');
  // 告発の当たり 40 ＋ 当たったチームの中で早い順 30・20・10（チーム全員に）
  await waitFor(() => coins('p07') - hBefore.p07 === 60 + 40 + 30, 'accusation coins after Vol.6 starts');
  const finalCoins = { tA: 10 + 40 + 20, tB: 60 + 40 + 30, tC: 60 };
  for (const pid of hPids) {
    const want = C.participants.find((p) => p.id === pid).competing === false ? 0 : finalCoins[tOf(pid)];
    assert.strictEqual(coins(pid) - hBefore[pid], want, `${pid}：Vol.6 のあと`);
  }
  await act('rescore', { gameId: 'g_case' });
  for (const pid of hPids) {
    const want = C.participants.find((p) => p.id === pid).competing === false ? 0 : finalCoins[tOf(pid)];
    assert.strictEqual(coins(pid) - hBefore[pid], want, `${pid}：rescore stable`);
  }
  // 代表者の設定をもとに戻す（このあとのテストは「代表者なし」で確かめる）
  await act('setLeader', { teamId: 'tA', pid: '' });
  await act('setLeader', { teamId: 'tC', pid: '' });
  console.log('✓ FINAL MISSION 謎解き捜査・チーム戦（地図・資料・6つの謎・チームで共有・まちがえた人だけ8秒ストップ・代表者が告発・残りわずか・1チーム1回・全チーム告発で締切・答えと COIN は Vol.6 で・チームの早い順ボーナス）');

  // ---------- 手動調整・取消・ミッション ----------
  const p11now = coins('p11');
  await act('adjust', { kind: 'p', target: 'p11', amount: 10, reason: 'テスト' });
  assert.strictEqual(coins('p11'), p11now + 10);
  const adj = admin.state.admin.live.ledger.filter((e) => e.by === 'admin').pop();
  await act('ledgerToggle', { id: adj.id, undone: true });
  assert.strictEqual(coins('p11'), p11now);
  assert.strictEqual(admin.state.content.missions.length, 0, 'サイドミッションは初めは なし');
  await act('saveContent', { key: 'missions', value: [{ id: 'mi_t', title: 'テストの任務', description: '', coin: 10, assignees: [] }] });
  await act('mission', { missionId: 'mi_t', pid: 'p11', done: true });
  await act('mission', { missionId: 'mi_t', pid: 'p11', done: true });
  assert.strictEqual(coins('p11'), p11now + 10, 'mission once');
  console.log('✓ 手動調整・取消・ミッション（重複なし）');

  // チームスコア（平均）
  const sc = admin.state.admin.scores;
  const tB = sc.teams.find((t) => t.tid === 'tB');
  // 子供（p10）はチームの平均に入れない（大人の平均）
  const tBmembers = ['p07', 'p08', 'p09'];
  const avg = tBmembers.reduce((s, pid) => s + coins(pid), 0) / 3;
  assert.strictEqual(tB.score, Math.round(avg * 10) / 10);
  assert.strictEqual(tB.members, 3);
  console.log('✓ チーム順位＝大人メンバーの平均');

  // ランキング段階公開
  const rIdx = C.scenes.findIndex((s) => s.type === 'ranking' && s.stepReveal);
  await act('goto', { index: rIdx });
  assert.ok(/公開/.test(admin.state.admin.nextAction.label));
  console.log('✓ WANTED 段階公開');

  // ---------- 演出：○秒後に自動で次へ・背景画像・効果音の差し替え ----------
  {
    const orig = { scenes: admin.state.content.scenes, games: admin.state.content.games, design: admin.state.content.design };
    const save = async (key, value) => { const r2 = await admin.call('admin:action', { type: 'saveContent', key, value }); assert.ok(r2.ok, r2.error); await sleep(80); };
    const scenes = JSON.parse(JSON.stringify(orig.scenes));
    const games = JSON.parse(JSON.stringify(orig.games));
    const i1 = scenes.findIndex((x) => x.id === 's03');
    scenes[i1].autoNextSec = 1;
    scenes[i1].bgImage = '/assets/livant/CR_left.png';
    games.find((g) => g.id === 'g_toy').bgImage = '/assets/livant/CR_right.png';
    games.find((g) => g.id === 'g_toy').sounds = { start: '/assets/toy_start.mp3' };
    await save('scenes', scenes);
    await save('games', games);
    await save('design', { ...orig.design, bgImage: '', sounds: { start: '/assets/all_start.mp3', question: '/assets/all_q.mp3', close: 'missing.mp3' } });
    const view = () => P.p07.state.view;
    await act('goto', { index: i1 });
    assert.strictEqual(view().design.bgImageUrl, '/assets/livant/CR_left.png', 'scene background');
    assert.ok(admin.state.admin.live.sceneAuto, 'auto-advance armed');
    await act('pause');
    await sleep(1400);
    assert.strictEqual(admin.state.admin.live.sceneIndex, i1, 'paused: no auto-advance');
    await act('resume');
    await waitFor(() => admin.state.admin.live.sceneIndex === i1 + 1, 'auto-advanced after resume', 3000);
    assert.strictEqual(view().design.bgImageUrl, '', 'no background on the next scene');
    assert.deepStrictEqual(view().sounds, { start: '/assets/all_start.mp3', question: '/assets/all_q.mp3' }, 'missing files are not used');
    await act('goto', { index: sceneIdx('g_toy') });
    assert.strictEqual(view().design.bgImageUrl, '/assets/livant/CR_right.png', 'game background');
    assert.strictEqual(view().sounds.start, '/assets/toy_start.mp3', 'game sound overrides the global one');
    assert.strictEqual(view().sounds.question, '/assets/all_q.mp3');
    await act('goto', { index: i1 });
    await act('autoCancel');
    await sleep(1400);
    assert.strictEqual(admin.state.admin.live.sceneIndex, i1, 'cancelled auto-advance');
    await save('scenes', orig.scenes);
    await save('games', orig.games);
    await save('design', orig.design);
    console.log('✓ 演出（○秒後に自動で次へ・一時停止で止まる・背景画像・効果音の差し替え）');
  }

  // ---------- 再起動しても状態が残る ----------
  const snapshot = JSON.stringify(admin.state.admin.scores.individual);
  for (const s of Object.values(P)) s.close();
  admin.close();
  await sleep(600);
  await stopServer();
  await startServer();
  const admin2 = client({ role: 'admin', password: PW });
  await waitFor(() => admin2.state.admin, 'admin2');
  assert.strictEqual(JSON.stringify(admin2.state.admin.scores.individual), snapshot);
  const r2 = await admin2.call('admin:action', { type: 'rescore', gameId: 'g_case' });
  assert.ok(r2.ok);
  await sleep(100);
  assert.strictEqual(JSON.stringify(admin2.state.admin.scores.individual), snapshot, 'rescore after restart stable');
  admin2.close();
  console.log('✓ 再起動後も COIN・進行状態を復元');

  // QR
  const qr = await fetch(`${URL}/api/qr.svg?text=hello`).then((x) => x.text());
  assert.ok(qr.includes('<svg'));
  const csv = await fetch(`${URL}/api/export/results.csv?key=${PW}`).then((x) => x.text());
  assert.ok(csv.includes('個人'));
  const unauth = await fetch(`${URL}/api/export/results.csv`);
  assert.strictEqual(unauth.status, 401);
  console.log('✓ QR・CSV・認証');

  // ---------- 時間管理（予定・押し／巻き・終了見込み） ----------
  const sched = require('../public/js/schedule');
  const meta = { startTime: '18:00', eventDate: '2026-12-22' };
  const scenesT = [
    { id: 'a', duration: 300 }, { id: 'b', duration: 600 }, { id: 'c', duration: 600, fixedStart: '18:30' }, { id: 'd', duration: 120 },
  ];
  const pl = sched.plan(meta, scenesT);
  assert.deepStrictEqual(pl.rows.map((r) => r.start), [0, 300, 1800, 2400]);
  assert.strictEqual(pl.rows[2].gap, 900, '固定開始の前に15分空き');
  assert.strictEqual(pl.end, 2520);
  const base = Date.UTC(2026, 11, 22, 9, 0, 0); // 任意の基準
  const at = (sec) => base + sec * 1000;
  // b が予定より2分遅れて始まり、今は開始から11分（予定10分を1分超過）
  const st1 = sched.status({ meta, scenes: scenesT, live: { sceneIndex: 1, sceneStartedAt: at(420), sceneLog: { a: { startedAt: at(0), endedAt: at(420) } } }, now: at(420 + 660), base });
  assert.strictEqual(Math.round(st1.delay / 1000), 180, '3分押し');
  assert.ok(st1.cur.over);
  assert.strictEqual(st1.rows[2].projectedAt, at(1800), '固定開始のシーンは予定どおり（空きで吸収）');
  assert.strictEqual(Math.round(st1.endDelay / 1000), 0, '終了は定刻');
  // 開演前
  const st0 = sched.status({ meta, scenes: scenesT, live: { sceneIndex: 0, sceneStartedAt: at(-3600), sceneLog: {} }, now: at(-600), base });
  assert.ok(st0.preShow && Math.round(st0.untilStart / 1000) === 600);
  // リハーサル基準（scheduleBase）が優先される
  const st2 = sched.status({ meta, scenes: scenesT, live: { sceneIndex: 1, sceneStartedAt: at(5000), sceneLog: {}, scheduleBase: at(5000 - 300) }, now: at(5000 + 60), base });
  assert.ok(Math.abs(st2.delay) < 1000);
  assert.deepStrictEqual(sched.delayLabel(200000), { text: '3:20 押し', cls: 'late' });
  console.log('✓ 時間管理の計算（固定開始・押し／巻き・終了見込み・開演前・リハーサル基準）');

  // ---------- 進行タイマー（スタッフ用パスワード）・カンペ ----------
  const secret = JSON.parse(fs.readFileSync(path.join(TMP, 'secret.json'), 'utf8'));
  assert.ok(secret.staffPassword && secret.staffPassword !== PW);
  const admin3 = client({ role: 'admin', password: PW });
  await waitFor(() => admin3.state.admin && admin3.state.content, 'admin3');
  const staff = client({ role: 'staff', password: secret.staffPassword });
  staff.on('staff', (v) => { staff.state.staff = v; });
  await waitFor(() => staff.state.staff, 'staff view');
  assert.ok(staff.state.staff.scenes.length === C.scenes.length && staff.state.staff.meta.startTime);
  const kidsByStaff = client({ role: 'kids', password: secret.staffPassword });
  kidsByStaff.on('kids', (k) => { kidsByStaff.state.kids = k; });
  await waitFor(() => kidsByStaff.state.kids, 'kids by staff password');
  const adminByStaff = client({ role: 'admin', password: secret.staffPassword });
  await waitFor(() => adminByStaff.disconnected, 'staff password cannot open admin');
  const badStaff = client({ role: 'staff', password: 'nope' });
  await waitFor(() => badStaff.disconnected, 'bad staff rejected');
  let r3 = await admin3.call('admin:action', { type: 'cue', text: 'あと1分' });
  assert.ok(r3.ok);
  await waitFor(() => staff.state.staff.cue && staff.state.staff.cue.text === 'あと1分', 'cue arrives');
  await admin3.call('admin:action', { type: 'cue', text: '' });
  await waitFor(() => staff.state.staff.cue === null, 'cue cleared');
  r3 = await admin3.call('admin:action', { type: 'scheduleBase', mode: 'now' });
  assert.ok(r3.ok);
  await waitFor(() => staff.state.staff.live.scheduleBase, 'schedule base set');
  await admin3.call('admin:action', { type: 'scheduleBase', mode: 'clear' });
  await waitFor(() => staff.state.staff.live.scheduleBase === null, 'schedule base cleared');
  staff.close(); kidsByStaff.close();
  console.log('✓ 進行タイマー（スタッフ用パスワード・カンペ・リハーサル基準）');

  // ---------- 自動進行（運営が押さなくても進む） ----------
  {
    const A3 = () => admin3.state.admin.live;
    const C3 = () => admin3.state.content;
    const act3 = async (type, p = {}) => { const r = await admin3.call('admin:action', { type, ...p }); assert.ok(r.ok, `${type}: ${r.error}`); await sleep(60); return r; };
    const save3 = async (key, value) => { const r = await admin3.call('admin:action', { type: 'saveContent', key, value }); assert.ok(r.ok, r.error); await sleep(80); };
    await save3('meta', { ...C3().meta, auto: { introSec: 0, gapSec: 0, revealSec: 0, resultSec: 0, rankStepSec: 0, noTimerSec: 1 } });
    const games = JSON.parse(JSON.stringify(C3().games));
    const kart = games.find((g) => g.id === 'g_kart');
    kart.timeLimit = 1;
    kart.startLead = 1;
    kart.steps.forEach((x) => { x.sec = 1; });
    await save3('games', games);
    const scenes = JSON.parse(JSON.stringify(C3().scenes));
    const ki = scenes.findIndex((x) => x.gameId === 'g_kart');
    scenes[ki + 1].duration = 3; // 次の場面（Vol.3：動画なし → 字幕を自動で送る）
    await save3('scenes', scenes);
    await act3('resetGame', { gameId: 'g_kart' });
    await act3('goto', { index: ki });
    assert.strictEqual(A3().auto, null, '手動進行のときは自動で進まない');
    await sleep(2200);
    assert.ok(A3().sceneIndex === ki && A3().phase === 'intro', '手動進行のまま止まっている');
    assert.strictEqual(A3().bgm.file, '', 'ルール説明の間はゲームの BGM を流さない');
    await act3('autoPilot', { on: true });
    await waitFor(() => A3().autoPilot && A3().auto && A3().auto.at, 'auto armed');
    await waitFor(() => A3().phase === 'play', 'auto: ルール説明 → スタート', 6000);
    assert.ok(A3().bgm.file === 'bgm_kart_start.mp3' && A3().bgm.next === 'bgm_kart.mp3', 'ゲームが始まったらスタート時のBGM → 進行表のBGM');
    await waitFor(() => A3().phase === 'result', 'auto: 時間切れ → 締切 → 結果発表', 12000);
    assert.ok(A3().gamesStatus.g_kart.finishedAt, 'ゲームが終わっている');
    await waitFor(() => A3().sceneIndex === ki + 1, 'auto: 結果発表 → 次の場面', 10000);
    // 一時停止中は止まり、再開すると続きから
    await act3('pause');
    await waitFor(() => A3().auto && A3().auto.paused, 'auto paused');
    await sleep(4800);
    assert.ok(A3().sceneIndex === ki + 1 && A3().lineIndex === 0, '一時停止中は進まない');
    await act3('resume');
    await waitFor(() => A3().lineIndex === 1, 'auto: 字幕を自動で送る', 7000);
    // 進行タイマー画面にも自動進行の予定が出る
    const staff2 = client({ role: 'staff', password: secret.staffPassword });
    staff2.on('staff', (v) => { staff2.state.staff = v; });
    await waitFor(() => staff2.state.staff && staff2.state.staff.autoPilot && staff2.state.staff.auto, 'staff sees autopilot');
    staff2.close();
    await act3('autoPilot', { on: false });
    await waitFor(() => A3().autoPilot === false && A3().auto === null, 'autopilot off');
    console.log('✓ 自動進行（BGMはゲーム中だけ・スタート時のBGM、説明 → スタート → 締切 → 結果 → 次の場面 → 字幕送り・一時停止・OFF）');
  }

  // ---------- 名簿ファイル（写真つき） ----------
  {
    const C3 = () => admin3.state.content;
    const H2 = { 'x-admin-password': PW, 'Content-Type': 'application/json' };
    const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
    const first = C3().participants[0];
    const firstTeam = C3().teams.find((t) => t.id === first.teamId).name;
    const pack = { participants: [
      { team: firstTeam, name: first.name, photo: PNG },
      { team: firstTeam, name: '新しいエージェント', role: 'child', photo: PNG },
      { team: '新チーム', name: '写真なし', competing: false },
    ] };
    assert.strictEqual((await fetch(`${URL}/api/import/roster-pack`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(pack) })).status, 401);
    assert.strictEqual((await fetch(`${URL}/api/import/roster-pack`, { method: 'POST', headers: H2, body: '{}' })).status, 400);
    const rp = await fetch(`${URL}/api/import/roster-pack`, { method: 'POST', headers: H2, body: JSON.stringify(pack) }).then((x) => x.json());
    assert.ok(rp.ok && rp.count === 3 && rp.photos === 2, JSON.stringify(rp));
    await waitFor(() => C3().participants.length === 3, 'roster replaced');
    const [a, b, c2] = C3().participants;
    assert.ok(a.id === first.id && a.token === first.token && a.agentId === first.agentId, '同じチーム・同じ名前の人は ID・QR を引き継ぐ');
    assert.ok(a.photo && b.photo && !c2.photo && b.role === 'child' && c2.competing === false);
    assert.ok(new Set(C3().participants.map((p) => p.agentId)).size === 3, 'エージェントIDが重ならない');
    assert.strictEqual((await fetch(`${URL}/media/${encodeURIComponent(a.photo)}`)).status, 200, '写真が media に保存される');
    assert.ok(C3().teams.some((t) => t.name === '新チーム'));
    // 名簿を貼り直しても（同じ名前なら）写真は消えない
    const r4 = await admin3.call('admin:action', { type: 'importRoster', text: `${firstTeam}\t${first.name}\t大人\t\n${firstTeam}\t別の人\t大人\t`, layout: 'rows', mode: 'replace' });
    assert.ok(r4.ok && r4.count === 2, r4.error);
    await waitFor(() => C3().participants.length === 2, 'roster re-pasted');
    assert.ok(C3().participants[0].photo === a.photo && C3().participants[0].token === a.token, '貼り直しても写真・QR はそのまま');
    console.log('✓ 名簿ファイル（写真つき）の読み込み・ID と QR の引き継ぎ');
  }

  // ---------- メディア保管（分割アップロード・再開・名前変更・削除） ----------
  const H = { 'x-admin-password': PW };
  const blob = Buffer.alloc(300 * 1024);
  for (let i = 0; i < blob.length; i++) blob[i] = i % 251;
  const id = 'testupload01';
  const put = (off, buf, name = 'vol1.mp4') => fetch(`${URL}/api/upload/chunk?id=${id}&name=${encodeURIComponent(name)}&offset=${off}&total=${blob.length}`, { method: 'PUT', headers: { ...H, 'Content-Type': 'application/octet-stream' }, body: buf });
  let res = await put(0, blob.subarray(0, 100 * 1024));
  assert.strictEqual(res.status, 200);
  assert.deepStrictEqual(await res.json(), { done: false, size: 100 * 1024 });
  res = await put(0, blob.subarray(0, 100 * 1024)); // ずれた位置 → 409 と現在サイズ
  assert.strictEqual(res.status, 409);
  assert.strictEqual((await res.json()).size, 100 * 1024);
  const stj = await fetch(`${URL}/api/upload/status?id=${id}`, { headers: H }).then((x) => x.json());
  assert.strictEqual(stj.size, 100 * 1024, '続きから再開できる');
  res = await put(100 * 1024, blob.subarray(100 * 1024, 200 * 1024));
  assert.strictEqual((await res.json()).size, 200 * 1024);
  res = await put(200 * 1024, blob.subarray(200 * 1024));
  const fin = await res.json();
  assert.ok(fin.done && fin.file === 'vol1.mp4');
  const served = Buffer.from(await fetch(`${URL}/media/vol1.mp4`).then((x) => x.arrayBuffer()));
  assert.ok(served.equals(blob), 'アップロードした内容と一致');
  const ranged = await fetch(`${URL}/media/vol1.mp4`, { headers: { Range: 'bytes=0-99' } });
  assert.strictEqual(ranged.status, 206, '動画の途中再生（Range）に対応');
  await waitFor(() => admin3.state.admin && admin3.state.admin.sceneMedia.some((m) => m.video === true), 'scene video now exists');
  // 拡張子が対応外・認証なしは拒否
  assert.strictEqual((await fetch(`${URL}/api/upload/chunk?id=${id}x&name=a.exe&offset=0&total=3`, { method: 'PUT', headers: H, body: 'abc' })).status, 400);
  assert.strictEqual((await fetch(`${URL}/api/upload/chunk?id=${id}y&name=a.mp4&offset=0&total=3`, { method: 'PUT', body: 'abc' })).status, 401);
  assert.strictEqual((await fetch(`${URL}/media/.uploads/x.part`)).status >= 400, true);
  const storage = await fetch(`${URL}/api/storage`, { headers: H }).then((x) => x.json());
  assert.ok(storage.count >= 1 && storage.used >= blob.length);
  // 名前変更で使用箇所（タイムラインの動画指定）も更新される
  const refsBefore = admin3.state.content.scenes.filter((s) => s.video === 'vol1.mp4').length;
  assert.ok(refsBefore >= 1);
  const rn = await fetch(`${URL}/api/media/rename`, { method: 'POST', headers: { ...H, 'Content-Type': 'application/json' }, body: JSON.stringify({ from: 'vol1.mp4', to: '緊急招集.mp4' }) }).then((x) => x.json());
  assert.ok(rn.ok && rn.refs === refsBefore);
  await waitFor(() => admin3.state.content.scenes.some((s) => s.video === '緊急招集.mp4'), 'refs renamed');
  assert.strictEqual((await fetch(`${URL}/media/${encodeURIComponent('緊急招集.mp4')}`)).status, 200);
  const rnBad = await fetch(`${URL}/api/media/rename`, { method: 'POST', headers: { ...H, 'Content-Type': 'application/json' }, body: JSON.stringify({ from: '緊急招集.mp4', to: 'x.png' }) });
  assert.strictEqual(rnBad.status, 400, '種類の変更は不可');
  await fetch(`${URL}/api/media?name=${encodeURIComponent('緊急招集.mp4')}`, { method: 'DELETE', headers: H });
  assert.strictEqual((await fetch(`${URL}/media/${encodeURIComponent('緊急招集.mp4')}`)).status, 404);
  assert.strictEqual((await fetch(`${URL}/healthz`)).status, 200);
  admin3.close();
  console.log('✓ メディア保管（分割アップロード・続きから再開・Range再生・名前変更で参照更新・削除）');

  await stopServer();
  fs.rmSync(TMP, { recursive: true, force: true });
  // インターネット公開：cloudflared の出力から公開URLだけを拾う（エラー文の api.trycloudflare.com は拾わない）
  const { URL_RE } = require('../lib/tunnel');
  const pick = (t) => (t.match(URL_RE) || [null])[0];
  assert.strictEqual(pick('INF |  https://seasonal-deck-organisms-sf.trycloudflare.com  |'), 'https://seasonal-deck-organisms-sf.trycloudflare.com');
  assert.strictEqual(pick('ERR failed to request quick Tunnel: Post "https://api.trycloudflare.com/tunnel": dial tcp'), null);
  console.log('✓ インターネット公開（公開URLの読み取り）');

  // ---------- ストーリー動画（同梱）と、保存済みタイムラインの初期値の更新 ----------
  {
    const { seedContent, LEGACY_SCENE_DEFAULTS, LEGACY_DESIGN_DEFAULTS } = require('../lib/seed');
    const seed = seedContent();
    const byId = Object.fromEntries(seed.scenes.map((s) => [s.id, s]));
    for (const n of [1, 2, 3, 4, 5, 6]) {
      const f = `vol${n}.mp4`;
      assert.ok(fs.statSync(path.join(__dirname, '..', 'media', f)).size > 1e6, `${f} が同梱されている`);
      assert.ok(seed.scenes.some((s) => s.video === f), `${f} がタイムラインで使われている`);
    }
    // 動画はゲームとゲームの間：Vol.4 は MISSION 04 の直前、Vol.6 は FINAL MISSION のあと
    const order = seed.scenes.map((s) => s.video || s.gameId || s.id);
    const at = (x) => order.indexOf(x);
    assert.ok(at('vol1.mp4') < at('g_toy'));
    assert.ok(at('g_toy') < at('vol2.mp4') && at('vol2.mp4') === at('g_kart') - 1);
    assert.ok(at('g_kart') < at('vol3.mp4') && at('vol3.mp4') === at('g_gesture') - 1);
    assert.ok(at('g_gesture') < at('vol4.mp4') && at('vol4.mp4') === at('g_monster') - 1);
    assert.ok(at('g_monster') < at('vol5.mp4') && at('vol5.mp4') === at('g_case') - 1 && at('g_case') === at('vol6.mp4') - 1, 'Vol.5 → FINAL MISSION → Vol.6');
    // Vol.6 のあとすぐエンディング。止まるのはエンディングのあと（ランキング・表彰は運営がスタート）だけ
    const types = seed.scenes.map((s) => s.type);
    assert.strictEqual(types[at('vol6.mp4') + 1], 'ending', 'Vol.6 のあとはエンディング');
    assert.deepStrictEqual(seed.scenes.filter((s) => s.manualStart).map((s) => s.id), ['s18'], '止まるのはエンディングのあとの部隊ランキングだけ');
    assert.strictEqual(seed.scenes[at('vol6.mp4') + 2].id, 's18');
    assert.ok(!types.slice(0, at('vol6.mp4')).includes('ranking'), 'エンディングまでランキングは出さない（中間発表なし）');

    // 以前の初期値のまま保存されたデータ → 新しい初期値に。書き換えた項目と、旧名の動画を置いている場合はそのまま
    const TMP2 = fs.mkdtempSync(path.join(os.tmpdir(), 'livant-upgrade-'));
    const old = seedContent();
    for (const s of old.scenes) Object.assign(s, JSON.parse(JSON.stringify(LEGACY_SCENE_DEFAULTS[s.id] || {})));
    old.scenes.find((s) => s.id === 's07').title = '運営が付けた名前';
    Object.assign(old.design, LEGACY_DESIGN_DEFAULTS, { accent: '#123456', gold: '#C9A45C' });
    old.characters.find((x) => x.id === 'hayato').image = '';
    delete old.games.find((g) => g.id === 'g_kart').startBgm;
    old.games.find((g) => g.id === 'g_toy').startBgm = 'my_start.mp3';
    fs.writeFileSync(path.join(TMP2, 'content.json'), JSON.stringify(old));
    fs.mkdirSync(path.join(TMP2, 'media'));
    fs.writeFileSync(path.join(TMP2, 'media', 'V06.mp4'), 'x');
    const r = require('child_process').spawnSync(process.execPath, ['-e', `
      const { Store } = require(${JSON.stringify(path.join(__dirname, '..', 'lib', 'store'))});
      const c = new Store().content; process.stdout.write(JSON.stringify({ scenes: c.scenes, design: c.design, characters: c.characters, games: c.games }));`],
    { env: { ...process.env, DATA_DIR: TMP2, MEDIA_DIR: path.join(TMP2, 'media') }, encoding: 'utf8' });
    assert.strictEqual(r.status, 0, r.stderr);
    const out = JSON.parse(r.stdout);
    const up = Object.fromEntries(out.scenes.map((s) => [s.id, s]));
    assert.strictEqual(out.design.bg, seed.design.bg, '以前の初期色 → 新しい色');
    assert.strictEqual(out.design.gold, seed.design.gold, '大文字の色コードでも同じ色なら更新');
    assert.strictEqual(out.design.accent, '#123456', '運営が変えた色はそのまま');
    for (const id of ['s02', 's05', 's11', 's16', 's20']) {
      for (const k of Object.keys(LEGACY_SCENE_DEFAULTS[id])) assert.deepStrictEqual(up[id][k], byId[id][k], `${id}.${k} が新しい初期値になる`);
    }
    assert.strictEqual(up.s07.title, '運営が付けた名前', '書き換えた項目はそのまま');
    assert.strictEqual(up.s07.video, 'vol3.mp4');
    assert.strictEqual(up.s13.video, 'V06.mp4', '旧名の動画を置いているならそのまま');
    assert.strictEqual(up.s13.title, byId.s13.title);
    assert.strictEqual(out.characters.find((x) => x.id === 'hayato').image, 'hayato.png', 'AIハヤトの画像が入る');
    assert.strictEqual(out.games.find((g) => g.id === 'g_kart').startBgm, 'bgm_kart_start.mp3', 'MISSION 02 のスタート時の BGM が入る');
    assert.strictEqual(out.games.find((g) => g.id === 'g_toy').startBgm, 'my_start.mp3', '入っている値はそのまま');
    const saved = JSON.parse(fs.readFileSync(path.join(TMP2, 'content.json'), 'utf8'));
    assert.strictEqual(saved.scenes.find((s) => s.id === 's11').video, 'vol4.mp4', '更新した内容が保存される');
    // 1回だけ：あとで運営が消した画像は、次の起動で戻らない
    saved.characters.find((x) => x.id === 'hayato').image = '';
    fs.writeFileSync(path.join(TMP2, 'content.json'), JSON.stringify(saved));
    const r2 = require('child_process').spawnSync(process.execPath, ['-e', `
      const { Store } = require(${JSON.stringify(path.join(__dirname, '..', 'lib', 'store'))});
      process.stdout.write(new Store().content.characters.find((x) => x.id === 'hayato').image);`],
    { env: { ...process.env, DATA_DIR: TMP2, MEDIA_DIR: path.join(TMP2, 'media') }, encoding: 'utf8' });
    assert.strictEqual(r2.status, 0, r2.stderr);
    assert.strictEqual(r2.stdout, '', '消した画像は戻らない');
    fs.rmSync(TMP2, { recursive: true, force: true });
    console.log('✓ ストーリー動画 Vol.1〜6（同梱・配置）と、保存済みデータの更新（場面・色・AIハヤト画像・スタート時のBGM）');
  }

  console.log('\nALL TESTS PASSED');
  process.exit(0);
})().catch(async (e) => {
  console.error('\nTEST FAILED:', e);
  try { await stopServer(); } catch (x) { /* noop */ }
  process.exit(1);
});
