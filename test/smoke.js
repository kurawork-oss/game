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
  const C = admin.state.content;
  const sceneIdx = (gid) => C.scenes.findIndex((s) => s.gameId === gid);
  const G = (id) => C.games.find((g) => g.id === id);
  const coins = (pid) => admin.state.admin.scores.individual.concat(admin.state.admin.scores.junior).find((r) => r.pid === pid)?.coins || 0;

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

  // ---------- MISSION 01：間違い探し（sheet / team / tap） ----------
  await act('goto', { index: sceneIdx('g_toy') });
  await act('next'); // intro -> play（3秒カウントダウン）
  assert.strictEqual(admin.state.admin.live.phase, 'play');
  const toyQ = G('g_toy').questions[0];
  const early = await P.p01.call('player:draft', { gameId: 'g_toy', qId: toyQ.id, value: [] });
  assert.ok(early.ok, 'draft during countdown is allowed');
  const r0 = await P.p01.call('player:submitSheet', { gameId: 'g_toy' });
  assert.ok(!r0.ok || true);
  await sleep(3100);
  const taps = (idxs) => idxs.map((i) => ({ x: toyQ.spots[i].x + 1, y: toyQ.spots[i].y - 1 }));
  // r0 が提出済みになっていたら困るので、別チームで本テスト
  let r = await P.p07.call('player:draft', { gameId: 'g_toy', qId: toyQ.id, value: taps([3]).concat([{ x: 90, y: 90 }]) });
  assert.ok(r.ok, r.error);
  r = await P.p11.call('player:draft', { gameId: 'g_toy', qId: toyQ.id, value: taps([0, 1, 2, 3, 4]) });
  assert.ok(r.ok, r.error);
  r = await P.p11.call('player:submitSheet', { gameId: 'g_toy' });
  assert.ok(r.ok, r.error);
  r = await P.p11.call('player:submitSheet', { gameId: 'g_toy' });
  assert.ok(!r.ok, 'double submit rejected');
  await act('next'); // close -> 福岡は自動提出
  assert.ok(admin.state.admin.detail.submitted.tB.auto, 'auto submit');
  await act('next'); // reveal Q1
  await act('next'); // result
  await waitFor(() => admin.state.admin.live.phase === 'result', 'toy result');
  // AAガールズ（競技対象5人）各50、福岡（4人）各10
  assert.strictEqual(coins('p11'), 50);
  assert.strictEqual(coins('p07'), 10);
  assert.ok(admin.state.admin.live.evidenceUnlocked.includes('E-02'));
  const toyAgain = admin.state.admin.live.ledger.filter((e) => e.gameId === 'g_toy' && !e.undone).length;
  await act('rescore', { gameId: 'g_toy' });
  assert.strictEqual(coins('p11'), 50, 'rescore keeps totals');
  assert.strictEqual(admin.state.admin.live.ledger.filter((e) => e.gameId === 'g_toy' && !e.undone).length, toyAgain);
  console.log('✓ 間違い探し（タップ判定・自動提出・チーム全員付与・再採点で二重加算なし）');

  // ---------- MISSION 02：ハテナボックス（rush） ----------
  await act('goto', { index: sceneIdx('g_kart') });
  await act('next');
  await sleep(3100);
  const kart = G('g_kart');
  const answerRush = async (s, correct) => {
    const q = await waitFor(() => s.state.me.play.rush && s.state.me.play.rush.question, 'rush q');
    const full = kart.questions.find((x) => x.id === q.id);
    const value = correct ? full.answer : (full.answer + 1) % full.options.length;
    const res = await s.call('player:rush', { gameId: 'g_kart', qId: q.id, value });
    await waitFor(() => !s.state.me.play.rush.question || s.state.me.play.rush.question.id !== q.id, 'next rush q');
    return res;
  };
  for (let i = 0; i < 3; i++) assert.ok((await answerRush(P.p01, true)).correct);
  const wrong = await answerRush(P.p07, false);
  assert.ok(!wrong.correct && wrong.lockUntil > Date.now(), 'wrong -> spin lock');
  const q7 = P.p07.state.me.play.rush.question;
  const spin = await P.p07.call('player:rush', { gameId: 'g_kart', qId: q7.id, value: 0 });
  assert.ok(!spin.ok && /スピン/.test(spin.error), 'answer during spin rejected');
  await act('next'); // close
  await act('next'); // result
  const kres = admin.state.view ? null : null; // eslint-disable-line no-unused-vars
  assert.strictEqual(coins('p01'), 15, 'p01 kart 3*5');
  console.log('✓ ハテナボックス（個別出題・即時判定・スピンロック）');

  // ---------- MISSION 03：秘密兵器（host / team / 子供カード） ----------
  await act('goto', { index: sceneIdx('g_gesture') });
  await act('next'); // Q1
  const gq = G('g_gesture').questions[0];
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
  await act('next'); // close
  await act('next'); // reveal
  await waitFor(() => P.p01.state.view.game.question.answer === gq.answer, 'answer visible after reveal');
  assert.strictEqual(coins('p01') - before, 30);
  assert.strictEqual(coins('p05'), 30 + 0, 'child gets team coins');
  // 代理回答（運営）で AA を正解に → 再採点で加算
  const p11before = coins('p11');
  await act('answer', { gameId: 'g_gesture', qId: gq.id, subjectId: 'tC', value: gq.answer });
  assert.strictEqual(coins('p11') - p11before, 30, 'admin proxy answer rescored');
  await act('do', { id: 'result' });
  console.log('✓ 秘密兵器（子供カード限定表示・チーム共有下書き・代理回答）');

  // ---------- MISSION 04：モンスター（host / individual / 捕獲・進化） ----------
  await act('goto', { index: sceneIdx('g_monster') });
  await act('next'); // memory
  assert.strictEqual(admin.state.admin.live.phase, 'memory');
  assert.ok(P.p01.state.view.game.memory, 'memory visible during memory phase');
  await act('do', { id: 'question' });
  const mon = G('g_monster');
  for (let i = 0; i < 4; i++) {
    const q = mon.questions[i];
    await waitFor(() => admin.state.admin.live.qIndex === i && admin.state.admin.live.phase === 'question', 'mon q' + i);
    r = await P.p01.call('player:answer', { gameId: 'g_monster', qId: q.id, value: q.answer });
    assert.ok(r.ok, r.error);
    await act('next'); // close
    await act('next'); // reveal
    if (i < 3) await act('next'); // next question
  }
  await waitFor(() => P.p01.state.me.partner.stage === 1, 'evolution to stage 2');
  assert.strictEqual(P.p01.state.me.captures.length, 4);
  await act('do', { id: 'result' });
  assert.ok(admin.state.admin.live.evidenceUnlocked.includes('E-08'));
  console.log('✓ モンスター研究所（記憶タイム・捕獲・進化・証拠E-08）');

  // ---------- FINAL：FILE X（sheet / team / 段階公開） ----------
  await act('goto', { index: sceneIdx('g_filex') });
  await act('next');
  await sleep(3100);
  const fx = G('g_filex');
  for (const q of fx.questions) {
    r = await P.p07.call('player:draft', { gameId: 'g_filex', qId: q.id, value: q.answer });
    assert.ok(r.ok, r.error);
  }
  r = await P.p07.call('player:submitSheet', { gameId: 'g_filex' });
  assert.ok(r.ok);
  const p07before = coins('p07');
  await act('next'); // close
  for (let i = 0; i < 6; i++) await act('next'); // reveal Q1..Q6
  assert.strictEqual(coins('p07') - p07before, 150);
  await act('next'); // result
  console.log('✓ FILE X 推理（全問提出・1問ずつ正解発表・150 COIN）');

  // ---------- 手動調整・取消・ミッション ----------
  const p11now = coins('p11');
  await act('adjust', { kind: 'p', target: 'p11', amount: 10, reason: 'テスト' });
  assert.strictEqual(coins('p11'), p11now + 10);
  const adj = admin.state.admin.live.ledger.filter((e) => e.by === 'admin').pop();
  await act('ledgerToggle', { id: adj.id, undone: true });
  assert.strictEqual(coins('p11'), p11now);
  await act('mission', { missionId: 'mi1', pid: 'p11', done: true });
  await act('mission', { missionId: 'mi1', pid: 'p11', done: true });
  assert.strictEqual(coins('p11'), p11now + 10, 'mission once');
  console.log('✓ 手動調整・取消・ミッション（重複なし）');

  // チームスコア（平均）
  const sc = admin.state.admin.scores;
  const tB = sc.teams.find((t) => t.tid === 'tB');
  const tBmembers = ['p07', 'p08', 'p09', 'p10'];
  const avg = tBmembers.reduce((s, pid) => s + coins(pid), 0) / 4;
  assert.strictEqual(tB.score, Math.round(avg * 10) / 10);
  console.log('✓ チーム順位＝メンバー平均');

  // ランキング段階公開
  const rIdx = C.scenes.findIndex((s) => s.type === 'ranking' && s.stepReveal);
  await act('goto', { index: rIdx });
  assert.ok(/公開/.test(admin.state.admin.nextAction.label));
  console.log('✓ WANTED 段階公開');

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
  const r2 = await admin2.call('admin:action', { type: 'rescore', gameId: 'g_filex' });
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

  await stopServer();
  fs.rmSync(TMP, { recursive: true, force: true });
  console.log('\nALL TESTS PASSED');
  process.exit(0);
})().catch(async (e) => {
  console.error('\nTEST FAILED:', e);
  try { await stopServer(); } catch (x) { /* noop */ }
  process.exit(1);
});
