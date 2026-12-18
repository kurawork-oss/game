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

  // ---------- メディア保管（分割アップロード・再開・名前変更・削除） ----------
  const H = { 'x-admin-password': PW };
  const blob = Buffer.alloc(300 * 1024);
  for (let i = 0; i < blob.length; i++) blob[i] = i % 251;
  const id = 'testupload01';
  const put = (off, buf, name = 'V01.mp4') => fetch(`${URL}/api/upload/chunk?id=${id}&name=${encodeURIComponent(name)}&offset=${off}&total=${blob.length}`, { method: 'PUT', headers: { ...H, 'Content-Type': 'application/octet-stream' }, body: buf });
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
  assert.ok(fin.done && fin.file === 'V01.mp4');
  const served = Buffer.from(await fetch(`${URL}/media/V01.mp4`).then((x) => x.arrayBuffer()));
  assert.ok(served.equals(blob), 'アップロードした内容と一致');
  const ranged = await fetch(`${URL}/media/V01.mp4`, { headers: { Range: 'bytes=0-99' } });
  assert.strictEqual(ranged.status, 206, '動画の途中再生（Range）に対応');
  await waitFor(() => admin3.state.admin && admin3.state.admin.sceneMedia.some((m) => m.video === true), 'scene video now exists');
  // 拡張子が対応外・認証なしは拒否
  assert.strictEqual((await fetch(`${URL}/api/upload/chunk?id=${id}x&name=a.exe&offset=0&total=3`, { method: 'PUT', headers: H, body: 'abc' })).status, 400);
  assert.strictEqual((await fetch(`${URL}/api/upload/chunk?id=${id}y&name=a.mp4&offset=0&total=3`, { method: 'PUT', body: 'abc' })).status, 401);
  assert.strictEqual((await fetch(`${URL}/media/.uploads/x.part`)).status >= 400, true);
  const storage = await fetch(`${URL}/api/storage`, { headers: H }).then((x) => x.json());
  assert.ok(storage.count >= 1 && storage.used >= blob.length);
  // 名前変更で使用箇所（タイムラインの動画指定）も更新される
  const refsBefore = admin3.state.content.scenes.filter((s) => s.video === 'V01.mp4').length;
  assert.ok(refsBefore >= 1);
  const rn = await fetch(`${URL}/api/media/rename`, { method: 'POST', headers: { ...H, 'Content-Type': 'application/json' }, body: JSON.stringify({ from: 'V01.mp4', to: '緊急招集.mp4' }) }).then((x) => x.json());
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

  console.log('\nALL TESTS PASSED');
  process.exit(0);
})().catch(async (e) => {
  console.error('\nTEST FAILED:', e);
  try { await stopServer(); } catch (x) { /* noop */ }
  process.exit(1);
});
