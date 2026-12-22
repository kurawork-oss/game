'use strict';
// =============================================================
// ZERO SYSTEM — イベント進行エンジン
//  ・シーン（タイムライン）の切替
//  ・ゲームのフェーズ管理（intro / memory / question / play / closed / reveal / result）
//  ・タイマー（サーバー時刻基準）
//  ・回答受付・採点・COIN台帳（重複加算防止キー付き）
//  ・役割ごとのビュー生成（会場画面 / 個人端末 / 運営画面 / 子供カード）
// =============================================================
const { newId } = require('./store');
const schedule = require('../public/js/schedule');

const now = () => Date.now();
const shuffle = (arr) => {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
};
const uniqPush = (arr, v) => { if (!arr.includes(v)) arr.push(v); };
const norm = (s) => String(s == null ? '' : s).normalize('NFKC').toLowerCase().replace(/\s+/g, '');
// 文字入力の答え合わせ用：全角・半角、大文字・小文字、カタカナ・ひらがな、空白や「・」「-」などの記号の違いは同じとみなす
const normText = (s) => norm(s).replace(/[\u30a1-\u30f6]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0x60))
  .replace(/[・･\-‐－―_.。、,，!?！？「」『』"'`（）()［］\[\]【】〜~]/g, '');

const PHASE_LABEL = {
  idle: '待機', intro: 'ルール説明', memory: '記憶タイム', question: '回答受付中', play: 'プレイ中',
  closed: '締切', reveal: '正解発表', review: '答え合わせ', result: '結果発表',
};

class Engine {
  constructor(store, opts = {}) {
    this.store = store;
    this.mediaExists = opts.mediaExists || (() => false);
    this.mediaUrl = opts.mediaUrl || ((f) => f);
    this.mediaFiles = opts.mediaFiles || (() => []); // 画像ファイルの一覧（MISSION 04 の名前と同じ名前の画像を探す）
    this.online = new Map(); // pid -> socket count
    this.onChange = () => {};
    this.onContentChange = () => {};
    this._timeout = null;
    this._sceneTimeout = null;
    this._autoTimeout = null;
    this._huntTimeout = null;
    this.rebuildKeyIndex();
    this.armTimer();
    this.armSceneAuto();
    this.armRevealHold();
    this.armAuto();
    this.armHunt();
  }

  get c() { return this.store.content; }
  get L() { return this.store.live; }

  changed() {
    this.armAuto();
    this.armHunt();
    this.store.saveSoon();
    this.onChange();
    if (this.bots) this.bots.poke();
  }

  contentChanged() {
    this.armAuto();
    this.store.saveSoon();
    this.onContentChange();
    if (this.bots) this.bots.poke();
    this.onChange();
  }

  // ---------------------------------------------------------
  // 参照ヘルパ
  // ---------------------------------------------------------
  scene(i = this.L.sceneIndex) { return this.c.scenes[i] || null; }
  game(id) { return this.c.games.find((g) => g.id === id) || null; }
  participant(id) { return this.c.participants.find((p) => p.id === id) || null; }
  team(id) { return this.c.teams.find((t) => t.id === id) || null; }
  currentGame() {
    const s = this.scene();
    return s && s.type === 'game' ? this.game(s.gameId) : null;
  }
  gstate(gid) {
    const L = this.L;
    if (!L.games[gid]) L.games[gid] = { answers: {}, drafts: {}, submitted: {}, rush: {}, drawn: null, scoredQs: [], results: {}, startedAt: null };
    return L.games[gid];
  }
  // 本番で使う問題（予備 spare は除く）。記憶セットのあるゲームはセット順に並べ、予備セットの問題は除く。
  activeQuestions(game) {
    if (!game) return [];
    const qs = game.questions || [];
    if (this.hasSets(game)) {
      return this.activeSets(game).flatMap((st) => qs.filter((q) => q.set === st.id));
    }
    return qs.filter((q) => !q.spare);
  }
  questionsOf(game) {
    if (!game) return [];
    const active = this.activeQuestions(game);
    const gs = this.L.games[game.id];
    if (gs && Array.isArray(gs.drawn) && game.mode !== 'rush') {
      const map = new Map(active.map((q) => [q.id, q]));
      const list = gs.drawn.map((id) => map.get(id)).filter(Boolean);
      if (list.length) return list;
    }
    return active;
  }
  // ---- 事業部（CR / Alliance など）：チームに設定し、問題ごとに出し分ける ----
  divisionOf(pid) {
    const p = this.participant(pid);
    const t = p ? this.team(p.teamId) : null;
    return (t && t.division) || '';
  }
  isDivisional(game) { return this.activeQuestions(game).some((q) => q.division); }
  divisionsOf(game) { return [...new Set(this.activeQuestions(game).map((q) => q.division).filter(Boolean))]; }
  divisionMatch(q, div) { return !q.division || q.division === div; }
  questionsFor(game, pid) {
    const div = this.divisionOf(pid);
    return this.questionsOf(game).filter((q) => this.divisionMatch(q, div));
  }
  // ---- 記憶セット（盤面ごとに 記憶 → 出題 → 答え合わせ を繰り返す） ----
  hasSets(game) { return !!(game && game.memory && Array.isArray(game.memory.sets) && game.memory.sets.length); }
  activeSets(game) { return this.hasSets(game) ? game.memory.sets.filter((st) => !st.spare) : []; }
  setQuestions(game, setIdx) {
    const st = this.activeSets(game)[setIdx];
    return st ? this.questionsOf(game).filter((q) => q.set === st.id) : [];
  }
  firstQuestionOfSet(game, setIdx) {
    const first = this.setQuestions(game, setIdx)[0];
    return first ? this.questionsOf(game).indexOf(first) : -1;
  }
  // セットごとの設定（記憶時間・答え合わせの時間）。空欄ならゲームの設定
  setDuration(game, st) { return Number(st && st.duration) > 0 ? Number(st.duration) : (Number(game.memory && game.memory.duration) || 30); }
  setReviewTime(game, st) {
    if (st && st.reviewTime !== undefined && st.reviewTime !== null && st.reviewTime !== '' && Number.isFinite(Number(st.reviewTime)) && Number(st.reviewTime) >= 0) return Number(st.reviewTime);
    return Number(game.memory && game.memory.reviewTime) || 0;
  }
  // ---- 盤面うめ（type: 'grid'）：覚えた盤面のマスを、名前の一覧（プルダウン）から選んで埋める。正解はその問題のセットの盤面 ----
  gameOfQuestion(q) { return (this.c.games || []).find((x) => (x.questions || []).includes(q)) || null; }
  gridSet(game, q) {
    const sets = game && game.memory && Array.isArray(game.memory.sets) ? game.memory.sets : [];
    return sets.find((st) => st.id === q.set) || null;
  }
  gridAnswer(game, q) {
    const st = this.gridSet(game, q);
    return st ? (st.grid || []).flat().map((n) => String(n == null ? '' : n).trim()) : [];
  }
  gridCols(game, q) {
    const st = this.gridSet(game, q);
    return st ? Math.max(1, ...(st.grid || []).map((r) => r.length)) : 1;
  }
  gridNames(game, q) {
    return [...new Set(this.gridAnswer(game, q).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'ja'));
  }
  currentQuestion() {
    const g = this.currentGame();
    if (!g) return null;
    return this.questionsOf(g)[this.L.qIndex] || null;
  }
  teamMembers(tid, { forScore = false } = {}) {
    return this.c.participants.filter((p) => p.teamId === tid && p.competing !== false &&
      (!forScore || this.c.meta.includeChildrenInTeam !== false || p.role !== 'child'));
  }
  subjectOf(game, pid) {
    const p = this.participant(pid);
    if (!p) return null;
    return game.scope === 'team' ? (p.teamId || null) : p.id;
  }
  // ---- MISSION 04：盤面の名前ごとの画像 ----
  // 運営画面で名前ごとに指定した画像（memory.images）→ なければ、名前と同じファイル名の画像（例：ピカチュウ.png）
  memoryImageIndex() {
    const t = Date.now();
    if (this._imgIndex && t - this._imgIndex.t < 3000) return this._imgIndex.map;
    const map = new Map();
    for (const f of this.mediaFiles() || []) map.set(norm(String(f).replace(/\.[^.]+$/, '')), f);
    this._imgIndex = { t, map };
    return map;
  }
  imageForName(g, name) {
    const set = g && g.memory && g.memory.images ? g.memory.images[name] : '';
    if (set) { const r = this.resolveMedia(set); if (r.url) return r.url; }
    const f = this.memoryImageIndex().get(norm(name));
    return f ? this.mediaUrl(f) : '';
  }
  nameImages(g, names) {
    const out = {};
    for (const n of names) { const k = String(n || '').trim(); if (k && !out[k]) { const u = this.imageForName(g, k); if (u) out[k] = u; } }
    return out;
  }

  // スマホを使う人：競技対象の大人（子供は設定で ON にしたときだけ）。ログインの名前一覧・ログイン人数・ダミー参加者に使う
  usesPhone(p) {
    if (!p || p.competing === false) return false;
    return p.role !== 'child' || this.c.meta.childrenPhones === true;
  }
  // 子供は個人戦に参加しない（チーム戦で得たCOINだけが入る）。設定で個人戦にも参加させられる
  childSitsOut(g, pid) {
    if (!g || g.scope === 'team' || this.c.meta.childrenIndividual === true) return false;
    const p = this.participant(pid);
    return !!(p && p.role === 'child');
  }
  // 下書き（選ぶ・丸を付ける）ができる人。チーム戦で「チーム全員が選べる」（teamDraft: 'all'）ゲームはメンバー全員、
  // それ以外のチーム戦は代表者だけ。確定・提出はどちらも代表者だけ（canSubmitForTeam）
  canDraft(g, pid) {
    if (!g) return false;
    if (g.scope === 'team') {
      const p = this.participant(pid);
      if (g.teamDraft === 'all') return !!(p && p.teamId);
      return this.canSubmitForTeam(pid);
    }
    return !this.childSitsOut(g, pid);
  }
  // チーム戦で操作できる人（代表者がいれば代表者だけ）
  canOperate(g, pid) {
    if (!g) return false;
    if (g.scope === 'team') return this.canSubmitForTeam(pid);
    return !this.childSitsOut(g, pid);
  }
  canSubmitForTeam(pid) {
    const p = this.participant(pid);
    if (!p || !p.teamId) return false;
    const leader = this.c.meta.teamSubmit === 'leader' ? this.teamLeader(p.teamId) : null;
    if (!leader || leader.id === pid) return true;
    // 代表者がまだ一度もスマホでログインしていない（当日来られない・スマホが無い・リハーサルでダミーの代表者）ときは、
    // チームの大人が代わりに操作できる（チームが答えられないままになるのを防ぐ）。代表者がログインしたら代表者だけに戻る
    return !this.realJoined(leader.id) && !this.online.get(leader.id) && p.role !== 'child' && p.competing !== false;
  }
  // チームの回答代表者。削除された人・別のチームに移った人・子供・競技対象外の人は代表者にしない
  // （その場合は「代表者なし」＝チームの全員が回答できる。チームが誰も回答できなくなるのを防ぐ）
  teamLeader(teamId) {
    const t = this.team(teamId);
    if (!t || !t.leaderId) return null;
    const p = this.participant(t.leaderId);
    if (!p || p.teamId !== t.id || p.role === 'child' || p.competing === false) return null;
    return p;
  }
  joined(pid) { return !!this.L.logins[pid]; }
  // ログインの集まり具合（スマホを使う人だけ数える）。last＝最後にログインした時刻、
  // showEnd＝会場画面の「参戦！」演出（1人 4.6秒。4人より多く並ぶと 0.6倍の速さ）が全部終わる見込みの時刻
  lobbyJoin() {
    const L = this.L;
    const need = this.c.participants.filter((p) => this.usesPhone(p));
    const ins = need.filter((p) => L.logins[p.id]);
    const at = ins.map((p) => Number(L.logins[p.id].firstAt) || 0);
    const last = at.length ? Math.max(...at) : 0;
    // この場面に入ってからのログインだけ（それより前の演出はもう終わっている）
    const q = Object.values(L.logins || {}).map((x) => Number(x.firstAt) || 0).filter((t) => t >= (L.sceneStartedAt || 0)).sort((a, b) => a - b);
    let end = 0;
    q.forEach((t, j) => {
      const start = Math.max(t, end);
      let waiting = 0;
      for (let k = j + 1; k < q.length && q[k] <= start; k++) waiting++;
      end = start + 4600 * (waiting > 3 ? 0.6 : 1) + 150;
    });
    return { total: need.length, joined: ins.length, all: need.length > 0 && ins.length === need.length, last, showEnd: Math.max(end, last) };
  }
  // 「本番スタート」を待つロビー（開始前の待機）。本番が始まったあとのロビー（ログイン待機）は、全員そろったら自動で次へ
  startGate(s = this.scene()) {
    if (!s || s.type !== 'lobby') return false;
    return !!s.standby || this.L.sceneIndex === 0 || !this.L.eventStartedAt;
  }
  // 本物のスマホでログインしたことがある（リハーサルのダミーのログインは数えない）
  realJoined(pid) { const r = this.L.logins[pid]; return !!(r && !r.bot); }

  // ---------------------------------------------------------
  // 通知・演出
  // ---------------------------------------------------------
  fx(type, data = {}) {
    const prev = this.L.fx ? this.L.fx.id : 0;
    this.L.fx = { id: prev + 1, type, data, at: now() };
    // 同じ同期タイミングで複数の演出が起きても取りこぼさないよう直近分を保持
    this.L.fxList = (this.L.fxList || []).concat(this.L.fx).slice(-30);
  }
  notify({ to = 'all', text, characterId = '', onScreen = false, kind = 'info' }) {
    if (!text) return;
    this.L.notifications.push({ id: newId('n'), at: now(), to, text, characterId, onScreen: !!onScreen, kind });
    if (this.L.notifications.length > 400) this.L.notifications.splice(0, this.L.notifications.length - 400);
  }
  unlockEvidence(ids, { announce = true } = {}) {
    const added = [];
    for (const id of ids || []) {
      if (!this.c.evidence.find((e) => e.id === id)) continue;
      if (!this.L.evidenceUnlocked.includes(id)) { this.L.evidenceUnlocked.push(id); added.push(id); }
    }
    if (added.length && announce) {
      const titles = added.map((id) => { const e = this.c.evidence.find((x) => x.id === id); return `${id} ${e ? e.title : ''}`; });
      this.notify({ to: 'all', text: `捜査資料を入手：${titles.join(' ／ ')}`, kind: 'evidence' });
      this.fx('evidence', { ids: added });
    }
    return added;
  }

  // ---------------------------------------------------------
  // タイマー
  // ---------------------------------------------------------
  startTimer(sec, action, { countdown = 0 } = {}) {
    this.clearTimer();
    if (!sec || sec <= 0) return;
    sec /= this.speed();
    countdown /= this.speed();
    const startsAt = now() + countdown * 1000;
    // lead：スタートまでの秒数（会場画面のカウントダウンの出し方に使う）
    this.L.timer = { startsAt, endsAt: startsAt + sec * 1000, duration: sec, lead: countdown, action, paused: false, remaining: null, startsIn: null };
    if (this.L.paused) this.pauseTimer();
    this.armTimer();
  }
  clearTimer() {
    if (this._timeout) clearTimeout(this._timeout);
    this._timeout = null;
    if (this._startTick) clearTimeout(this._startTick);
    this._startTick = null;
    this.L.timer = null;
  }
  armTimer() {
    if (this._timeout) clearTimeout(this._timeout);
    this._timeout = null;
    if (this._startTick) clearTimeout(this._startTick);
    this._startTick = null;
    const t = this.L.timer;
    if (!t || t.paused) return;
    const ms = Math.max(0, t.endsAt - now());
    this._timeout = setTimeout(() => this.onTimerExpire(), ms + 150);
    // スタートの瞬間にもう一度送る（スタート前は問題を伏せているゲームがあるため）
    const toStart = t.startsAt - 300 - now();
    if (toStart > 0) this._startTick = setTimeout(() => { this._startTick = null; this.changed(); }, toStart + 30);
  }
  // カウントダウン（スタート前）が終わったか。タイマーのないゲームは始まっている
  playStarted() {
    const t = this.L.timer;
    if (!t) return true;
    if (t.paused) return !((t.startsIn || 0) > 300);
    return now() >= t.startsAt - 300;
  }
  pauseTimer() {
    const t = this.L.timer;
    if (!t || t.paused) return;
    t.paused = true;
    t.remaining = Math.max(0, t.endsAt - now());
    t.startsIn = Math.max(0, t.startsAt - now());
    if (this._timeout) clearTimeout(this._timeout);
    this._timeout = null;
    if (this._startTick) clearTimeout(this._startTick);
    this._startTick = null;
  }
  resumeTimer() {
    const t = this.L.timer;
    if (!t || !t.paused) return;
    t.paused = false;
    t.startsAt = now() + (t.startsIn || 0);
    t.endsAt = now() + (t.remaining || 0);
    t.remaining = null;
    t.startsIn = null;
    this.armTimer();
  }
  extendTimer(sec) {
    const t = this.L.timer;
    if (!t) return false;
    sec /= this.speed();
    if (t.paused) t.remaining = Math.max(0, (t.remaining || 0) + sec * 1000);
    else t.endsAt = Math.max(now(), t.endsAt + sec * 1000);
    t.duration = Math.max(1, t.duration + sec);
    this.armTimer();
    return true;
  }
  onTimerExpire() {
    const t = this.L.timer;
    if (!t || t.paused) return;
    if (now() < t.endsAt - 50) { this.armTimer(); return; }
    const action = t.action;
    this.clearTimer();
    const g = this.currentGame();
    const auto = !!(g && g.autoAdvance);
    if (action === 'closeQuestion') { this.closeQuestion(); if (auto) return this.advanceAuto(); }
    else if (action === 'closePlay') this.closePlay();
    else if (action === 'memoryEnd') return this.endMemory();
    else if (action === 'reviewEnd') return this.afterReview();
    this.fx('sfx', { name: 'timeup' });
    this.changed();
  }
  timerOpen() {
    const t = this.L.timer;
    if (this.L.paused) return false;
    if (!t) return true; // 制限時間なし
    if (t.paused) return false;
    const n = now();
    return n >= t.startsAt - 300 && n <= t.endsAt + 800;
  }

  // ---------------------------------------------------------
  // シーンの自動進行（「○秒後に自動で次へ」）。一時停止中は止まり、再起動後も続きから
  // ---------------------------------------------------------
  armSceneAuto() {
    if (this._sceneTimeout) clearTimeout(this._sceneTimeout);
    this._sceneTimeout = null;
    const a = this.L.sceneAuto;
    if (!a || a.paused) return;
    this._sceneTimeout = setTimeout(() => this.onSceneAuto(), Math.max(0, a.at - now()) + 100);
  }
  onSceneAuto() {
    const a = this.L.sceneAuto;
    if (!a || a.paused || this.L.paused) return;
    if (now() < a.at - 50) { this.armSceneAuto(); return; }
    this.L.sceneAuto = null;
    const s = this.scene();
    if (!s || s.id !== a.sceneId || this.L.sceneIndex >= this.c.scenes.length - 1) { this.changed(); return; }
    // 「この場面の前で自動進行を止める」場面（最終ランキング）には、「○秒後に自動で次へ」でも進まない
    const next = this.scene(this.L.sceneIndex + 1);
    if (next && next.manualStart) { this.changed(); return; }
    this.gotoScene(this.L.sceneIndex + 1);
  }
  pauseSceneAuto() {
    const a = this.L.sceneAuto;
    if (!a || a.paused) return;
    a.paused = true;
    a.remaining = Math.max(0, a.at - now());
    this.armSceneAuto();
  }
  resumeSceneAuto() {
    const a = this.L.sceneAuto;
    if (!a || !a.paused) return;
    a.paused = false;
    a.at = now() + (a.remaining || 0);
    a.remaining = null;
    this.armSceneAuto();
  }
  cancelSceneAuto() {
    this.L.sceneAuto = null;
    this.armSceneAuto();
  }

  // ---------------------------------------------------------
  // 自動進行（運営が押さなくても「次へ」を自動で押す）
  //  ・設定 meta.autoPilot（既定 ON）。止めると今までどおり運営が「次へ」を押して進める
  //  ・動画は終わったら次へ。ゲームはタイマー → 締切 → 正解発表 → 結果発表 → 次の場面へ
  //  ・ゲームの手順（説明 45秒 など）があればその秒数、なければ meta.auto の秒数
  //  ・ログイン待機（最初の場面）だけは運営が「次へ」を押してスタートする
  //  ・一時停止中は止まり、再開すると残りの秒数から。サーバーを再起動しても続きから
  // ---------------------------------------------------------
  // リハーサルの早送り倍率。本番（リハーサルでないとき）は必ず 1
  speed() {
    const r = this.L.rehearsal;
    return r && r.on ? Math.min(60, Math.max(1, Number(r.speed) || 1)) : 1;
  }

  autoCfg() {
    const m = this.c.meta || {};
    const a = m.auto || {};
    const n = (v, d) => (v === '' || v === null || v === undefined || !Number.isFinite(Number(v)) || Number(v) < 0 ? d : Number(v));
    return {
      on: m.autoPilot !== false,
      intro: n(a.introSec, 30), // ルール説明（ゲームに手順の秒数がないとき）
      gap: n(a.gapSec, 3), // 締切 → 正解発表 などの間
      reveal: n(a.revealSec, 8), // 正解発表を見せる時間（1問ごと）
      result: n(a.resultSec, 20), // 結果発表（ゲームに手順の秒数がないとき）
      rankStep: n(a.rankStepSec, 3), // ランキングを1人ずつ公開する間隔
      noTimer: n(a.noTimerSec, 60), // 制限時間のない問題・プレイの上限
    };
  }

  // 今の手順（ゲームの steps）の番号。会場画面の手順表示と同じ決め方
  autoStepIndex(g) {
    const L = this.L;
    const st = Array.isArray(g && g.steps) ? g.steps : [];
    const mid = !['intro', 'result'].includes(L.phase);
    return st.findIndex((x) => (Array.isArray(x.phases) && x.phases.includes(L.phase))
      || (x.q !== undefined && mid && L.qIndex === x.q)
      || (x.set !== undefined && mid && this.hasSets(g) && (L.memorySet || 0) === x.set));
  }

  // 次に自動で「次へ」を押す時刻。null＝自動では押さない（最後の場面・自動進行 OFF）
  // at が null のときは wait の理由（タイマー・動画・運営のスタート待ち）で待つ
  autoPlan() {
    const cfg = this.autoCfg();
    if (!cfg.on) return null;
    const L = this.L;
    const s = this.scene();
    if (!s) return null;
    const na = this.nextAction();
    if (!na) return null;
    const g = s.type === 'game' ? this.game(s.gameId) : null;
    const v = L.video || {};
    const T = now();
    const sp = this.speed();
    const sec = (x) => ((Number(x) || 0) * 1000) / sp;
    const lj = s.type === 'lobby' && !this.startGate(s) ? this.lobbyJoin() : null;
    const key = [L.sceneIndex, s.id, L.phase, L.qIndex, L.revealIndex, L.lineIndex, L.rankReveal, L.memorySet || 0,
      v.cmdId || 0, v.state || '', v.duration ? 1 : 0, L.timer ? 1 : 0, L.sceneAuto ? 1 : 0, L.revealHold ? 1 : 0,
      lj ? `${lj.joined}/${lj.total}` : ''].join('|');
    const wait = (why, label) => ({ key, at: null, wait: why, label });
    const go = (at, minMs = 1500) => ({ key, at: Math.max(at, T + Math.max(300, minMs / sp)), wait: '', label: na.label });

    if (L.sceneAuto) return wait('scene', '「○秒後に自動で次へ」の設定で進みます');
    if (L.timer) return wait('timer', 'タイマーが終わると自動で進みます');
    if (s.type === 'lobby' && !lj) return wait('manual', '運営が「本番スタート」を押すと始まります');
    // ログイン待機：全員ログインしたら、最後の人の参戦演出（1人 約4.7秒）が終わるのを待って次へ。そろわなくても場面の長さで次へ
    if (lj) {
      if (lj.all) {
        // 最後の人の「参戦！」演出が終わってから（並んでいる演出も待つ。最長 45 秒）
        const show = Math.min(45000, Math.max(4750, lj.showEnd - lj.last) + 1200);
        return { key, at: Math.max(lj.last + show / sp, L.sceneStartedAt + 4000 / sp, T + 300), wait: '', label: na.label, note: `全員ログイン（${lj.joined}人）！ 参戦演出のあと次へ進みます` };
      }
      const note = `ログイン ${lj.joined} / ${lj.total} 人。全員そろったら、すぐ次へ進みます`;
      if (Number(s.duration) > 0) return { key, at: Math.max(L.sceneStartedAt + sec(s.duration), T + 3000 / sp), wait: '', label: na.label, note };
      return { key, at: null, wait: 'lobby', label: note };
    }
    // 「この場面の前で止める」場面（最終ランキングなど）：運営がスタートするまで待つ
    const nextS = this.scene(L.sceneIndex + 1);
    // 動画の途中でも、予備のタイマーで次の場面へ進むことはない（動画が終わったらそのまま待つ）
    if (na.id === 'scene' && nextS && nextS.manualStart) return wait('manual', `「${nextS.title}」は運営がスタートします`);
    // 動画：終わったら次へ（会場画面が開いていないときのために、長さ＋20秒で次へ進める）
    const videoScene = s.type === 'story' || (g && L.phase === 'intro');
    if (videoScene && v.file && v.state === 'paused') return wait('video', '動画が一時停止中です');
    if (videoScene && v.file && v.state === 'playing') {
      const len = sec(Number(v.duration) || Number(s.duration) || 60);
      const base = v.cmd === 'resume' ? T : (v.playAt || L.sceneStartedAt);
      return { key, at: Math.max(base + len + 20000 / sp, T + 5000 / sp), wait: 'video', label: na.label };
    }
    const sceneEnd = L.sceneStartedAt + sec(s.duration);

    if (g) {
      const st = Array.isArray(g.steps) ? g.steps : [];
      const step = st[this.autoStepIndex(g)];
      const stepEnd = step ? (L.stepAt || T) + sec(step.sec) : 0;
      switch (L.phase) {
        case 'intro': return go(step ? stepEnd : L.phaseAt + sec(cfg.intro));
        case 'memory':
        case 'question':
        case 'play': return go(L.phaseAt + sec(cfg.noTimer)); // 制限時間なし
        case 'closed':
        case 'review': return go(T + sec(cfg.gap), 1000);
        case 'reveal': {
          if (L.revealHold) return wait('reveal', 'ドラムロールのあと正解を出します');
          // 事業部ごとの間違い探し：会場に答えの絵（正解の場所と各チームの丸）を出す時間。「答え」の手順の秒数から結果の 12 秒を引いた長さ
          const solView = this.isDivisional(g) && g.mode === 'sheet' && g.scope === 'team' && this.questionsOf(g).some((q) => q.type === 'tap');
          if (solView && step && Array.isArray(step.phases) && step.phases.includes('reveal') && step.phases.includes('result')) {
            return go(Math.max(T + sec(cfg.reveal), stepEnd - sec(12)));
          }
          // ゲームごとの「正解発表を見せる時間」（FINAL MISSION は解説を読む時間を長めに）
          return go(T + sec(Number(g.revealSec) > 0 ? Number(g.revealSec) : cfg.reveal));
        }
        case 'result':
          if (step && Array.isArray(step.phases) && step.phases.includes('result')) return go(Math.max(stepEnd, L.phaseAt + 6000 / sp));
          return go(L.phaseAt + sec(cfg.result));
        default: return go(T + sec(cfg.gap));
      }
    }
    if (s.type === 'story') {
      if (v.file && v.state === 'ended') return go(T + 1500 / sp);
      const lines = s.lines || [];
      // 字幕だけの場面：場面の長さを字幕の数で割って1行ずつ
      if (lines.length && s.effect !== 'boot') return go(T + Math.max(4000 / sp, sec(s.duration) / lines.length));
      return go(sceneEnd);
    }
    if (s.type === 'ranking' && na.id === 'rank') return go(T + sec(cfg.rankStep), 800);
    // VS演出・証拠ファイル・ランキング・表彰など：場面の長さだけ見せる
    return go(sceneEnd, 6000);
  }

  armAuto() {
    if (this._autoTimeout) clearTimeout(this._autoTimeout);
    this._autoTimeout = null;
    const L = this.L;
    // 手順が変わった時刻（説明 45秒・答え 45秒 などを手順の始まりから数える）
    const g = this.currentGame();
    const sk = `${L.sceneIndex}:${g ? this.autoStepIndex(g) : -1}`;
    if (L.autoStepKey !== sk) { L.autoStepKey = sk; L.stepAt = now(); }
    const plan = this.autoPlan();
    if (!plan) { L.auto = null; return; }
    let a = L.auto;
    if (!a || a.key !== plan.key) a = L.auto = { ...plan, paused: false, remaining: null };
    else { a.label = plan.label; a.wait = plan.wait; a.note = plan.note; }
    if (a.at == null) return;
    if (L.paused) {
      if (!a.paused) { a.paused = true; a.remaining = Math.max(0, a.at - now()); }
      return;
    }
    if (a.paused) { a.paused = false; a.at = now() + (a.remaining || 0); a.remaining = null; }
    this._autoTimeout = setTimeout(() => this.onAuto(), Math.max(0, a.at - now()) + 50);
  }

  onAuto() {
    this._autoTimeout = null;
    const a = this.L.auto;
    if (!a || a.at == null || a.paused || this.L.paused) return;
    if (now() < a.at - 50) { this.armAuto(); return; }
    const plan = this.autoPlan();
    this.L.auto = null;
    if (!plan || plan.key !== a.key) { this.changed(); return; }
    if (!this.next()) this.changed();
  }

  setAutoPilot(on) {
    this.c.meta.autoPilot = !!on;
    this.L.auto = null;
    this.contentChanged();
  }

  // ---------------------------------------------------------
  // シーン遷移
  // ---------------------------------------------------------
  gotoScene(index) {
    const L = this.L;
    const scenes = this.c.scenes;
    if (!scenes.length) return;
    const i = Math.max(0, Math.min(scenes.length - 1, index));
    const prev = this.scene();
    if (prev && L.sceneLog[prev.id]) L.sceneLog[prev.id].endedAt = now();
    if (prev && prev.type === 'game' && i !== L.sceneIndex) this.scoreSecret(this.game(prev.gameId));
    L.sceneIndex = i;
    L.sceneStartedAt = now();
    if (!L.eventStartedAt && i > 0) L.eventStartedAt = now();
    // リハーサル（等倍）：「本番スタート」を押した時刻を定刻とみなして、押し・巻きを表示する
    if (L.rehearsal && L.rehearsal.on && prev && prev.type === 'lobby' && i === 1 && this.speed() === 1) {
      const row = schedule.plan(this.c.meta, scenes).rows[i];
      if (row) L.scheduleBase = now() - row.start * 1000;
    }
    const s = this.scene();
    L.sceneLog[s.id] = { startedAt: now(), endedAt: null };
    this.clearTimer();
    L.qIndex = -1;
    L.revealIndex = -1;
    L.memorySet = 0;
    L.lineIndex = 0;
    L.rankReveal = 0;
    L.phaseAt = now();

    if (s.type === 'game') {
      const g = this.game(s.gameId);
      L.phase = 'intro';
      if (g) {
        const gs = this.gstate(g.id);
        if (!gs.drawn && g.mode !== 'rush' && !this.hasSets(g)) {
          if (g.draw > 0) gs.drawn = shuffle(this.activeQuestions(g).map((q) => q.id)).slice(0, g.draw);
          else if (g.shuffle) gs.drawn = shuffle(this.activeQuestions(g).map((q) => q.id));
        }
        // 既に結果まで進んだゲームに戻った場合は結果表示から
        if (gs.finishedAt) L.phase = 'result';
      }
    } else {
      L.phase = 'idle';
    }

    // 動画
    const video = this.sceneVideo(s);
    L.video = { cmd: video ? 'play' : 'stop', cmdId: (L.video.cmdId || 0) + 1, state: video ? 'playing' : 'idle', file: video || '', playAt: now() };

    // BGM
    const bgm = s.bgm || '';
    if (bgm === 'none') L.bgm = { ...L.bgm, file: '', next: '', startedFor: '', cmdId: L.bgm.cmdId + 1 };
    else if (bgm) L.bgm = { ...L.bgm, file: bgm, next: '', startedFor: '', cmdId: L.bgm.cmdId + 1 };
    else L.bgm = { ...L.bgm, startedFor: '' };
    this.phaseBgm();

    if (Array.isArray(s.unlockEvidence) && s.unlockEvidence.length) this.unlockEvidence(s.unlockEvidence);

    // ○秒後に自動で次へ（ゲーム以外のシーン）
    const autoSec = Number(s.autoNextSec) || 0;
    L.sceneAuto = s.type !== 'game' && autoSec > 0 && i < scenes.length - 1
      ? { sceneId: s.id, sec: autoSec, at: now() + (autoSec * 1000) / this.speed(), paused: false, remaining: null } : null;
    if (L.sceneAuto && L.paused) this.pauseSceneAuto();
    this.armSceneAuto();
    this.changed();
  }

  // 背景画像：シーン → ゲーム → 全体 の順で優先
  backgroundFile() {
    const s = this.scene();
    const g = this.currentGame();
    return (s && s.bgImage) || (g && g.bgImage) || this.c.design.bgImage || '';
  }
  // 背景動画（会場画面。音なし・くり返し。上にタイマーや進み具合を重ねる）：シーン → ゲーム。
  // ゲームの「いつ流すか」が 'play'（既定）なら、ルール説明と結果発表の間は流さない
  backgroundVideo() {
    const s = this.scene();
    if (!s) return null;
    if (s.bgVideo) return { file: s.bgVideo, opacity: s.bgVideoOpacity };
    const g = this.currentGame();
    if (s.type !== 'game' || !g || !g.bgVideo) return null;
    if ((g.bgVideoWhen || 'play') === 'play' && ['idle', 'intro', 'result'].includes(this.L.phase)) return null;
    return { file: g.bgVideo, opacity: g.bgVideoOpacity };
  }
  // 応援スタンプ（スマホ → 会場画面）を受け付ける場面：ロビー・部隊紹介・証拠・ランキング・表彰・休憩・エンディング、
  // ゲームのルール説明と結果発表。回答中・ストーリー動画の間は受け付けない（設定の「応援スタンプ」で OFF にできる）
  cheerAllowed() {
    if (this.c.meta.cheers === false) return false;
    const s = this.scene();
    if (!s) return false;
    if (['lobby', 'vs', 'evidence', 'ranking', 'awards', 'break', 'ending'].includes(s.type)) return true;
    return s.type === 'game' && ['intro', 'result'].includes(this.L.phase);
  }
  // スマホの背景動画（ゲームの phoneBgVideo）：説明〜回答中だけ。説明の間に読み込んでおく
  phoneBackgroundView() {
    const s = this.scene();
    const g = this.currentGame();
    if (!s || s.type !== 'game' || !g || !g.phoneBgVideo) return null;
    if (!['intro', 'play', 'question', 'memory', 'closed'].includes(this.L.phase)) return null;
    const url = this.resolveMedia(g.phoneBgVideo).url;
    return url ? { url } : null;
  }
  backgroundVideoView() {
    const b = this.backgroundVideo();
    const url = b ? this.resolveMedia(b.file).url : '';
    if (!url) return null;
    const op = Number(b.opacity);
    return { url, opacity: Number.isFinite(op) && op > 0 ? Math.min(1, Math.max(0.1, op)) : 0.75 };
  }
  // 効果音の差し替え：ゲームごとの設定 → 全体の設定。ファイルが置いてあるものだけ
  soundMap() {
    const g = this.currentGame();
    const merged = { ...((this.c.design && this.c.design.sounds) || {}), ...((g && g.sounds) || {}) };
    const out = {};
    for (const [name, file] of Object.entries(merged)) {
      if (!file) continue;
      const url = this.resolveMedia(file).url;
      if (url) out[name] = url;
    }
    return out;
  }

  sceneVideo(s) {
    if (!s) return '';
    let file = s.video || '';
    if (s.type === 'game' && L_introVideo(this, s)) file = L_introVideo(this, s);
    if (!file) return '';
    return this.mediaExists(file) ? file : '';
  }

  // 「次へ」ボタンが何をするか
  nextAction() {
    const L = this.L;
    const s = this.scene();
    if (!s) return null;
    const nextScene = this.scene(L.sceneIndex + 1);
    let toScene = nextScene ? { id: 'scene', label: `次のシーンへ ▶ ${nextScene.title}` } : null;
    if (toScene && this.startGate(s)) toScene = { id: 'scene', label: '本番スタート', start: true };
    else if (toScene && nextScene.manualStart) toScene = { id: 'scene', label: `「${nextScene.title}」をはじめる`, start: true };
    if (s.type === 'game') {
      const g = this.game(s.gameId);
      if (!g) return toScene;
      const qs = this.questionsOf(g);
      if (this.hasSets(g)) {
        const sets = this.activeSets(g);
        const si = L.memorySet || 0;
        switch (L.phase) {
          case 'intro': return { id: 'memory', label: `SET 1/${sets.length} 記憶タイム開始` };
          case 'memory': return { id: 'endMemory', label: '記憶タイム終了 ▶ 問題へ' };
          case 'question':
          case 'closed': return { id: 'advance', label: '締切 ▶ 次の問題へ' };
          case 'review':
            if (si < sets.length - 1) return { id: 'nextSet', label: `SET ${si + 2}/${sets.length} 記憶タイムへ` };
            return { id: 'result', label: '結果発表' };
          case 'result':
          default: return toScene;
        }
      }
      const divSheet = g.mode === 'sheet' && this.isDivisional(g);
      switch (L.phase) {
        case 'intro':
          if (g.memory && g.mode === 'host') return { id: 'memory', label: '図鑑を表示（記憶タイム開始）' };
          if (g.mode === 'host') return { id: 'question', label: '第1問スタート' };
          return { id: 'play', label: 'ゲームスタート（カウントダウン）' };
        case 'memory': return { id: 'question', label: '記憶タイム終了 ▶ 第1問' };
        case 'question':
        case 'play': return { id: 'close', label: '回答締切' };
        case 'closed':
          if (g.mode === 'rush') return { id: 'result', label: '結果発表' };
          if (g.mode === 'hunt') return { id: 'result', label: g.secretAnswer ? '集計（答えは次の映像で発表）' : '結果発表' };
          if (g.secretAnswer) return { id: 'result', label: '集計（答えは次の映像で発表）' };
          if (divSheet) return { id: 'revealAll', label: '正解発表（全事業部）' };
          if (g.mode === 'sheet') return { id: 'reveal', label: `Q1 正解発表` };
          return { id: 'reveal', label: '正解発表' };
        case 'reveal':
          if (divSheet) return { id: 'result', label: '結果発表' };
          if (g.mode === 'sheet') {
            if (L.revealIndex < qs.length - 1) return { id: 'reveal', label: `Q${L.revealIndex + 2} 正解発表` };
            return { id: 'result', label: '結果発表' };
          }
          if (L.qIndex < qs.length - 1) return { id: 'nextQuestion', label: `第${L.qIndex + 2}問へ` };
          return { id: 'result', label: '結果発表' };
        case 'result':
        default: return toScene;
      }
    }
    if (s.type === 'story') {
      const hasVideo = !!this.sceneVideo(s);
      const lines = s.lines || [];
      if (!hasVideo && s.effect !== 'boot' && lines.length && L.lineIndex < lines.length - 1) {
        return { id: 'line', label: `次の字幕（${L.lineIndex + 2}/${lines.length}）` };
      }
    }
    if (s.type === 'ranking' && s.stepReveal) {
      const n = this.rankingList(s, this.scores()).length;
      if (L.rankReveal < n) return { id: 'rank', label: `ランキング公開（${L.rankReveal + 1}/${n}）` };
    }
    return toScene;
  }

  doAction(id) {
    const L = this.L;
    const g = this.currentGame();
    switch (id) {
      case 'scene': return this.gotoScene(L.sceneIndex + 1);
      case 'memory': return this.startMemory(0);
      case 'endMemory': return this.endMemory();
      case 'advance': if (L.phase === 'question') this.closeQuestion(true); return this.advanceAuto();
      case 'nextSet': return this.startMemory((L.memorySet || 0) + 1);
      case 'revealAll': return this.revealAll();
      case 'question': return this.startQuestion(0);
      case 'nextQuestion': return this.startQuestion(L.qIndex + 1);
      case 'play': return this.startPlay();
      case 'close': return g && g.mode === 'host' ? this.closeQuestion(true) : this.closePlay(true);
      case 'reveal': return g && g.mode === 'sheet' ? this.revealStep() : this.revealQuestion();
      case 'result': return this.showResult();
      case 'line': L.lineIndex += 1; return this.changed();
      case 'rank': L.rankReveal += 1; this.fx('sfx', { name: 'reveal' }); return this.changed();
      default: return null;
    }
  }

  next() {
    const a = this.nextAction();
    if (a) this.doAction(a.id);
    return a;
  }

  setPhase(p) {
    if (this.L.revealHold && p !== 'reveal') this.endRevealHold(true, false);
    this.L.phase = p;
    this.L.phaseAt = now();
    this.phaseBgm();
  }

  // ゲームの BGM はゲーム中だけ流す：ルール説明（intro）の間は止め、ゲームが始まったら流す。
  // 「スタート時のBGM」（startBgm）があれば、始まりに1回だけ流してから進行表の BGM に切り替える（切り替えは会場画面）。
  // 一度流し始めたら、その場面のあいだは運営が手で変えた曲も含めてそのまま。
  phaseBgm() {
    const s = this.scene();
    if (!s || s.type !== 'game') return;
    const g = this.game(s.gameId);
    const L = this.L;
    const main = s.bgm && s.bgm !== 'none' ? s.bgm : '';
    const start = g && g.startBgm && g.startBgm !== 'none' ? g.startBgm : '';
    if (!main && !start) return; // 空欄（前のBGMを継続）・停止（none）の場面は今までどおり
    // at：流し始めた時刻（会場画面を開き直したとき、スタート時のBGMがもう終わっていれば次の曲から流すため）
    const set = (file, next, startedFor) => { L.bgm = { ...L.bgm, file, next, startedFor, at: now(), cmdId: L.bgm.cmdId + 1 }; };
    if (L.phase === 'intro') {
      if (L.bgm.file || L.bgm.next || L.bgm.startedFor) set('', '', '');
      return;
    }
    if (L.bgm.startedFor === s.id) return;
    const active = ['memory', 'question', 'play'].includes(L.phase);
    if (start && active) set(start, main, s.id);
    else set(main, '', s.id);
  }

  // 答えを伏せたゲーム（犯人の特定）：回答があった問題をまとめて採点する（場面を進めたとき・運営の再採点）
  scoreSecret(g) {
    if (!g || !g.secretAnswer) return;
    const gs = this.gstate(g.id);
    let any = false;
    for (const q of this.questionsOf(g)) if (gs.answers[q.id] && Object.keys(gs.answers[q.id]).length) { this.scoreQuestion(g, q); any = true; }
    if (g.mode === 'hunt') this.awardHuntBonus(g);
    if (any) this.recomputeCaptures();
  }

  // ---------------------------------------------------------
  // ゲーム進行
  // ---------------------------------------------------------
  startMemory(setIdx = 0) {
    const g = this.currentGame();
    if (!g || !g.memory) return this.startQuestion(0);
    this.gstate(g.id).startedAt = this.gstate(g.id).startedAt || now();
    if (this.hasSets(g)) {
      const n = this.activeSets(g).length;
      if (setIdx >= n) return this.showResult();
      this.L.memorySet = Math.max(0, setIdx);
    }
    this.setPhase('memory');
    const st = this.hasSets(g) ? this.activeSets(g)[this.L.memorySet || 0] : null;
    this.startTimer(st ? this.setDuration(g, st) : (Number(g.memory.duration) || 30), 'memoryEnd', { countdown: 3 });
    this.fx('sfx', { name: 'start' });
    this.changed();
  }

  endMemory() {
    const g = this.currentGame();
    if (!g) return;
    this.clearTimer();
    if (this.hasSets(g)) {
      const i = this.firstQuestionOfSet(g, this.L.memorySet || 0);
      return i >= 0 ? this.startQuestion(i) : this.startReview();
    }
    return this.startQuestion(0);
  }

  // 自動進行（記憶セットのゲーム）：締切 → 採点 → 同じセットの次の問題へ。セットの最後なら答え合わせへ。
  advanceAuto() {
    const g = this.currentGame();
    if (!g) return;
    const qs = this.questionsOf(g);
    const q = qs[this.L.qIndex];
    if (q) this.scoreQuestion(g, q);
    const next = qs[this.L.qIndex + 1];
    if (next && q && next.set === q.set) return this.startQuestion(this.L.qIndex + 1);
    return this.startReview();
  }

  startReview() {
    const g = this.currentGame();
    if (!g) return;
    this.clearTimer();
    this.setPhase('review');
    this.recomputeCaptures();
    const st = this.hasSets(g) ? this.activeSets(g)[this.L.memorySet || 0] : null;
    const sec = st ? this.setReviewTime(g, st) : (Number(g.memory && g.memory.reviewTime) || 0);
    if (sec > 0) this.startTimer(sec, 'reviewEnd');
    this.fx('sfx', { name: 'reveal' });
    this.changed();
  }

  // 答え合わせの時間が終わったら次のセットの記憶タイムへ（最後のセットは運営の「結果発表」を待つ）
  afterReview() {
    const g = this.currentGame();
    if (!g || this.L.phase !== 'review') return this.changed();
    const si = this.L.memorySet || 0;
    if (si < this.activeSets(g).length - 1) return this.startMemory(si + 1);
    this.changed();
  }

  startQuestion(i) {
    const g = this.currentGame();
    if (!g) return;
    const qs = this.questionsOf(g);
    if (i >= qs.length) return this.showResult();
    const gs = this.gstate(g.id);
    gs.startedAt = gs.startedAt || now();
    this.L.qIndex = Math.max(0, i);
    this.setPhase('question');
    const q = qs[this.L.qIndex];
    // 早押しボーナスの「何秒で答えたか」のため、問題ごとの出題時刻
    gs.qStartedAt = gs.qStartedAt || {};
    if (q && !gs.qStartedAt[q.id]) gs.qStartedAt[q.id] = now();
    const sec = Number(q.time) || Number(g.questionTime) || 0;
    this.startTimer(sec, 'closeQuestion');
    this.fx('sfx', { name: 'question' });
    this.changed();
  }

  closeQuestion(manual = false) {
    const g = this.currentGame();
    if (!g || this.L.phase !== 'question') return;
    const q = this.currentQuestion();
    if (q && g.scope === 'team') this.autoSubmitDrafts(g, [q]);
    this.clearTimer();
    this.setPhase('closed');
    if (manual) this.fx('sfx', { name: 'close' });
    this.changed();
  }

  revealQuestion() {
    const g = this.currentGame();
    if (!g) return;
    if (this.L.phase === 'question') this.closeQuestion();
    const q = this.currentQuestion();
    if (!q) return;
    this.setPhase('reveal');
    // ドラムロール（drumrollSec 秒）：その間は会場画面もスマホも「締切」のまま。終わったら採点して正解を出す
    const hold = Math.max(0, Number(g.drumrollSec) || 0);
    if (hold > 0 && !g.secretAnswer) {
      this.L.revealHold = { gameId: g.id, qId: q.id, sec: hold, until: now() + (hold * 1000) / this.speed() };
      this.fx('sfx', { name: 'drumroll' });
      this.armRevealHold();
      this.changed();
      return;
    }
    this.scoreQuestion(g, q);
    this.recomputeCaptures();
    this.fx('sfx', { name: 'reveal' });
    this.changed();
  }

  // ドラムロールの終わり（再起動したときも、残りの時間で終わらせる）
  armRevealHold() {
    clearTimeout(this._holdTimeout);
    this._holdTimeout = null;
    const h = this.L.revealHold;
    if (!h) return;
    this._holdTimeout = setTimeout(() => this.endRevealHold(), Math.max(0, (Number(h.until) || 0) - now()));
  }

  endRevealHold(quiet = false, notify = true) {
    clearTimeout(this._holdTimeout);
    this._holdTimeout = null;
    const h = this.L.revealHold;
    if (!h) return;
    this.L.revealHold = null;
    const g = this.game(h.gameId);
    const q = g && this.findQuestion(g, h.qId);
    if (g && q) { this.scoreQuestion(g, q); this.recomputeCaptures(); }
    if (!quiet) this.fx('sfx', { name: 'reveal' });
    if (notify) this.changed();
  }

  // ドラムロール中か（そのゲームの正解発表の直前）
  revealHeld(g) {
    const h = this.L.revealHold;
    return !!(h && this.L.phase === 'reveal' && (!g || h.gameId === g.id));
  }
  // 会場画面・スマホに見せる進み具合（ドラムロール中は「締切」のまま）
  viewPhase() { return this.revealHeld() ? 'closed' : this.L.phase; }

  startPlay() {
    const g = this.currentGame();
    if (!g) return;
    const gs = this.gstate(g.id);
    gs.startedAt = gs.startedAt || now();
    this.setPhase('play');
    // startLead：スタートまでの秒数（MISSION 02 はスタートの曲の「3・2・1・スタート！」に合わせる）。ふつうは 3秒
    const lead = Number(g.startLead) > 0 ? Number(g.startLead) : 3;
    this.startTimer(Number(g.timeLimit) || 0, 'closePlay', { countdown: lead });
    if (g.mode === 'hunt' && this.L.timer && !gs.huntStartAt) { gs.huntStartAt = this.L.timer.startsAt; gs.huntSpeed = this.speed(); }
    // スタートまで長いゲームは、曲の「スタート！」がスタートの合図（効果音は鳴らさない）
    if (lead <= 3) this.fx('sfx', { name: 'start' });
    this.changed();
  }

  closePlay(manual = false) {
    const g = this.currentGame();
    if (!g || this.L.phase !== 'play') return;
    if (g.mode === 'sheet') this.autoSubmitDrafts(g, this.questionsOf(g), true);
    this.clearTimer();
    this.setPhase('closed');
    if (manual) this.fx('sfx', { name: 'close' });
    this.changed();
  }

  revealStep() {
    const g = this.currentGame();
    if (!g) return;
    if (this.L.phase === 'play') this.closePlay();
    const qs = this.questionsOf(g);
    if (this.L.revealIndex >= qs.length - 1) return this.showResult();
    this.L.revealIndex += 1;
    this.setPhase('reveal');
    this.scoreQuestion(g, qs[this.L.revealIndex]);
    this.recomputeCaptures();
    this.fx('sfx', { name: 'reveal' });
    this.changed();
  }

  revealAll() {
    const g = this.currentGame();
    if (!g || g.mode !== 'sheet') return;
    if (this.L.phase === 'play') this.closePlay();
    const qs = this.questionsOf(g);
    for (const q of qs) this.scoreQuestion(g, q);
    this.awardRankBonus(g);
    this.L.revealIndex = qs.length - 1;
    this.setPhase('reveal');
    this.recomputeCaptures();
    this.changed();
  }

  showResult() {
    const g = this.currentGame();
    if (!g) return;
    const L = this.L;
    if (L.phase === 'question') this.closeQuestion();
    if (L.phase === 'play') this.closePlay();
    // 未採点の問題があれば採点（host: 出題済みの問題のみ / sheet: 全問）
    const qs = this.questionsOf(g);
    if (g.mode === 'sheet') qs.forEach((q) => this.scoreQuestion(g, q));
    if (g.mode === 'host' && L.qIndex >= 0 && !g.secretAnswer) qs.slice(0, L.qIndex + 1).forEach((q) => this.scoreQuestion(g, q));
    if (g.mode === 'sheet') { L.revealIndex = qs.length - 1; this.awardRankBonus(g); }
    if (g.mode === 'hunt' && !g.secretAnswer) { const fq = this.huntFinal(g); if (fq) this.scoreQuestion(g, fq); this.awardHuntBonus(g); }
    this.clearTimer();
    this.setPhase('result');
    const gs = this.gstate(g.id);
    gs.finishedAt = gs.finishedAt || now();
    this.recomputeCaptures();
    this.giveStamps(g);
    this.unlockEvidence(g.unlockEvidence || []);
    this.fx('sfx', { name: 'fanfare' });
    this.changed();
  }

  reopen(sec = 30) {
    const g = this.currentGame();
    if (!g || this.L.phase !== 'closed') return false;
    if (g.mode === 'host') { this.setPhase('question'); this.startTimer(sec, 'closeQuestion'); }
    else {
      this.setPhase('play');
      this.startTimer(sec, 'closePlay');
      if (g.mode === 'sheet') {
        // 自動提出分は再オープン時に取り消して編集できるようにする
        const gs = this.gstate(g.id);
        for (const [sid, sub] of Object.entries(gs.submitted)) if (sub.auto) delete gs.submitted[sid];
      }
    }
    this.changed();
    return true;
  }

  resetGame(gid) {
    const g = this.game(gid);
    if (!g) return;
    for (const e of this.L.ledger) if (e.gameId === gid && e.auto && !e.undone) { e.undone = true; e.undoneReason = 'reset'; }
    this.rebuildKeyIndex();
    delete this.L.games[gid];
    for (const pid of Object.keys(this.L.stamps)) this.L.stamps[pid] = (this.L.stamps[pid] || []).filter((x) => x !== gid);
    this.recomputeCaptures({ silent: true });
    const cur = this.currentGame();
    if (cur && cur.id === gid) {
      this.clearTimer();
      this.L.qIndex = -1;
      this.L.revealIndex = -1;
      this.setPhase('intro');
      this.gstate(gid);
      this.L.memorySet = 0;
      if (g.mode !== 'rush' && !this.hasSets(g)) {
        const gs = this.gstate(gid);
        if (g.draw > 0) gs.drawn = shuffle(this.activeQuestions(g).map((q) => q.id)).slice(0, g.draw);
        else if (g.shuffle) gs.drawn = shuffle(this.activeQuestions(g).map((q) => q.id));
      }
    }
    this.changed();
  }

  giveStamps(g) {
    const gs = this.gstate(g.id);
    const pids = new Set();
    for (const qa of Object.values(gs.answers)) {
      for (const [sid, a] of Object.entries(qa)) {
        if (g.scope === 'team') this.teamMembers(sid).forEach((p) => { if (this.joined(p.id)) pids.add(p.id); });
        else pids.add(sid);
        if (a.by && a.by !== 'admin') pids.add(a.by);
      }
    }
    for (const pid of Object.keys(gs.rush)) pids.add(pid);
    for (const pid of pids) {
      this.L.stamps[pid] = this.L.stamps[pid] || [];
      uniqPush(this.L.stamps[pid], g.id);
    }
  }

  // ---------------------------------------------------------
  // 回答
  // ---------------------------------------------------------
  findQuestion(g, qId) { return g ? g.questions.find((q) => q.id === qId) || null : null; }

  cleanValue(q, value) {
    if (q.type === 'tap') {
      const max = Number(q.maxTaps) || ((q.spots || []).length + 3);
      return (Array.isArray(value) ? value : [])
        .filter((p) => p && Number.isFinite(+p.x) && Number.isFinite(+p.y))
        .slice(0, max)
        .map((p) => ({ x: Math.round(Math.max(0, Math.min(100, +p.x)) * 100) / 100, y: Math.round(Math.max(0, Math.min(100, +p.y)) * 100) / 100, ...(p.by ? { by: String(p.by) } : {}), ...(Number.isFinite(+p.at) && p.at ? { at: +p.at } : {}), ...(Number.isInteger(p.s) && p.s >= 0 ? { s: p.s } : {}) }));
    }
    if (q.type === 'text') return String(value == null ? '' : value).slice(0, 200);
    if (q.type === 'grid') {
      const g = this.gameOfQuestion(q);
      const n = this.gridAnswer(g, q).length;
      const names = new Set(this.gridNames(g, q));
      if (!Array.isArray(value) || !n) return null;
      return Array.from({ length: n }, (_, i) => { const v = String(value[i] == null ? '' : value[i]).trim(); return names.has(v) ? v : ''; });
    }
    if (value === null || value === undefined || value === '') return null;
    const n = Number(value);
    if (!Number.isInteger(n) || n < 0 || n >= (q.options || []).length) return null;
    return n;
  }

  // 個人端末からの回答（host モード：1問ずつ確定）
  submitAnswer(pid, { gameId, qId, value }) {
    const g = this.currentGame();
    if (!g || g.id !== gameId) return { error: 'このゲームは進行中ではありません' };
    if (g.mode !== 'host') return { error: '回答方式が違います' };
    if (this.L.phase !== 'question') return { error: '回答受付中ではありません' };
    const q = this.currentQuestion();
    if (!q || q.id !== qId) return { error: '問題が切り替わりました' };
    if (!this.timerOpen()) return { error: '時間切れです' };
    if (this.childSitsOut(g, pid)) return { error: 'このミッションは大人の個人戦です' };
    const sid = this.subjectOf(g, pid);
    if (!sid) return { error: 'チームが未設定です' };
    if (g.scope === 'team' && !this.canSubmitForTeam(pid)) return { error: '回答確定はチーム代表者が行います' };
    const gs = this.gstate(g.id);
    gs.answers[q.id] = gs.answers[q.id] || {};
    // 盤面うめ：締切までは何度でも置き直せる（置くたびに盤面ごと保存）
    if (q.type === 'grid') {
      const gv = this.cleanValue(q, value);
      if (!gv) return { error: '盤面を読み込み直してください' };
      if (!gv.some(Boolean)) delete gs.answers[q.id][sid];
      else gs.answers[q.id][sid] = { value: gv, at: now(), by: pid };
      this.changed();
      return { ok: true };
    }
    if (gs.answers[q.id][sid]) return { error: '回答済みです' };
    const v = this.cleanValue(q, value);
    if (v === null && q.type === 'choice') return { error: '選択してください' };
    if (q.type === 'text' && !String(v || '').trim()) return { error: '答えを入力してください' };
    gs.answers[q.id][sid] = { value: v, at: now(), by: pid };
    this.changed();
    return { ok: true };
  }

  // 下書き（チームで共有・sheet モードの個人回答）
  setDraft(pid, { gameId, qId, value }) {
    const g = this.currentGame();
    if (!g || g.id !== gameId) return { error: 'このゲームは進行中ではありません' };
    const open = (g.mode === 'host' && this.L.phase === 'question') || (g.mode === 'sheet' && this.L.phase === 'play');
    if (!open) return { error: '回答受付中ではありません' };
    const q = g.mode === 'host' ? this.currentQuestion() : this.findQuestion(g, qId);
    if (!q || q.id !== qId) return { error: '問題が見つかりません' };
    if (g.mode === 'sheet' && !this.questionsFor(g, pid).includes(q)) return { error: 'この問題はあなたの事業部の問題ではありません' };
    if (this.childSitsOut(g, pid)) return { error: 'このミッションは大人の個人戦です' };
    if (g.scope === 'team' && !this.canDraft(g, pid)) return { error: '操作はチーム代表者が行います' };
    // みんなで丸を付ける間違い探しは、丸を1つずつ（tapMark）。丸の一覧ごと上書きすると、ほかの人の丸が消えるため
    if (q.type === 'tap' && g.scope === 'team' && g.teamDraft === 'all') return { error: 'ページを読み込み直してください（画面を下に引っぱって更新）' };
    const sid = this.subjectOf(g, pid);
    if (!sid) return { error: 'チームが未設定です' };
    const gs = this.gstate(g.id);
    if (g.mode === 'sheet' && gs.submitted[sid]) return { error: '提出済みです' };
    if (g.mode === 'host' && gs.answers[q.id] && gs.answers[q.id][sid]) return { error: '回答済みです' };
    gs.drafts[q.id] = gs.drafts[q.id] || {};
    gs.drafts[q.id][sid] = { value: this.cleanValue(q, value), at: now(), by: pid };
    this.changed();
    return { ok: true };
  }

  // 間違い探しの丸を1つ付ける（remove: true なら、その位置の丸を1つ消す）。
  // 足す・消すをはっきり分けるので、チームの何人かが同じ違いを同時に押しても、丸が消えることはない
  //  ・付ける：すでに近く（DUP 以内）に丸があれば何もしない（同時に押した2人の丸が重ならないように）
  //  ・消す：スマホで見えている丸をタップしたとき。ほかの人が付けたばかり（1.5秒以内）の丸は消さない
  tapMark(pid, { gameId, qId, x, y, remove = false }) {
    const g = this.currentGame();
    if (!g || g.id !== gameId || g.mode !== 'sheet') return { error: 'このゲームは進行中ではありません' };
    if (this.L.phase !== 'play' || !this.timerOpen()) return { error: '回答受付中ではありません' };
    const q = this.findQuestion(g, qId);
    if (!q || q.type !== 'tap') return { error: '問題が見つかりません' };
    if (!this.questionsFor(g, pid).includes(q)) return { error: 'この問題はあなたの事業部の問題ではありません' };
    if (!this.canDraft(g, pid)) return { error: g.scope === 'team' ? '操作はチーム代表者が行います' : 'このミッションは大人の個人戦です' };
    x = Number(x); y = Number(y);
    if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || x > 100 || y < 0 || y > 100) return { error: '位置が正しくありません' };
    const sid = this.subjectOf(g, pid);
    if (!sid) return { error: 'チームが未設定です' };
    const gs = this.gstate(g.id);
    if (gs.submitted[sid]) return { error: gs.submitted[sid].complete ? '全部見つけました！' : '提出済みです' };
    gs.drafts[q.id] = gs.drafts[q.id] || {};
    const cur = (gs.drafts[q.id][sid] && Array.isArray(gs.drafts[q.id][sid].value)) ? gs.drafts[q.id][sid].value.slice() : [];
    const aspect = Number(q.aspect) || 0.75;
    const dist = (t) => Math.hypot(t.x - x, (t.y - y) * aspect);
    const DUP = 3;
    if (g.tapInstant) return this.tapInstant(g, q, pid, sid, x, y, cur, remove);
    if (remove) {
      let near = -1;
      cur.forEach((t, i) => { if (dist(t) < 6 && (near < 0 || dist(t) < dist(cur[near]))) near = i; });
      if (near < 0) return { ok: true, removed: false, count: cur.length };
      const t = cur[near];
      if (t.by && t.by !== pid && t.at && now() - t.at < 1500) return { ok: true, removed: false, recent: true, count: cur.length };
      cur.splice(near, 1);
    } else {
      if (cur.some((t) => dist(t) < DUP)) return { ok: true, dup: true, count: cur.length };
      const max = Number(q.maxTaps) || ((q.spots || []).length + 3);
      if (cur.length >= max) return { error: `丸は最大 ${max} 個までです（いらない丸をタップすると消せます）` };
      // あてずっぽう防止：丸を1つ付けたら、チーム（個人戦なら本人）の全員が tapCooldownSec 秒のあいだ次の丸を付けられない。
      // 消すのはいつでもできる（消しても待ち時間は戻らない）
      const lock = this.tapLock(g, q, sid);
      if (lock) {
        const wait = Math.max(1, Math.ceil((lock.until - now()) / 1000));
        const who = lock.by && lock.by !== pid ? (this.participant(lock.by) || {}).name : '';
        return { error: `次の丸は あと${wait}秒 で付けられます${who ? `（${who}さんが付けたばかり）` : ''}`, locked: true, lockUntil: lock.until, wait };
      }
      cur.push({ x, y, by: pid, at: now() });
      const cool = Number(g.tapCooldownSec) || 0;
      if (cool > 0) {
        gs.tapLock = gs.tapLock || {};
        gs.tapLock[q.id] = gs.tapLock[q.id] || {};
        gs.tapLock[q.id][sid] = { at: now(), by: pid };
      }
    }
    gs.drafts[q.id][sid] = { value: this.cleanValue(q, cur), at: now(), by: pid };
    this.changed();
    return { ok: true, removed: !!remove, count: cur.length };
  }

  // その場で判定する間違い探し（tapInstant）：押したらすぐ当たり（○）かはずれ（×）。
  //  ・当たり：その違いの場所に ○（チーム全員のスマホに共有）。○ は消せない。待ち時間なし
  //  ・はずれ：押した場所に ×（2.5秒だけ表示）。チームの全員が tapCooldownSec 秒のあいだ押せない（あてずっぽう防止）
  //  ・チームの絵の違いを全部見つけたら、その時刻で自動で提出（順位は 見つけた数 → その数に着いた早さ）
  tapInstant(g, q, pid, sid, x, y, cur, remove) {
    if (remove) return { ok: true, removed: false, count: cur.length };
    const gs = this.gstate(g.id);
    const lock = this.tapLock(g, q, sid);
    if (lock) {
      const wait = Math.max(1, Math.ceil((lock.until - now()) / 1000));
      const who = lock.by && lock.by !== pid ? (this.participant(lock.by) || {}).name : '';
      return { error: `はずれのあとなので、あと${wait}秒 待ってね${who ? `（${who}さんがはずれ）` : ''}`, locked: true, lockUntil: lock.until, wait };
    }
    const spots = q.spots || [];
    const aspect = Number(q.aspect) || 0.75;
    const tol = Number(g.tapTolerance) > 0 ? Number(g.tapTolerance) : 1.6;
    const found = new Set(cur.map((t) => t.s).filter((i) => Number.isInteger(i)));
    const near = spots.map((sp, i) => ({ i, sp, d: Math.hypot(sp.x - x, (sp.y - y) * aspect) }))
      .filter((c) => c.d <= (Number(c.sp.r) || 6) * tol).sort((a, b) => a.d - b.d);
    const hit = near.find((c) => !found.has(c.i));
    if (!hit && near.length) return { ok: true, dup: true, count: found.size, total: spots.length };
    if (!hit) {
      gs.tapMiss = gs.tapMiss || {};
      gs.tapMiss[q.id] = gs.tapMiss[q.id] || {};
      gs.tapMiss[q.id][sid] = [...(gs.tapMiss[q.id][sid] || []).slice(-4), { x, y, by: pid, at: now() }];
      const cool = Number(g.tapCooldownSec) || 0;
      if (cool > 0) {
        gs.tapLock = gs.tapLock || {};
        gs.tapLock[q.id] = gs.tapLock[q.id] || {};
        gs.tapLock[q.id][sid] = { at: now(), by: pid };
      }
      this.changed();
      return { ok: true, miss: true, wait: cool, count: found.size, total: spots.length };
    }
    cur.push({ x: hit.sp.x, y: hit.sp.y, by: pid, at: now(), s: hit.i });
    gs.drafts[q.id][sid] = { value: this.cleanValue(q, cur), at: now(), by: pid };
    // チームの絵の違いを全部見つけた → その時刻で自動提出
    const mine = this.questionsFor(g, pid).filter((x2) => x2.type === 'tap');
    const done = mine.length > 0 && mine.every((x2) => {
      const d = gs.drafts[x2.id] && gs.drafts[x2.id][sid];
      const n = new Set((d && Array.isArray(d.value) ? d.value : []).map((t) => t.s).filter((i) => Number.isInteger(i))).size;
      return n >= (x2.spots || []).length;
    });
    if (done) {
      this.commitDrafts(g, this.questionsOf(g), sid, pid);
      gs.submitted[sid] = { at: now(), by: pid, auto: false, complete: true };
      this.fx('submit', { subject: sid });
      // 全チームが全部見つけたら、時間を待たずに締切（そのあとは自動進行で答えへ）
      const teams = this.c.teams.filter((t) => this.teamMembers(t.id).some((p) => p.competing !== false));
      if (teams.length && teams.every((t) => gs.submitted[t.id] && gs.submitted[t.id].complete)) {
        this.closePlay();
        this.fx('sfx', { name: 'timeup' });
      }
    }
    this.changed();
    return { ok: true, hit: true, count: found.size + 1, total: spots.length, done };
  }
  // その場で判定する間違い探しで、チームが「今の数」に着いた時刻（最後に ○ を見つけた時刻）
  tapReachedAt(g, sid) {
    const gs = this.gstate(g.id);
    let at = 0;
    for (const q of this.questionsOf(g)) {
      if (q.type !== 'tap') continue;
      const a = (gs.answers[q.id] && gs.answers[q.id][sid]) || (gs.drafts[q.id] && gs.drafts[q.id][sid]);
      for (const t of (a && Array.isArray(a.value) ? a.value : [])) if (Number.isInteger(t.s) && Number(t.at) > at) at = Number(t.at);
    }
    return at || Infinity;
  }

  // 間違い探しの「次の丸まで待つ」時間（待ち中なら { until, by }、なければ null）。
  // 最後に丸を付けた時刻から数えるので、運営画面で秒数を変えるとすぐその秒数になる（0 にすると待ちなし）
  tapLock(g, q, sid) {
    const cool = Number(g.tapCooldownSec) || 0;
    if (!(cool > 0)) return null;
    const gs = this.gstate(g.id);
    const lk = gs.tapLock && gs.tapLock[q.id] && gs.tapLock[q.id][sid];
    if (!lk || !lk.at) return null;
    const until = lk.at + (cool * 1000) / this.speed();
    return until > now() ? { until, by: lk.by } : null;
  }

  // sheet モード：全問まとめて提出
  submitSheet(pid, { gameId }) {
    const g = this.currentGame();
    if (!g || g.id !== gameId || g.mode !== 'sheet') return { error: 'このゲームは進行中ではありません' };
    if (this.L.phase !== 'play') return { error: '回答受付中ではありません' };
    if (!this.timerOpen()) return { error: '時間切れです' };
    if (this.childSitsOut(g, pid)) return { error: 'このミッションは大人の個人戦です' };
    const sid = this.subjectOf(g, pid);
    if (!sid) return { error: 'チームが未設定です' };
    if (g.scope === 'team' && !this.canSubmitForTeam(pid)) return { error: '提出はチーム代表者が行います' };
    if (g.tapInstant && this.questionsOf(g).some((q) => q.type === 'tap')) return { error: '全部見つけると自動で終わります（提出はいりません）' };
    const gs = this.gstate(g.id);
    if (gs.submitted[sid]) return { error: '提出済みです' };
    this.commitDrafts(g, this.questionsOf(g), sid, pid);
    gs.submitted[sid] = { at: now(), by: pid, auto: false };
    this.fx('submit', { subject: sid });
    this.changed();
    return { ok: true };
  }

  commitDrafts(g, qs, sid, by) {
    const gs = this.gstate(g.id);
    for (const q of qs) {
      const d = gs.drafts[q.id] && gs.drafts[q.id][sid];
      gs.answers[q.id] = gs.answers[q.id] || {};
      if (gs.answers[q.id][sid] && gs.answers[q.id][sid].by === 'admin') continue;
      if (d) gs.answers[q.id][sid] = { value: d.value, at: now(), by: by || d.by };
    }
  }

  autoSubmitDrafts(g, qs, sheet = false) {
    const gs = this.gstate(g.id);
    const subjects = new Set();
    for (const q of qs) for (const sid of Object.keys(gs.drafts[q.id] || {})) subjects.add(sid);
    for (const sid of subjects) {
      if (sheet) {
        if (gs.submitted[sid]) continue;
        this.commitDrafts(g, qs, sid, null);
        gs.submitted[sid] = { at: now(), by: null, auto: true };
      } else {
        for (const q of qs) {
          gs.answers[q.id] = gs.answers[q.id] || {};
          const d = gs.drafts[q.id] && gs.drafts[q.id][sid];
          if (!gs.answers[q.id][sid] && d && d.value !== null) gs.answers[q.id][sid] = { value: d.value, at: now(), by: d.by, auto: true };
        }
      }
    }
  }

  // rush モード：個人が連続で回答
  rushState(g, pid) {
    const gs = this.gstate(g.id);
    if (!gs.rush[pid]) {
      const ids = this.questionsFor(g, pid).map((q) => q.id);
      gs.rush[pid] = { order: g.shuffle === false ? ids : shuffle(ids), idx: 0, correct: 0, answered: 0, lockUntil: 0, lastCorrectAt: null, history: [], finishedAt: null };
    }
    return gs.rush[pid];
  }

  rushAnswer(pid, { gameId, qId, value }) {
    const g = this.currentGame();
    if (!g || g.id !== gameId || g.mode !== 'rush') return { error: 'このゲームは進行中ではありません' };
    if (this.L.phase !== 'play') return { error: '回答受付中ではありません' };
    if (!this.playStarted()) return { error: 'まだスタート前です（「3・2・1・スタート！」で問題が出ます）' };
    if (!this.timerOpen()) return { error: '時間切れです' };
    const p = this.participant(pid);
    if (!p) return { error: '参加者が見つかりません' };
    if (this.childSitsOut(g, pid)) return { error: 'このミッションは大人の個人戦です' };
    const rs = this.rushState(g, pid);
    if (!rs.order.length) return { error: '事業部が未設定のため問題がありません。運営に伝えてください' };
    if (rs.finishedAt) return { error: '全問回答済みです' };
    const curId = rs.order[rs.idx];
    if (curId !== qId) return { error: '問題が切り替わりました', resync: true };
    if (now() < rs.lockUntil) return { error: 'スピン中！', lockUntil: rs.lockUntil };
    const q = this.findQuestion(g, qId);
    if (!q) { rs.idx += 1; this.changed(); return { error: '問題が見つかりません' }; }
    const v = this.cleanValue(q, value);
    const ev = this.evaluate(g, q, v);
    rs.history.push({ qId, value: v, correct: ev.correct, at: now() });
    rs.answered += 1;
    if (ev.correct) {
      rs.correct += 1;
      rs.lastCorrectAt = now();
      this.recordResult(g, pid, q.id, ev);
      this.award({ kind: 'p', target: pid, amount: ev.score, reason: `${g.title}：正解`, key: `g:${g.id}:r:${pid}:${q.id}`, gameId: g.id, auto: true });
    } else {
      rs.lockUntil = now() + (Number(g.wrongLockMs) || 0) / this.speed();
      this.recordResult(g, pid, q.id, ev);
    }
    rs.idx += 1;
    if (rs.idx >= rs.order.length) rs.finishedAt = now();
    rs.last = { qId, correct: ev.correct, answer: q.answer, value: v, at: now(), score: ev.score };
    this.changed();
    return { ok: true, correct: ev.correct, answer: q.answer, score: ev.score, lockUntil: rs.lockUntil };
  }

  // ---------------------------------------------------------
  // 謎解き捜査（FINAL MISSION・mode 'hunt'）
  //   地図・資料・謎をスマホにばらまく。謎は好きな順にその場で判定（1つ10 COIN）。
  //   チーム戦（scope 'team'）：チームのだれが解いてもよく、解いた謎はチーム全員の ◯ になる。まちがえた人だけ少し待つ。
  //   謎を全部解いたチーム（または残りわずか）は、代表者が黒幕を「告発」できる（チームで1回だけ）。
  //   個人戦（scope 'individual'）：一人ひとりが同じように解いて告発する。
  //   告発の答えは次の映像まで伏せる（secretAnswer）。告発が当たったチーム（人）には、告発した順に早さボーナス
  // ---------------------------------------------------------
  huntPuzzles(g) { return this.questionsOf(g).filter((q) => !q.final); }
  huntFinal(g) { return this.questionsOf(g).find((q) => q.final) || null; }
  huntCfg(g) {
    const h = (g && g.hunt) || {};
    const nums = (a) => (Array.isArray(a) ? a.map((n) => Math.max(0, Number(n) || 0)) : []);
    return { hintAt: nums(h.hintAt).filter((n) => n > 0).sort((a, b) => a - b), lastChanceSec: Math.max(0, Number(h.lastChanceSec) || 0), speedBonus: nums(h.speedBonus), map: h.map || null,
      tip: typeof h.tip === 'string' ? h.tip : '', conclusion: typeof h.conclusion === 'string' ? h.conclusion : '' };
  }
  // 捜査の記録はチーム戦ならチームごと、個人戦なら一人ずつ（sid）。まちがえたときの待ち時間は一人ずつ（locks）
  huntState(g, sid) {
    const gs = this.gstate(g.id);
    gs.hunt = gs.hunt || {};
    if (!gs.hunt[sid]) gs.hunt[sid] = { solved: {}, by: {}, history: [], locks: {}, accused: null };
    const hs = gs.hunt[sid];
    if (!hs.by) hs.by = {};
    if (!hs.locks) hs.locks = {};
    return hs;
  }
  huntLockOf(hs, pid) { return (hs && hs.locks && hs.locks[pid]) || 0; }
  // 謎解きに参加するチーム（人）：チーム戦はスマホでログインした人がいるチーム、個人戦はログインした大人
  huntSubjects(g) {
    const joined = this.c.participants.filter((p) => p.competing !== false && this.joined(p.id) && !this.childSitsOut(g, p.id));
    if (g.scope === 'team') return this.c.teams.filter((t) => joined.some((p) => p.teamId === t.id)).map((t) => t.id);
    return joined.map((p) => p.id);
  }
  subjectLabel(g, sid) {
    if (g.scope === 'team') { const t = this.team(sid); return t ? t.name : ''; }
    const p = this.participant(sid);
    return p ? p.name : '';
  }
  // 捜査の経過・残り（ゲームの秒数。リハーサルの早送りでも同じ）
  huntClock() {
    const t = this.L.timer;
    if (this.L.phase !== 'play' || !t) return null;
    const sp = this.speed();
    const T = now();
    const startsIn = t.paused ? (t.startsIn || 0) : Math.max(0, t.startsAt - T);
    const remainMs = t.paused ? (t.remaining || 0) : Math.max(0, t.endsAt - T);
    const total = (Number(t.duration) || 0) * sp;
    const remain = (remainMs * sp) / 1000;
    return { total, remain, elapsed: startsIn > 0 ? 0 : Math.max(0, total - remain) };
  }
  huntHintCount(g) {
    const { hintAt } = this.huntCfg(g);
    if (!hintAt.length) return 0;
    if (['closed', 'reveal', 'result'].includes(this.L.phase)) return hintAt.length;
    const ck = this.huntClock();
    return ck ? hintAt.filter((a) => ck.elapsed >= a).length : 0;
  }
  huntLastChance(g) {
    const { lastChanceSec } = this.huntCfg(g);
    const ck = this.huntClock();
    return !!(lastChanceSec > 0 && ck && ck.remain <= lastChanceSec);
  }
  // 告発できるか（チーム・人として）：謎を全部解いた ／ 残りわずか
  huntCanAccuse(g, sid) {
    const hs = this.gstate(g.id).hunt && this.gstate(g.id).hunt[sid];
    const n = this.huntPuzzles(g).length;
    const solved = hs ? this.huntPuzzles(g).filter((q) => hs.solved[q.id]).length : 0;
    if (n > 0 && solved >= n) return 'all';
    if (this.huntLastChance(g)) return 'last';
    return '';
  }
  // 告発を入れられる人：チーム戦は代表者（代表者がまだログインしていないときはチームの大人）
  huntCanSubmit(g, pid) {
    if (g.scope !== 'team') return !this.childSitsOut(g, pid);
    return this.canSubmitForTeam(pid);
  }
  // 告発したチーム（人）（早い順）
  huntAccusers(g) {
    const gs = this.gstate(g.id);
    return Object.entries(gs.hunt || {}).filter(([, hs]) => hs.accused).map(([sid, hs]) => ({ sid, pid: sid, by: hs.accused.by || sid, at: hs.accused.at, value: hs.accused.value, mode: hs.accused.mode || '' }))
      .sort((a, b) => a.at - b.at).map((x, i) => ({ ...x, order: i + 1 }));
  }
  // 捜査の秒数（スタートから）。リハーサルの早送りはゲームの秒数に直す
  huntSec(g, at) {
    const gs = this.gstate(g.id);
    if (!gs.huntStartAt || !at) return null;
    return Math.max(0, Math.round(((at - gs.huntStartAt) * (gs.huntSpeed || 1)) / 1000));
  }
  huntCheck(g, pid) {
    if (!g || g.mode !== 'hunt') return { error: 'このゲームは進行中ではありません' };
    if (this.L.phase !== 'play') return { error: '捜査の時間ではありません' };
    if (!this.timerOpen()) return { error: '時間切れです' };
    if (!this.participant(pid)) return { error: '参加者が見つかりません' };
    if (this.childSitsOut(g, pid)) return { error: 'このミッションは大人の個人戦です' };
    if (!this.subjectOf(g, pid)) return { error: 'チームが決まっていません' };
    return null;
  }

  huntAnswer(pid, { gameId, qId, value }) {
    const g = this.currentGame();
    if (!g || g.id !== gameId) return { error: 'このゲームは進行中ではありません' };
    const bad = this.huntCheck(g, pid);
    if (bad) return bad;
    const q = this.huntPuzzles(g).find((x) => x.id === qId);
    if (!q) return { error: '謎が見つかりません' };
    const sid = this.subjectOf(g, pid);
    const hs = this.huntState(g, sid);
    if (hs.solved[q.id]) return { ok: true, correct: true, already: true, fact: q.explanation || '', by: hs.by[q.id] || '' };
    const lock = this.huntLockOf(hs, pid);
    if (now() < lock) return { error: 'まちがえたので少し待とう', lockUntil: lock };
    const v = this.cleanValue(q, value);
    if (v === null || String(v).trim() === '') return { error: '答えを入力してください' };
    const ev = this.evaluate(g, q, v);
    hs.history.push({ qId: q.id, value: v, correct: ev.correct, at: now(), by: pid });
    if (ev.correct) {
      hs.solved[q.id] = now();
      hs.by[q.id] = pid;
      this.recordResult(g, sid, q.id, ev);
      this.awardSubject(g, sid, ev.score, `${g.title}：謎「${q.title || q.id}」を解いた`, `g:${g.id}:h:${sid}:${q.id}`);
      const n = this.huntPuzzles(g).length;
      const solved = this.huntPuzzles(g).filter((x) => hs.solved[x.id]).length;
      const p = this.participant(pid);
      if (g.scope === 'team') this.fx('huntSolve', { sid, pid, name: p ? p.name : '', title: q.title || '', no: this.huntPuzzles(g).indexOf(q) + 1, solved, total: n });
      if (solved >= n) this.fx('huntAll', { sid, pid: g.scope === 'team' ? '' : pid, name: this.subjectLabel(g, sid) });
      this.changed();
      return { ok: true, correct: true, score: ev.score, fact: q.explanation || '', solved, total: n };
    }
    hs.locks[pid] = now() + (Number(g.wrongLockMs) || 0) / this.speed();
    this.changed();
    return { ok: true, correct: false, lockUntil: hs.locks[pid] };
  }

  huntAccuse(pid, { gameId, value }) {
    const g = this.currentGame();
    if (!g || g.id !== gameId) return { error: 'このゲームは進行中ではありません' };
    const bad = this.huntCheck(g, pid);
    if (bad) return bad;
    const q = this.huntFinal(g);
    if (!q) return { error: '告発の問題がありません' };
    const sid = this.subjectOf(g, pid);
    const hs = this.huntState(g, sid);
    if (hs.accused) return { error: g.scope === 'team' ? '告発はチームで1回だけです（もう告発しました）' : '告発は1回だけです' };
    if (!this.huntCanSubmit(g, pid)) return { error: '告発はチームの代表者が入れます' };
    const mode = this.huntCanAccuse(g, sid);
    if (!mode) return { error: '謎を全部解くと告発できます' };
    const v = this.cleanValue(q, value);
    if (v === null || String(v).trim() === '') return { error: '名前を入力してください' };
    hs.accused = { value: v, at: now(), mode, by: pid };
    const gs = this.gstate(g.id);
    gs.answers[q.id] = gs.answers[q.id] || {};
    gs.answers[q.id][sid] = { value: v, at: hs.accused.at, by: pid };
    const order = this.huntAccusers(g).findIndex((x) => x.sid === sid) + 1;
    const p = this.participant(pid);
    this.fx('huntAccuse', { sid, pid: g.scope === 'team' ? '' : pid, name: this.subjectLabel(g, sid), by: p ? p.name : '', order });
    // 全チーム（全員）が告発したら、時間が残っていても締め切る
    const need = this.huntSubjects(g);
    if (need.length && need.every((x) => gs.hunt[x] && gs.hunt[x].accused)) {
      this.closePlay();
      this.fx('sfx', { name: 'timeup' });
    }
    this.changed();
    return { ok: true, order };
  }

  // 告発が当たったチーム（人）に、告発した順の早さボーナス（答えを伏せるゲームは、次の場面に進んだとき）
  awardHuntBonus(g) {
    if (!g || g.mode !== 'hunt') return;
    const q = this.huntFinal(g);
    const gs = this.gstate(g.id);
    const bonus = this.huntCfg(g).speedBonus;
    gs.huntBonus = {};
    if (!q) return;
    let rank = 0;
    for (const a of this.huntAccusers(g)) {
      const r = gs.results[a.sid] && gs.results[a.sid][q.id];
      if (!r || !r.correct) continue;
      rank += 1;
      const b = bonus[rank - 1] || 0;
      gs.huntBonus[a.sid] = { rank, bonus: b, sec: this.huntSec(g, a.at) };
      if (b > 0) this.awardSubject(g, a.sid, b, `${g.title}：告発 ${rank}番乗り`, `g:${g.id}:speed:${a.sid}`);
    }
  }

  // 再採点（運営が謎の答えを直したとき）：謎の記録から解けた謎を数え直す
  rescoreHunt(g) {
    const gs = this.gstate(g.id);
    for (const [sid, hs] of Object.entries(gs.hunt || {})) {
      hs.solved = {};
      hs.by = {};
      for (const h of hs.history || []) {
        const q = this.findQuestion(g, h.qId);
        if (!q || q.final) continue;
        const ev = this.evaluate(g, q, h.value);
        h.correct = ev.correct;
        if (!ev.correct || hs.solved[q.id]) continue;
        hs.solved[q.id] = h.at;
        hs.by[q.id] = h.by || sid;
        this.recordResult(g, sid, q.id, ev);
        this.awardSubject(g, sid, ev.score, `${g.title}：謎「${q.title || q.id}」を解いた`, `g:${g.id}:h:${sid}:${q.id}`);
      }
    }
    const fq = this.huntFinal(g);
    if (fq && gs.scoredQs.includes(fq.id)) this.awardHuntBonus(g);
  }

  // 捜査中の区切り（ヒント解禁・残りわずか）で画面を更新する
  armHunt() {
    clearTimeout(this._huntTimeout);
    this._huntTimeout = null;
    const g = this.currentGame();
    const t = this.L.timer;
    if (!g || g.mode !== 'hunt' || this.L.phase !== 'play' || !t || t.paused || this.L.paused) return;
    const sp = this.speed();
    const { hintAt, lastChanceSec } = this.huntCfg(g);
    const T = now();
    const marks = hintAt.map((a) => t.startsAt + (a * 1000) / sp);
    if (lastChanceSec > 0) marks.push(t.endsAt - (lastChanceSec * 1000) / sp);
    const next = marks.filter((m) => m > T + 20).sort((a, b) => a - b)[0];
    if (!next) return;
    this._huntTimeout = setTimeout(() => {
      this._huntTimeout = null;
      const cur = this.currentGame();
      if (!cur || cur.id !== g.id || this.L.phase !== 'play') return;
      const isLast = lastChanceSec > 0 && Math.abs(next - (t.endsAt - (lastChanceSec * 1000) / sp)) < 50;
      this.fx('huntMark', { kind: isLast ? 'last' : 'hint', hints: this.huntHintCount(cur) });
      this.fx('sfx', { name: 'notice' });
      this.changed();
    }, Math.max(0, next - T) + 60);
  }

  // スマホに送る：自分のチーム（自分）の捜査の進み具合（解いた謎の答えと解説は、解いたチームだけに）
  huntPlayerView(g, pid) {
    const gs = this.gstate(g.id);
    const sid = this.subjectOf(g, pid);
    const hs = (gs.hunt && gs.hunt[sid]) || { solved: {}, by: {}, history: [], locks: {}, accused: null };
    const puzzles = this.huntPuzzles(g);
    const team = g.scope === 'team';
    const nameOf = (id) => { const p = this.participant(id); return p ? p.name : ''; };
    const solved = {};
    for (const q of puzzles) {
      if (!hs.solved[q.id]) continue;
      const by = (hs.by || {})[q.id] || '';
      solved[q.id] = { answer: String(q.answer || '').split('\n')[0], fact: q.explanation || '', lead: q.lead || '', at: hs.solved[q.id], by, byName: team && by ? nameOf(by) : '' };
    }
    const tries = {};
    for (const h of hs.history || []) if (!h.correct) tries[h.qId] = (tries[h.qId] || 0) + 1;
    const acc = hs.accused ? this.huntAccusers(g).find((x) => x.sid === sid) : null;
    const leader = team ? this.teamLeader((this.participant(pid) || {}).teamId) : null;
    return {
      team, solved, tries, solvedCount: Object.keys(solved).length, total: puzzles.length, lockUntil: this.huntLockOf(hs, pid),
      // 推理のまとめ：6つの謎を全部解いたチーム（人）にだけ
      conclusion: puzzles.length && Object.keys(solved).length >= puzzles.length ? this.huntCfg(g).conclusion : '',
      canAccuse: this.L.phase === 'play' ? this.huntCanAccuse(g, sid) : '',
      canSubmit: this.huntCanSubmit(g, pid),
      leaderName: leader && this.c.meta.teamSubmit === 'leader' ? leader.name : '',
      accused: hs.accused ? { value: hs.accused.value, at: hs.accused.at, order: acc ? acc.order : null, mode: hs.accused.mode || '', byName: team ? nameOf(hs.accused.by) : '' } : null,
      bonus: gs.huntBonus && gs.huntBonus[sid] ? gs.huntBonus[sid] : null,
    };
  }

  // 運営による代理回答（通信障害時など）
  adminAnswer({ gameId, qId, subjectId, value }) {
    const g = this.game(gameId);
    if (!g) return { error: 'ゲームが見つかりません' };
    const q = this.findQuestion(g, qId);
    if (!q) return { error: '問題が見つかりません' };
    const gs = this.gstate(g.id);
    gs.answers[q.id] = gs.answers[q.id] || {};
    const v = this.cleanValue(q, value);
    if (v === null || (Array.isArray(v) && !v.length && q.type === 'tap')) delete gs.answers[q.id][subjectId];
    else gs.answers[q.id][subjectId] = { value: v, at: now(), by: 'admin' };
    if (gs.scoredQs.includes(q.id)) this.rescoreGame(g.id);
    else this.changed();
    return { ok: true };
  }

  // ---------------------------------------------------------
  // 採点・COIN
  // ---------------------------------------------------------
  evaluate(g, q, value) {
    const pts = Number(q.points) || Number(g.pointsPerCorrect) || 0;
    if (q.type === 'tap') {
      const spots = q.spots || [];
      const aspect = Number(q.aspect) || 0.75;
      const taps = Array.isArray(value) ? value : [];
      // 指で押すので、正解の円（radius）を少し広げて判定する（ゲームの「判定の広さ」。1＝データどおり）。
      // 1つの丸で当たりにできるのは1か所だけ。円が重なっている所でも当たりの数がいちばん多くなるように割り当てる（二部マッチング）
      const tol = Number(g.tapTolerance) > 0 ? Number(g.tapTolerance) : 1.6;
      const near = taps.map((t) => spots.map((s, i) => ({ i, d: Math.hypot(t.x - s.x, (t.y - s.y) * aspect), r: (Number(s.r) || 6) * tol }))
        .filter((c) => c.d <= c.r).sort((a, b) => a.d - b.d).map((c) => c.i));
      const owner = new Array(spots.length).fill(-1);
      const assign = (ti, seen) => {
        for (const si of near[ti]) {
          if (seen.has(si)) continue;
          seen.add(si);
          if (owner[si] < 0 || assign(owner[si], seen)) { owner[si] = ti; return true; }
        }
        return false;
      };
      taps.forEach((t, ti) => assign(ti, new Set()));
      const hits = owner.map((o, i) => (o >= 0 ? i : -1)).filter((i) => i >= 0);
      return { correct: spots.length > 0 && hits.length === spots.length, hits, partial: hits.length, score: hits.length * pts };
    }
    if (q.type === 'grid') {
      const ans = this.gridAnswer(g, q);
      const val = Array.isArray(value) ? value : [];
      const hits = ans.map((a, i) => (a && val[i] === a ? i : -1)).filter((i) => i >= 0);
      return { correct: ans.length > 0 && hits.length === ans.length, hits, partial: hits.length, score: hits.length * pts };
    }
    if (q.type === 'text') {
      const accepted = String(q.answer == null ? '' : q.answer).split(/[\n,、|／/]/).map(normText).filter(Boolean);
      const correct = normText(value) !== '' && accepted.includes(normText(value));
      return { correct, score: correct ? pts : 0 };
    }
    const correct = value !== null && value !== undefined && Number(value) === Number(q.answer);
    return { correct, score: correct ? pts : 0 };
  }

  // ---- 順位ボーナス（MISSION 01 間違い探し）：見つけた数が多い順 → 同じ数なら先に提出した順（先着）。上位に COIN を追加 ----
  rankBonusList(g) { return Array.isArray(g && g.rankBonus) ? g.rankBonus.map((n) => Math.max(0, Number(n) || 0)) : []; }
  rankBonusRows(g) {
    const bonus = this.rankBonusList(g);
    if (!bonus.some((n) => n > 0) || g.mode !== 'sheet') return [];
    const gs = this.gstate(g.id);
    const subjects = g.scope === 'team' ? this.c.teams.map((t) => t.id) : Object.keys(gs.results);
    const rows = subjects.map((sid) => {
      const res = gs.results[sid] || {};
      const found = Object.values(res).reduce((s, r) => s + (r.hits ? r.hits.length : (r.correct ? 1 : 0)), 0);
      const sub = gs.submitted[sid];
      // その場で判定：見つけた数 → その数に着いた早さ（最後に ○ を見つけた時刻）
      if (g.tapInstant) {
        const at = found > 0 ? this.tapReachedAt(g, sid) : Infinity;
        return { sid, found, at, auto: at === Infinity, done: !!(sub && sub.complete) };
      }
      // 時間切れ（自動提出）のチームは、みんな同じ「最後」あつかい（同じ個数なら同じ順位）
      return { sid, found, at: sub && !sub.auto ? sub.at : Infinity, auto: sub ? !!sub.auto : true };
    });
    rows.sort((a, b) => b.found - a.found || a.at - b.at);
    let last = null; let rank = 0;
    rows.forEach((r, i) => { const k = `${r.found}:${r.at}`; if (k !== last) { rank = i + 1; last = k; } r.rank = rank; r.bonus = r.found > 0 ? (bonus[rank - 1] || 0) : 0; });
    return rows;
  }
  awardRankBonus(g) {
    const rows = this.rankBonusRows(g);
    if (!rows.length) return;
    const gs = this.gstate(g.id);
    gs.rankBonus = {};
    for (const r of rows) {
      // sec：スタート（3秒のカウントダウンのあと）から提出までの秒数
      const sec = r.at !== Infinity && gs.startedAt ? Math.max(0, Math.round((r.at - gs.startedAt - 3000) / 1000)) : null;
      gs.rankBonus[r.sid] = { rank: r.rank, bonus: r.bonus, found: r.found, at: r.at === Infinity ? null : r.at, sec, auto: r.auto, done: !!r.done, instant: !!g.tapInstant };
      if (r.bonus > 0) this.awardSubject(g, r.sid, r.bonus, `${g.title}：${r.rank}位ボーナス`, `g:${g.id}:rank:${r.sid}`);
    }
  }

  recordResult(g, sid, qId, ev) {
    const gs = this.gstate(g.id);
    gs.results[sid] = gs.results[sid] || {};
    gs.results[sid][qId] = { correct: ev.correct, score: ev.score, hits: ev.hits };
  }

  scoreQuestion(g, q) {
    const gs = this.gstate(g.id);
    uniqPush(gs.scoredQs, q.id);
    const answers = gs.answers[q.id] || {};
    for (const [sid, a] of Object.entries(answers)) {
      const ev = this.evaluate(g, q, a.value);
      if (ev.correct && Number(g.totalPoints) > 0 && q.type !== 'grid') ev.score = this.scaledPoints(g, sid, q.id);
      this.recordResult(g, sid, q.id, ev);
      if (ev.score > 0) {
        const label = q.type === 'tap' ? `${ev.partial}か所発見` : q.type === 'grid' ? `盤面 ${ev.partial}マス正解` : '正解';
        this.awardSubject(g, sid, ev.score, `${g.title}：${label}`, `g:${g.id}:q:${q.id}:${sid}`);
      }
    }
    this.awardFastBonus(g, q);
  }

  // 早押しボーナス（1問ずつのゲーム）：いちばん早く正解したチーム（人）に +fastBonus COIN。
  // 締切で下書きを自動で確定した回答は対象外（自分で「回答する」を押した中で一番早い正解）
  awardFastBonus(g, q) {
    const bonus = Math.max(0, Number(g.fastBonus) || 0);
    if (!bonus || g.mode !== 'host' || g.secretAnswer) return;
    const gs = this.gstate(g.id);
    let best = null;
    for (const [sid, a] of Object.entries(gs.answers[q.id] || {})) {
      const r = gs.results[sid] && gs.results[sid][q.id];
      if (a.auto || !r || !r.correct) continue;
      if (!best || a.at < best.at) best = { sid, at: a.at };
    }
    gs.fast = gs.fast || {};
    if (!best) { delete gs.fast[q.id]; return; }
    const st = (gs.qStartedAt || {})[q.id];
    gs.fast[q.id] = { sid: best.sid, bonus, sec: st ? Math.max(0, Math.round((best.at - st) / 1000)) : null };
    this.awardSubject(g, best.sid, bonus, `${g.title}：いちばん早く正解`, `g:${g.id}:fast:${q.id}:${best.sid}`);
  }
  fastBonusOf(gs, sid) { return Object.values(gs.fast || {}).filter((f) => f.sid === sid).reduce((a, f) => a + (Number(f.bonus) || 0), 0); }

  // 満点換算（例：30問で100点）。k問目の正解には round(k×満点÷問題数) − round((k−1)×満点÷問題数) を付与。
  // 正解1つにつき台帳1件（キー1つ）のまま、合計は「正解数×満点÷問題数」を最後に四捨五入した値になる。
  scaledPoints(g, sid, qId) {
    const total = Number(g.totalPoints) || 0;
    const n = this.questionsOf(g).length;
    if (!total || !n) return 0;
    const gs = this.gstate(g.id);
    const mine = gs.results[sid] || {};
    const before = gs.scoredQs.slice(0, Math.max(0, gs.scoredQs.indexOf(qId)));
    const k = before.filter((id) => id !== qId && mine[id] && mine[id].correct).length + 1;
    return Math.round((k * total) / n) - Math.round(((k - 1) * total) / n);
  }

  awardSubject(g, sid, amount, reason, key) {
    if (g.scope === 'team') {
      if (g.teamAward === 'team') {
        this.award({ kind: 't', target: sid, amount, reason, key, gameId: g.id, auto: true });
      } else {
        for (const p of this.teamMembers(sid)) {
          this.award({ kind: 'p', target: p.id, amount, reason: reason + '（チーム）', key: `${key}:p:${p.id}`, gameId: g.id, auto: true });
        }
      }
    } else {
      this.award({ kind: 'p', target: sid, amount, reason, key, gameId: g.id, auto: true });
    }
  }

  rebuildKeyIndex() {
    this.keyIndex = new Set();
    for (const e of this.L.ledger) if (e.key && !e.undone) this.keyIndex.add(e.key);
  }

  award({ kind = 'p', target, amount, reason = '', key = null, gameId = null, auto = false, by = 'system' }) {
    amount = Number(amount) || 0;
    if (!target || !amount) return null;
    if (key && this.keyIndex.has(key)) return null; // 重複加算防止
    const e = { id: newId('c'), at: now(), kind, target, amount, reason, key, gameId, auto, by, undone: false };
    this.L.ledger.push(e);
    if (key) this.keyIndex.add(key);
    this.store.appendLedgerLog(e);
    return e;
  }

  adjust({ kind = 'p', target, amount, reason }) {
    const e = this.award({ kind, target, amount, reason: reason || '運営調整', by: 'admin' });
    this.changed();
    return e;
  }

  toggleLedger(id, undone) {
    const e = this.L.ledger.find((x) => x.id === id);
    if (!e) return false;
    if (!undone && e.key && this.keyIndex.has(e.key)) return false; // 同じキーが有効なら復活させない
    e.undone = !!undone;
    this.store.appendLedgerLog({ ...e, op: undone ? 'undo' : 'redo', opAt: now() });
    this.rebuildKeyIndex();
    this.changed();
    return true;
  }

  rescoreGame(gid) {
    const g = this.game(gid);
    if (!g) return;
    for (const e of this.L.ledger) if (e.gameId === gid && e.auto && !e.undone) { e.undone = true; e.undoneReason = 'rescore'; }
    this.rebuildKeyIndex();
    const gs = this.gstate(gid);
    gs.results = {};
    for (const qId of gs.scoredQs.slice()) {
      const q = this.findQuestion(g, qId);
      if (q) this.scoreQuestion(g, q);
    }
    if (gs.rankBonus) this.awardRankBonus(g);
    if (g.mode === 'hunt') this.rescoreHunt(g);
    for (const [pid, rs] of Object.entries(gs.rush)) {
      rs.correct = 0;
      for (const h of rs.history) {
        const q = this.findQuestion(g, h.qId);
        if (!q) continue;
        const ev = this.evaluate(g, q, h.value);
        h.correct = ev.correct;
        this.recordResult(g, pid, q.id, ev);
        if (ev.correct) {
          rs.correct += 1;
          this.award({ kind: 'p', target: pid, amount: ev.score, reason: `${g.title}：正解`, key: `g:${g.id}:r:${pid}:${q.id}`, gameId: g.id, auto: true });
        }
      }
    }
    this.recomputeCaptures({ silent: true });
    this.changed();
  }

  setMission(missionId, pid, done) {
    const m = this.c.missions.find((x) => x.id === missionId);
    if (!m) return false;
    const L = this.L;
    L.missionsDone[missionId] = L.missionsDone[missionId] || {};
    const key = `m:${missionId}:${pid}`;
    if (done) {
      L.missionsDone[missionId][pid] = now();
      this.award({ kind: 'p', target: pid, amount: Number(m.coin) || 0, reason: `個人ミッション：${m.title}`, key, by: 'admin' });
      this.notify({ to: 'p:' + pid, text: `ミッション達成！「${m.title}」 +${m.coin} COIN`, kind: 'mission' });
    } else {
      delete L.missionsDone[missionId][pid];
      for (const e of L.ledger) if (e.key === key && !e.undone) e.undone = true;
      this.rebuildKeyIndex();
    }
    this.changed();
    return true;
  }

  // モンスター捕獲・進化（採点結果から再計算）
  recomputeCaptures({ silent = false } = {}) {
    const L = this.L;
    const captures = {};
    const evoCount = {};
    for (const g of this.c.games) {
      const gs = L.games[g.id];
      if (!gs) continue;
      for (const qId of gs.scoredQs) {
        const q = this.findQuestion(g, qId);
        if (!q) continue;
        for (const [sid, res] of Object.entries(gs.results)) {
          const r = res[qId];
          // 盤面うめは、正解したマスの数だけ数える
          const n = r && q.type === 'grid' ? (r.hits || []).length : (r && r.correct ? 1 : 0);
          if (!n) continue;
          const pids = g.scope === 'team' ? this.teamMembers(sid).map((p) => p.id) : [sid];
          for (const pid of pids) {
            if (q.capture && r.correct) { captures[pid] = captures[pid] || []; uniqPush(captures[pid], q.capture); }
            if (g.evolution) evoCount[pid] = (evoCount[pid] || 0) + n;
          }
        }
      }
    }
    L.captures = captures;
    L.evo = L.evo || {};
    const evoGame = this.c.games.find((g) => g.evolution && Array.isArray(g.evolution.chain));
    if (!evoGame) return;
    const { chain, thresholds = [] } = evoGame.evolution;
    for (const p of this.c.participants) {
      const cnt = evoCount[p.id] || 0;
      let stage = 0;
      thresholds.forEach((t, i) => { if (cnt >= t) stage = i; });
      stage = Math.min(stage, chain.length - 1);
      const prev = L.evo[p.id] ? L.evo[p.id].stage : 0;
      if (stage !== prev) {
        L.evo[p.id] = { stage, at: now(), from: prev };
        if (stage > prev && !silent) {
          const a = this.c.monsters.find((m) => m.id === chain[prev]);
          const b = this.c.monsters.find((m) => m.id === chain[stage]);
          this.notify({ to: 'p:' + p.id, text: `おめでとう！ ${a ? a.name : ''} は ${b ? b.name : ''} に進化した！`, kind: 'evolution' });
        }
      } else if (!L.evo[p.id]) {
        L.evo[p.id] = { stage, at: 0, from: 0 };
      }
    }
  }

  // ---------------------------------------------------------
  // 集計
  // ---------------------------------------------------------
  scores() {
    const pCoins = {};
    const tCoins = {};
    for (const e of this.L.ledger) {
      if (e.undone) continue;
      if (e.kind === 't') tCoins[e.target] = (tCoins[e.target] || 0) + e.amount;
      else pCoins[e.target] = (pCoins[e.target] || 0) + e.amount;
    }
    const rankify = (list, key) => {
      list.sort((a, b) => b[key] - a[key] || (a.tie || 0) - (b.tie || 0));
      let last = null; let rank = 0;
      list.forEach((x, i) => { if (x[key] !== last) { rank = i + 1; last = x[key]; } x.rank = rank; });
      return list;
    };
    const competing = this.c.participants.filter((p) => p.competing !== false);
    const individual = rankify(competing.filter((p) => p.role !== 'child').map((p) => ({ pid: p.id, coins: pCoins[p.id] || 0 })), 'coins');
    const junior = rankify(competing.filter((p) => p.role === 'child').map((p) => ({ pid: p.id, coins: pCoins[p.id] || 0 })), 'coins');
    const mode = this.c.meta.teamScoreMode || 'average';
    const teams = rankify(this.c.teams.map((t) => {
      const members = this.teamMembers(t.id, { forScore: true });
      const sum = members.reduce((s, p) => s + (pCoins[p.id] || 0), 0);
      const base = mode === 'sum' ? sum : (members.length ? sum / members.length : 0);
      const teamOnly = tCoins[t.id] || 0;
      return { tid: t.id, score: Math.round((base + teamOnly) * 10) / 10, sum, members: members.length, teamOnly };
    }), 'score');
    return { pCoins, tCoins, individual, junior, teams };
  }

  rankingList(scene, scores) {
    const type = scene.rankingType || 'individual';
    let list = type === 'team' ? scores.teams : type === 'junior' ? scores.junior : scores.individual;
    const topN = Number(scene.topN) || 0;
    if (topN > 0) list = list.slice(0, topN);
    return list;
  }

  gameResults(g) {
    const gs = this.L.games[g.id];
    if (!gs) return [];
    const rb = gs.rankBonus || null;
    const rows = Object.entries(gs.results).map(([sid, res]) => {
      const vals = Object.values(res);
      const b = rb && rb[sid] ? rb[sid] : null;
      const fb = this.fastBonusOf(gs, sid) + (gs.huntBonus && gs.huntBonus[sid] ? gs.huntBonus[sid].bonus || 0 : 0);
      return {
        subject: sid,
        coins: vals.reduce((s, r) => s + (r.score || 0), 0) + (b ? b.bonus : 0) + fb,
        correct: vals.filter((r) => r.correct).length,
        partial: vals.reduce((s, r) => s + (r.hits ? r.hits.length : (r.correct ? 1 : 0)), 0),
        // 順位ボーナスのあるゲームは、その順位（見つけた数 → 提出の早さ）で並べる
        tie: b ? b.rank : g.mode === 'rush' && gs.rush[sid] ? (gs.rush[sid].lastCorrectAt || Infinity) : 0,
        bonus: (b ? b.bonus : 0) + fb,
      };
    });
    if (rb) rows.sort((a, b) => a.tie - b.tie || b.coins - a.coins);
    else rows.sort((a, b) => b.coins - a.coins || a.tie - b.tie);
    let last = null; let rank = 0;
    rows.forEach((r, i) => { const k = r.coins + ':' + r.tie; if (k !== last) { rank = i + 1; last = k; } r.rank = rank; });
    return rows;
  }

  // ---------------------------------------------------------
  // ビュー（クライアントへ送るデータ）
  // ---------------------------------------------------------
  sanitizeQuestion(q, withAnswer = false) {
    if (!q) return null;
    const out = {
      id: q.id, type: q.type, prompt: q.prompt, image: q.image || '', image2: q.image2 || '', aspect: q.aspect || 0.75,
      options: (q.options || []).map((o) => ({ text: o.text, image: o.image || '' })),
      points: Number(q.points) || 0, time: Number(q.time) || 0,
      maxTaps: q.type === 'tap' ? (Number(q.maxTaps) || ((q.spots || []).length + 3)) : 0,
      spotsCount: (q.spots || []).length,
      hasKidCard: !!(q.kidCard && (q.kidCard.text || q.kidCard.image)),
      clue: q.clue || '',
    };
    if (q.type === 'grid') {
      const g = this.gameOfQuestion(q);
      out.cells = this.gridAnswer(g, q).length;
      out.cols = this.gridCols(g, q);
      out.names = this.gridNames(g, q);
    }
    if (withAnswer) {
      out.answer = q.type === 'grid' ? this.gridAnswer(this.gameOfQuestion(q), q) : q.answer;
      out.explanation = q.explanation || '';
      out.aside = q.aside || ''; // 正解発表のときの、案内役（AIハヤト）のひとこと
      out.spots = q.spots || [];
      out.capture = q.capture || '';
    }
    return out;
  }

  publicGame(g) {
    const L = this.L;
    const gs = this.gstate(g.id);
    const qs = this.questionsOf(g);
    const held = this.revealHeld(g);
    const phase = held ? 'closed' : L.phase;
    const finished = phase === 'result';
    const pub = {
      id: g.id, code: g.code, title: g.title, subtitle: g.subtitle, theme: g.theme, mode: g.mode, scope: g.scope,
      rules: g.rules || [], timeLimit: g.timeLimit, questionTime: g.questionTime, navigator: g.navigator || null,
      suspects: g.suspects || [], showEvidence: !!g.showEvidence, goal: g.goal || 0, questionCount: qs.length,
      unlockEvidence: g.unlockEvidence || [], evolution: g.evolution || null,
      hasTap: qs.some((q) => q.type === 'tap'), phase, steps: Array.isArray(g.steps) ? g.steps : [], ref: g.ref || '', autoAdvance: !!g.autoAdvance, totalPoints: Number(g.totalPoints) || 0,
      screenClockOnly: !!g.screenClockOnly, secretAnswer: !!g.secretAnswer, rankBonus: this.rankBonusList(g),
      fastBonus: Math.max(0, Number(g.fastBonus) || 0),
      drumroll: held ? { sec: L.revealHold.sec, until: L.revealHold.until } : null,
    };
    if (gs.rankBonus && (phase === 'reveal' || finished)) {
      pub.teamRank = Object.entries(gs.rankBonus).map(([sid, r]) => ({ sid, ...r })).sort((a, b) => a.rank - b.rank);
    }
    const divisional = this.isDivisional(g);
    if (divisional) { pub.divisional = true; pub.divisions = this.divisionsOf(g); }
    if (this.hasSets(g)) {
      // 盤面はその時の 1 セットだけを送る（次の盤面を先に配らない）
      const sets = this.activeSets(g);
      const si = L.memorySet || 0;
      const setQs = this.setQuestions(g, si);
      const cur = qs[L.qIndex];
      pub.sets = { index: si, count: sets.length, id: sets[si] ? sets[si].id : '', size: setQs.length, qInSet: cur && setQs.includes(cur) ? setQs.indexOf(cur) + 1 : 0,
        label: sets[si] ? sets[si].label || '' : '', note: sets[si] ? sets[si].note || '' : '' };
      if (phase === 'memory' && sets[si]) pub.memory = { duration: this.setDuration(g, sets[si]), onPhones: !!g.memory.onPhones, grid: sets[si].grid || [], note: sets[si].note || '' };
      if (phase === 'review') pub.review = setQs.map((q) => ({ ...this.sanitizeQuestion(q, true), stats: this.questionStats(g, q) }));
      // 名前ごとの画像（今のセットの盤面と設問の選択肢の分だけ）
      // 「名前だけで覚える」セット（images: false）は画像を出さない
      if (sets[si] && sets[si].images !== false && phase !== 'intro' && phase !== 'result') {
        const imgs = this.nameImages(g, [...(sets[si].grid || []).flat(), ...setQs.flatMap((q) => (q.options || []).map((o) => o.text))]);
        if (Object.keys(imgs).length) pub.images = imgs;
      }
    } else if (phase === 'memory' && g.memory) pub.memory = g.memory;

    // 回答対象数
    const joinedCompeting = this.c.participants.filter((p) => p.competing !== false && this.joined(p.id) && !this.childSitsOut(g, p.id));
    const subjectsTotal = g.scope === 'team' ? this.c.teams.length : joinedCompeting.length;

    if (g.mode === 'host') {
      const q = qs[L.qIndex];
      // secretAnswer：答えは次の映像で発表するので、ここでは正解を出さない
      const revealed = (phase === 'reveal' || finished) && !g.secretAnswer;
      pub.qIndex = L.qIndex;
      pub.question = this.sanitizeQuestion(q, revealed);
      // 容疑者ボード：正解発表が済んだ問題の clears（シロになった容疑者）
      if ((g.suspects || []).length) {
        const upto = (phase === 'reveal' || finished) ? L.qIndex : L.qIndex - 1;
        pub.cleared = [...new Set(qs.slice(0, Math.max(0, upto + 1)).flatMap((x) => x.clears || []))];
      }
      if (q) {
        const ans = gs.answers[q.id] || {};
        pub.progress = { answered: Object.keys(ans).length, total: subjectsTotal, subjects: Object.keys(ans) };
        if (revealed) pub.stats = this.questionStats(g, q);
        const f = revealed && gs.fast && gs.fast[q.id];
        if (f) pub.fast = { sid: f.sid, bonus: f.bonus, sec: f.sec };
      }
    } else if (g.mode === 'sheet' && divisional) {
      // 事業部ごとに別の問題：会場画面には問題を出さない（時計と手順のみ）。問題は各端末に本人の分だけ送る。
      pub.questions = [];
      pub.questionCount = Math.max(0, ...pub.divisions.map((d) => qs.filter((q) => q.division === d || !q.division).length));
      pub.progress = { answered: Object.keys(gs.submitted).length, total: subjectsTotal, subjects: Object.keys(gs.submitted) };
      // その場で判定する間違い探し：捜索中は、各チームの絵（小さく）と見つけた ○ だけを会場画面に出す（見つけていない場所は出さない）
      if (g.tapInstant && g.scope === 'team' && ['play', 'closed'].includes(phase)) {
        pub.tapInstant = true;
        pub.tapLive = this.c.teams.map((t) => {
          const q = qs.find((x2) => x2.type === 'tap' && (!x2.division || x2.division === t.division));
          if (!q) return null;
          const a = (gs.answers[q.id] && gs.answers[q.id][t.id]) || (gs.drafts[q.id] && gs.drafts[q.id][t.id]);
          const found = (a && Array.isArray(a.value) ? a.value : []).filter((m) => Number.isInteger(m.s)).map((m) => ({ x: m.x, y: m.y, at: m.at || 0 }));
          const sub = gs.submitted[t.id];
          const at = this.tapReachedAt(g, t.id);
          return { tid: t.id, division: q.division || '', image: q.image2 || q.image, aspect: Number(q.aspect) || 0.75, total: (q.spots || []).length, found,
            done: !!(sub && sub.complete), sec: at !== Infinity && gs.startedAt ? Math.max(0, Math.round((at - gs.startedAt - 3000) / 1000)) : null };
        }).filter(Boolean);
      }
      // 答えの時間：会場画面に事業部ごとの正解の絵と、各チームの丸（当たり・はずれ）を出す
      if (g.scope === 'team' && (phase === 'reveal' || finished)) {
        pub.solutions = qs.filter((q) => q.type === 'tap').map((q) => ({
          ...this.sanitizeQuestion(q, true),
          division: q.division || '',
          teams: this.c.teams.filter((t) => !q.division || t.division === q.division).map((t) => {
            const a = gs.answers[q.id] && gs.answers[q.id][t.id];
            const r = gs.results[t.id] && gs.results[t.id][q.id];
            const rb = (gs.rankBonus || {})[t.id];
            return { tid: t.id, marks: a && Array.isArray(a.value) ? a.value.map((m) => ({ x: m.x, y: m.y })) : [], hits: r ? r.hits || [] : [], score: r ? r.score || 0 : 0,
              rank: rb ? rb.rank : null, bonus: rb ? rb.bonus : 0, submittedAt: rb ? rb.at : null, autoSubmit: rb ? rb.auto : false };
          }),
        }));
      }
    } else if (g.mode === 'sheet') {
      pub.questions = qs.map((q, i) => this.sanitizeQuestion(q, finished || i <= L.revealIndex));
      pub.revealIndex = L.revealIndex;
      pub.progress = { answered: Object.keys(gs.submitted).length, total: subjectsTotal, subjects: Object.keys(gs.submitted) };
      if (phase === 'reveal' || finished) {
        pub.revealTable = qs.slice(0, L.revealIndex + 1).map((q) => this.questionStats(g, q));
      }
    } else if (g.mode === 'rush') {
      const race = Object.entries(gs.rush).map(([pid, rs]) => ({ pid, correct: rs.correct, answered: rs.answered, lastCorrectAt: rs.lastCorrectAt || null, finished: !!rs.finishedAt }));
      // まだ回答していない参加者もスタートラインに並べる
      for (const p of joinedCompeting) if (!gs.rush[p.id]) race.push({ pid: p.id, correct: 0, answered: 0, lastCorrectAt: null, finished: false });
      race.sort((a, b) => b.correct - a.correct || (a.lastCorrectAt || Infinity) - (b.lastCorrectAt || Infinity));
      pub.race = race;
      pub.questionCount = divisional ? Math.max(0, ...pub.divisions.map((d) => qs.filter((q) => q.division === d || !q.division).length)) : qs.length;
    } else if (g.mode === 'hunt') {
      pub.hunt = this.huntPublic(g, joinedCompeting);
    }
    if (g.secretAnswer) pub.results = [];
    else if (finished || (g.mode === 'rush' && phase === 'closed')) pub.results = this.gameResults(g);
    return pub;
  }

  // 会場画面・スマホ共通：地図、謎（答えは出さない。ヒントは解禁した分だけ）、チーム（みんな）の進み具合、告発した順
  huntPublic(g, joinedCompeting) {
    const L = this.L;
    const gs = this.gstate(g.id);
    const cfg = this.huntCfg(g);
    const nh = this.huntHintCount(g);
    const puzzles = this.huntPuzzles(g);
    const fq = this.huntFinal(g);
    const accusers = this.huntAccusers(g);
    const team = g.scope === 'team';
    const sids = team ? this.c.teams.map((t) => t.id) : joinedCompeting.map((p) => p.id);
    const board = sids.map((sid) => {
      const hs = gs.hunt && gs.hunt[sid];
      const solvedIds = hs ? puzzles.filter((q) => hs.solved[q.id]).map((q) => q.id) : [];
      const acc = accusers.find((a) => a.sid === sid);
      const row = { sid, solved: solvedIds.length, done: solvedIds, accused: acc ? acc.order : 0 };
      if (!team) row.pid = sid;
      else row.members = joinedCompeting.filter((p) => p.teamId === sid).length;
      return row;
    });
    const out = {
      scope: team ? 'team' : 'individual',
      map: cfg.map, tip: cfg.tip, hintAt: cfg.hintAt, hints: nh, lastChanceSec: cfg.lastChanceSec, lastChance: this.huntLastChance(g),
      speedBonus: cfg.speedBonus, puzzlePoints: puzzles.length ? Number(puzzles[0].points) || 0 : 0, finalPoints: fq ? Number(fq.points) || 0 : 0,
      total: puzzles.length, finalPrompt: fq ? fq.prompt : '',
      board, accusers: accusers.map((a) => ({ sid: a.sid, pid: team ? '' : a.sid, order: a.order, sec: this.huntSec(g, a.at) })),
      puzzles: L.phase === 'intro' ? [] : puzzles.map((q, i) => ({ id: q.id, no: i + 1, title: q.title || `謎 ${i + 1}`, where: q.where || '', prompt: q.prompt, image: q.image || '',
        diagram: q.diagram || null, points: Number(q.points) || 0, hints: (q.hints || []).slice(0, nh), hintTotal: (q.hints || []).length,
        solvedBy: Object.values(gs.hunt || {}).filter((hs) => hs.solved[q.id]).length })),
    };
    // 答え（Vol.6 で発表）が出たあと：告発のボーナス
    if (gs.huntBonus) out.bonus = Object.entries(gs.huntBonus).map(([sid, b]) => ({ sid, pid: team ? '' : sid, ...b })).sort((a, b) => a.rank - b.rank);
    return out;
  }

  questionStats(g, q) {
    const gs = this.gstate(g.id);
    const ans = gs.answers[q.id] || {};
    const counts = (q.options || []).map(() => 0);
    const subjects = {};
    for (const [sid, a] of Object.entries(ans)) {
      const ev = this.evaluate(g, q, a.value);
      if (q.type === 'choice' && Number.isInteger(a.value) && counts[a.value] !== undefined) counts[a.value] += 1;
      subjects[sid] = { correct: ev.correct, score: ev.score, value: a.value, hits: ev.hits || null };
    }
    return { qId: q.id, answer: q.answer, counts, subjects, spots: q.type === 'tap' ? q.spots : undefined };
  }

  // 会場画面に渡す BGM。スタート時のBGMがあれば next（その後に流す曲）も渡す。
  // スタート時のBGMのファイルが無いときは、最初から next を流す。
  bgmView() {
    const b = this.L.bgm;
    const cur = this.resolveMedia(b.file);
    const nx = this.resolveMedia(b.next);
    if (!cur.url && nx.url) return { ...b, ...nx, nextUrl: '' };
    return { ...b, ...cur, nextUrl: nx.url };
  }

  resolveMedia(file) {
    if (!file) return { file: '', url: '', exists: false };
    if (/^(https?:)?\//.test(file)) return { file, url: file, exists: true };
    const exists = this.mediaExists(file);
    return { file, url: exists ? this.mediaUrl(file) : '', exists };
  }

  publicScene(s) {
    if (!s) return null;
    const out = { ...s };
    const video = this.sceneVideo(s);
    out.videoUrl = video ? this.resolveMedia(video).url : '';
    out.videoMissing = !!(s.video && !video);
    return out;
  }

  publicView(scores = this.scores()) {
    const L = this.L;
    const c = this.c;
    const s = this.scene();
    const g = this.currentGame();
    const unlocked = c.evidence.filter((e) => L.evidenceUnlocked.includes(e.id));
    const latestScreenNotice = [...L.notifications].reverse().find((n) => n.onScreen && n.to === 'all');
    return {
      t: now(),
      meta: {
        title: c.meta.title, subtitle: c.meta.subtitle, eventName: c.meta.eventName,
        wantedRate: c.meta.wantedRate, wantedUnit: c.meta.wantedUnit, teamScoreMode: c.meta.teamScoreMode, teamSubmit: c.meta.teamSubmit,
        confetti: c.meta.confetti !== false,
      },
      design: { ...c.design, bgImageUrl: this.resolveMedia(this.backgroundFile()).url },
      bgVideo: this.backgroundVideoView(),
      phoneBgVideo: this.phoneBackgroundView(),
      cheers: this.cheerAllowed(),
      sounds: this.soundMap(),
      sceneAuto: L.sceneAuto || null,
      rehearsal: L.rehearsal && L.rehearsal.on ? { on: true, speed: this.speed() } : null,
      sceneIndex: L.sceneIndex,
      sceneCount: c.scenes.length,
      sceneStartedAt: L.sceneStartedAt,
      scene: this.publicScene(s),
      paused: L.paused,
      phase: this.viewPhase(),
      phaseLabel: PHASE_LABEL[this.viewPhase()] || this.viewPhase(),
      phaseAt: L.phaseAt,
      lineIndex: L.lineIndex,
      rankReveal: L.rankReveal,
      timer: L.timer,
      video: L.video,
      bgm: this.bgmView(),
      fx: L.fx,
      fxList: (L.fxList || []).filter((f) => now() - f.at < 15000),
      teams: c.teams.map((t) => ({ id: t.id, name: t.name, unit: t.unit, color: t.color, logo: t.logo ? this.resolveMedia(t.logo).url : '', leaderId: (this.teamLeader(t.id) || {}).id || '', memberIds: c.participants.filter((p) => p.teamId === t.id).map((p) => p.id) })),
      participants: c.participants.map((p) => ({
        id: p.id, name: p.name, teamId: p.teamId, role: p.role, competing: p.competing !== false, agentId: p.agentId,
        title: p.title || '', avatar: (L.logins[p.id] && L.logins[p.id].avatar) || p.avatar || '', photo: this.resolveMedia(p.photo).url,
        online: (this.online.get(p.id) || 0) > 0, joined: this.joined(p.id), phone: this.usesPhone(p), parentId: p.parentId || '',
      })),
      characters: c.characters.map((ch) => ({ ...ch, imageUrl: this.resolveMedia(ch.image).url })),
      monsters: c.monsters.map((m) => ({ ...m, imageUrl: this.resolveMedia(m.image).url })),
      evidence: unlocked.map((e) => ({ ...e, imageUrl: this.resolveMedia(e.image).url })),
      evidenceIds: c.evidence.map((e) => e.id),
      loginOrder: L.loginOrder,
      scores: { individual: scores.individual, junior: scores.junior, teams: scores.teams },
      game: g ? this.publicGame(g) : null,
      notice: latestScreenNotice || null,
      nextScene: this.scene(L.sceneIndex + 1) ? { title: this.scene(L.sceneIndex + 1).title, code: this.scene(L.sceneIndex + 1).code || '' } : null,
      // タイムラインで使っているゲームだけ（控えのゲームはスタンプやエンドロールに出さない）
      gamesSummary: this.usedGames().map((x) => ({ id: x.id, code: x.code, title: x.title, scope: x.scope })),
    };
  }

  // タイムラインで使っているゲーム（場面の順）。ひとつも使っていなければ全部
  usedGames() {
    const out = [];
    for (const s of this.c.scenes || []) {
      if (s.type !== 'game' || !s.gameId) continue;
      const g = this.c.games.find((x) => x.id === s.gameId);
      if (g && !out.includes(g)) out.push(g);
    }
    return out.length ? out : this.c.games.slice();
  }

  playerView(pid, scores = this.scores()) {
    const L = this.L;
    const c = this.c;
    const p = this.participant(pid);
    if (!p) return null;
    const t = this.team(p.teamId);
    const coins = scores.pCoins[pid] || 0;
    const list = p.role === 'child' ? scores.junior : scores.individual;
    const rankRow = list.find((r) => r.pid === pid);
    const teamRow = t ? scores.teams.find((r) => r.tid === t.id) : null;
    const ledger = L.ledger.filter((e) => !e.undone && ((e.kind === 'p' && e.target === pid) || (e.kind === 't' && t && e.target === t.id)))
      .slice(-80).reverse().map((e) => ({ at: e.at, amount: e.amount, reason: e.reason, kind: e.kind }));
    const notes = L.notifications.filter((n) => n.to === 'all' || n.to === 'p:' + pid || (t && n.to === 'team:' + t.id)).slice(-40).reverse();
    const missions = c.missions.filter((m) => !m.assignees || !m.assignees.length || m.assignees.includes(pid))
      .map((m) => ({ id: m.id, title: m.title, description: m.description, coin: m.coin, done: !!(L.missionsDone[m.id] && L.missionsDone[m.id][pid]) }));
    const evoGame = c.games.find((g) => g.evolution && Array.isArray(g.evolution.chain));
    const evo = (L.evo && L.evo[pid]) || { stage: 0, at: 0 };
    const view = {
      me: { id: p.id, name: p.name, agentId: p.agentId, teamId: p.teamId, role: p.role, competing: p.competing !== false, title: p.title || '', avatar: (L.logins[pid] && L.logins[pid].avatar) || p.avatar || '', photo: this.resolveMedia(p.photo).url },
      coins,
      rank: rankRow ? rankRow.rank : null,
      rankTotal: list.length,
      team: t ? { id: t.id, name: t.name, unit: t.unit, color: t.color, logo: t.logo ? this.resolveMedia(t.logo).url : '', leaderId: (this.teamLeader(t.id) || {}).id || '', score: teamRow ? teamRow.score : 0, rank: teamRow ? teamRow.rank : null } : null,
      canSubmit: this.canSubmitForTeam(pid),
      ledger,
      notifications: notes,
      missions,
      captures: (L.captures && L.captures[pid]) || [],
      partner: evoGame ? { chain: evoGame.evolution.chain, stage: evo.stage, at: evo.at, from: evo.from || 0 } : null,
      stamps: L.stamps[pid] || [],
      play: this.playerPlay(pid, p),
    };
    return view;
  }

  playerPlay(pid, p) {
    const L = this.L;
    const g = this.currentGame();
    if (!g) return null;
    const gs = this.gstate(g.id);
    const sid = this.subjectOf(g, pid);
    const out = { gameId: g.id, subject: sid, division: this.divisionOf(pid) };
    if (this.childSitsOut(g, pid)) out.sitOut = true;
    if (g.scope === 'team') {
      const t = this.team(p.teamId);
      const leader = t && this.teamLeader(t.id);
      out.leaderName = leader && this.c.meta.teamSubmit === 'leader' ? leader.name : '';
      out.canSubmit = this.canSubmitForTeam(pid);
      if (!this.canDraft(g, pid)) out.watchOnly = { leaderName: out.leaderName };
    }
    if (this.isDivisional(g) && !this.questionsFor(g, pid).length) out.noDivision = true;
    if (g.mode === 'host' && this.hasSets(g) && L.phase === 'review') {
      const setQs = this.setQuestions(g, L.memorySet || 0);
      out.review = setQs.map((q) => {
        const a = gs.answers[q.id] && gs.answers[q.id][sid];
        const r = gs.results[sid] && gs.results[sid][q.id];
        return { qId: q.id, value: a ? a.value : null, correct: !!(r && r.correct), score: r ? r.score || 0 : 0, hits: r && r.hits ? r.hits : null };
      });
    }
    if (g.mode === 'host') {
      const q = this.currentQuestion();
      const ph = this.viewPhase(); // ドラムロール中は、まだ結果を出さない
      if (q) {
        const a = gs.answers[q.id] && gs.answers[q.id][sid];
        const d = gs.drafts[q.id] && gs.drafts[q.id][sid];
        out.qId = q.id;
        out.answer = a ? { value: a.value, by: a.by, at: a.at } : null;
        out.draft = d ? { value: d.value, by: d.by } : null;
        if (p.role === 'child' && q.kidCard && ['question', 'closed'].includes(L.phase)) out.kidCard = { ...q.kidCard, imageUrl: this.resolveMedia(q.kidCard.image).url };
        if (g.secretAnswer) { /* 答えは次の映像で発表 */ } else if (['reveal', 'result'].includes(ph) && gs.results[sid] && gs.results[sid][q.id]) out.result = gs.results[sid][q.id];
        else if (['reveal', 'result'].includes(ph)) out.result = { correct: false, score: 0, none: !a };
        const f = ['reveal', 'result'].includes(ph) && gs.fast && gs.fast[q.id];
        if (f && out.result) out.result = { ...out.result, fast: f.sid === sid ? f.bonus : 0 };
      }
    } else if (g.mode === 'sheet') {
      const qs = this.isDivisional(g) ? this.questionsFor(g, pid) : this.questionsOf(g);
      if (this.isDivisional(g)) {
        const revealed = ['reveal', 'result'].includes(L.phase);
        out.questions = qs.map((q) => this.sanitizeQuestion(q, revealed));
      }
      out.answers = {};
      out.drafts = {};
      for (const q of qs) {
        const a = gs.answers[q.id] && gs.answers[q.id][sid];
        const d = gs.drafts[q.id] && gs.drafts[q.id][sid];
        if (a) out.answers[q.id] = a.value;
        if (d) out.drafts[q.id] = { value: d.value, by: d.by };
        const lk = q.type === 'tap' && L.phase === 'play' ? this.tapLock(g, q, sid) : null;
        if (lk) {
          out.tapLock = out.tapLock || {};
          out.tapLock[q.id] = { until: lk.until, by: lk.by, byName: (this.participant(lk.by) || {}).name || '' };
        }
        const ms = q.type === 'tap' && L.phase === 'play' && gs.tapMiss && gs.tapMiss[q.id] && gs.tapMiss[q.id][sid];
        const recent = (ms || []).filter((m) => now() - m.at < 2500);
        if (recent.length) {
          out.tapMiss = out.tapMiss || {};
          out.tapMiss[q.id] = recent.map((m) => ({ x: m.x, y: m.y, by: m.by, at: m.at }));
        }
      }
      out.tapCooldownSec = Number(g.tapCooldownSec) || 0;
      out.tapInstant = !!g.tapInstant;
      out.submitted = gs.submitted[sid] || null;
      out.results = gs.results[sid] || {};
    } else if (g.mode === 'hunt' && !out.sitOut) {
      if (L.phase !== 'intro') out.hunt = this.huntPlayerView(g, pid);
    } else if (g.mode === 'rush' && !out.sitOut) {
      if (['play', 'closed', 'result'].includes(L.phase)) {
        const rs = L.phase === 'play' ? this.rushState(g, pid) : gs.rush[pid];
        if (rs) {
          const q = this.findQuestion(g, rs.order[rs.idx]);
          // スタート前（カウントダウン中）は問題を送らない
          const started = L.phase !== 'play' || this.playStarted();
          out.rush = {
            idx: rs.idx, correct: rs.correct, answered: rs.answered, lockUntil: rs.lockUntil, finished: !!rs.finishedAt,
            waiting: !started,
            question: L.phase === 'play' && started && !rs.finishedAt ? this.sanitizeQuestion(q) : null,
            last: rs.last || null,
          };
        }
      }
    }
    if (L.phase === 'result') {
      const rows = this.gameResults(g);
      const row = rows.find((r) => r.subject === sid);
      out.summary = row ? { coins: row.coins, rank: row.rank, total: rows.length, correct: row.correct, bonus: row.bonus || 0 } : { coins: 0, rank: null, total: rows.length, correct: 0, bonus: 0 };
    }
    return out;
  }

  kidsView() {
    const g = this.currentGame();
    const L = this.L;
    if (!g) return { game: null, scene: this.scene() ? this.scene().title : '' };
    const qs = this.questionsOf(g);
    const pick = (q) => (q && q.kidCard ? { qId: q.id, prompt: q.prompt, ...q.kidCard, imageUrl: this.resolveMedia(q.kidCard.image).url } : null);
    let current = null;
    let upcoming = null;
    if (g.mode === 'host') {
      if (['question', 'closed'].includes(L.phase)) current = pick(qs[L.qIndex]);
      const nextIdx = ['intro', 'memory'].includes(L.phase) ? 0 : L.qIndex + 1;
      upcoming = pick(qs[nextIdx]);
    }
    return { game: { id: g.id, title: g.title, code: g.code }, phase: L.phase, qIndex: L.qIndex, current, upcoming, timer: L.timer, t: now() };
  }

  // 進行タイマー画面（司会・スタッフ用）：時間管理に必要な情報だけを送る
  staffView() {
    const L = this.L;
    const c = this.c;
    const na = this.nextAction();
    return {
      t: now(),
      meta: { title: c.meta.title, eventName: c.meta.eventName, eventDate: c.meta.eventDate, startTime: c.meta.startTime },
      scenes: c.scenes.map((s) => {
        const g = s.type === 'game' ? this.game(s.gameId) : null;
        return {
          id: s.id, type: s.type, code: s.code || '', title: s.title, duration: s.duration, fixedStart: s.fixedStart || '',
          staff: s.staff || '', note: s.note || '', game: g ? `${g.code} ${g.title}` : '',
        };
      }),
      live: { sceneIndex: L.sceneIndex, sceneStartedAt: L.sceneStartedAt, sceneLog: L.sceneLog, scheduleBase: L.scheduleBase || null, eventStartedAt: L.eventStartedAt, paused: L.paused },
      phase: L.phase,
      phaseLabel: PHASE_LABEL[L.phase] || L.phase,
      timer: L.timer,
      cue: L.cue || null,
      nextAction: na ? na.label : '',
      auto: L.auto || null,
      autoPilot: c.meta.autoPilot !== false,
      rehearsal: L.rehearsal && L.rehearsal.on ? { on: true, speed: this.speed() } : null,
    };
  }

  adminLive(scores = this.scores()) {
    const L = this.L;
    const g = this.currentGame();
    const sceneMedia = this.c.scenes.map((s) => ({
      id: s.id,
      video: s.video ? this.mediaExists(s.video) : null,
      bgm: s.bgm && s.bgm !== 'none' ? this.mediaExists(s.bgm) : null,
    }));
    let detail = null;
    if (g) {
      const gs = this.gstate(g.id);
      detail = {
        gameId: g.id,
        qs: this.questionsOf(g).map((q) => q.id),
        answers: gs.answers,
        drafts: gs.drafts,
        submitted: gs.submitted,
        results: gs.results,
        scoredQs: gs.scoredQs,
        rush: Object.fromEntries(Object.entries(gs.rush).map(([pid, rs]) => [pid, { correct: rs.correct, answered: rs.answered, idx: rs.idx, finished: !!rs.finishedAt }])),
        // FINAL MISSION（謎解き捜査）：チームごと（個人戦は一人ずつ）に、解いた謎（だれが）・まちがえた回数・告発（運営には中身も見える）
        hunt: g.mode === 'hunt' ? (() => {
          const acc = this.huntAccusers(g);
          const fq = this.huntFinal(g);
          return Object.fromEntries(Object.entries(gs.hunt || {}).map(([sid, hs]) => {
            const a = acc.find((x) => x.sid === sid);
            return [sid, { solved: Object.keys(hs.solved || {}), by: { ...(hs.by || {}) }, wrong: (hs.history || []).filter((h) => !h.correct).length,
              accused: hs.accused ? { value: hs.accused.value, order: a ? a.order : null, mode: hs.accused.mode || '', by: hs.accused.by || '', correct: fq ? !!this.evaluate(g, fq, hs.accused.value).correct : false } : null }];
          }));
        })() : null,
      };
    }
    return {
      t: now(),
      live: {
        sceneIndex: L.sceneIndex, sceneStartedAt: L.sceneStartedAt, eventStartedAt: L.eventStartedAt, sceneLog: L.sceneLog,
        paused: L.paused, phase: L.phase, phaseAt: L.phaseAt, qIndex: L.qIndex, revealIndex: L.revealIndex, lineIndex: L.lineIndex,
        rankReveal: L.rankReveal, timer: L.timer, video: L.video, bgm: L.bgm, evidenceUnlocked: L.evidenceUnlocked,
        missionsDone: L.missionsDone, logins: L.logins, loginOrder: L.loginOrder, notifications: L.notifications.slice(-60),
        ledger: L.ledger, stamps: L.stamps, captures: L.captures, evo: L.evo || {}, cue: L.cue || null, scheduleBase: L.scheduleBase || null, sceneAuto: L.sceneAuto || null,
        auto: L.auto || null, autoPilot: this.c.meta.autoPilot !== false,
        rehearsal: L.rehearsal && L.rehearsal.on ? { ...L.rehearsal, speed: this.speed() } : null,
        gamesStatus: Object.fromEntries(Object.entries(L.games).map(([gid, gs]) => [gid, { startedAt: gs.startedAt, finishedAt: gs.finishedAt || null, scored: gs.scoredQs.length }])),
      },
      online: Object.fromEntries(this.online),
      scores,
      nextAction: this.nextAction(),
      detail,
      sceneMedia,
      phaseLabel: PHASE_LABEL[L.phase] || L.phase,
    };
  }
}

function L_introVideo(engine, s) {
  if (s.type !== 'game') return '';
  const g = engine.game(s.gameId);
  // ゲームのイントロ動画はルール説明フェーズのみ
  if (g && g.introVideo && engine.L.phase === 'intro') return g.introVideo;
  return '';
}

module.exports = { Engine, PHASE_LABEL };
