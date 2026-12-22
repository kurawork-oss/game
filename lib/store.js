'use strict';
// 永続化：content.json（企画データ）と live.json（本番の進行状態・COIN台帳）を data/ に保存する。
// サーバーが落ちても再起動すれば同じ状態から再開できる。COIN の加算履歴は ledger.jsonl にも追記する。
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const {
  seedContent, realRoster, LEGACY_SCENE_DEFAULTS, LEGACY_DESIGN_SETS, LEGACY_TEAM_COLORS, ENDING_CREDITS,
  interleave, KART_SHARED_RULE, GESTURE_SEC, GESTURE_POINTS, GESTURE_NAV, GESTURE_RULES, GESTURE_STEPS,
  FINAL_EVIDENCE, FINAL_EVIDENCE_IDS, FINAL_UNLOCKS, FINAL_RULES, FINAL_STEPS, FINAL_NAV, FINAL_QUESTIONS, CULPRIT_GAME, CULPRIT_SCENE,
  FINAL_CHARACTERS, FINAL_GAME_PATCH, FINAL_SCENE_SEC, TOY_TIME, TOY_RANK_BONUS, TOY_RULES, TOY_STEPS, TOY_NAV, KART_NAV, GESTURE_NAV2,
  MON_IMAGES, MON_RULES, MON_STEPS, MON_NAV, MON_SCENE_SEC, monsterSets, monsterQuestions,
  KART_RULES, KART_STEPS, KART_PHONE_BG, KART_START_LEAD, LOGIN_VS_SCENE, LOGIN_VS_OLD, STANDBY_SCENE, LOGIN_LOBBY_SEC, TOY_MISS_SEC, TOY_RULES_OLD, TOY_NAV_OLD, VOL15_SCENE, TOY_SCENE_SEC, KART_SCENE_SEC, GESTURE_SCENE_SEC,
  CASE_GAME, CASE_SCENE_SEC, ENDING_ROLL_SEC, VOL6_SEC,
} = require('./seed');

const ROOT = path.join(__dirname, '..');
const DATA_DIR = process.env.DATA_DIR || path.join(ROOT, 'data');
const MEDIA_DIR = process.env.MEDIA_DIR || path.join(ROOT, 'media');

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function readJSON(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    if (e.code !== 'ENOENT') console.error('[store] 読み込み失敗', file, e.message);
    return fallback;
  }
}

function writeJSONAtomic(file, data) {
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 1));
  fs.renameSync(tmp, file);
}

const newToken = () => crypto.randomBytes(9).toString('base64url');
const newId = (prefix = '') => prefix + crypto.randomBytes(4).toString('hex');

function freshLive() {
  return {
    sceneIndex: 0,
    sceneStartedAt: Date.now(),
    eventStartedAt: null,
    sceneLog: {},
    paused: false,
    phase: 'idle',
    phaseAt: Date.now(),
    qIndex: -1,
    revealIndex: -1,
    lineIndex: 0,
    rankReveal: 0,
    timer: null,
    video: { cmd: 'stop', cmdId: 0, state: 'idle' },
    bgm: { file: '', volume: 0.7, cmdId: 0 },
    fx: null,
    games: {},
    ledger: [],
    missionsDone: {},
    evidenceUnlocked: [],
    notifications: [],
    logins: {},
    loginOrder: [],
    captures: {},
    evo: {},
    stamps: {},
    cue: null, // 進行タイマー画面へのカンペ { id, text, at }
    scheduleBase: null, // リハーサル用：予定時刻の基準（ミリ秒）。null＝時刻表どおり
  };
}

class Store {
  constructor() {
    ensureDir(DATA_DIR);
    ensureDir(MEDIA_DIR);
    this.contentFile = path.join(DATA_DIR, 'content.json');
    this.liveFile = path.join(DATA_DIR, 'live.json');
    this.ledgerLog = path.join(DATA_DIR, 'ledger.jsonl');
    this.secretFile = path.join(DATA_DIR, 'secret.json');
    this.content = readJSON(this.contentFile, null) || seedContent();
    this.live = Object.assign(freshLive(), readJSON(this.liveFile, {}) || {});
    this.starting = true; // 起動時の読み込み中（名簿の入れ替えは起動時だけ）
    this.normalizeContent();
    this.starting = false;
    this.secret = this.loadSecret();
    this._timer = null;
    this.saveNow();
  }

  loadSecret() {
    let s = readJSON(this.secretFile, null) || {};
    let dirty = false;
    if (!s.adminPassword) { s.adminPassword = crypto.randomBytes(4).toString('hex'); dirty = true; }
    // スタッフ用パスワード（進行タイマー・子供カード用。運営画面には入れない）
    if (!s.staffPassword) { s.staffPassword = crypto.randomBytes(3).toString('hex'); dirty = true; }
    if (dirty) writeJSONAtomic(this.secretFile, s);
    if (process.env.ADMIN_PASSWORD) s.adminPassword = process.env.ADMIN_PASSWORD;
    if (process.env.STAFF_PASSWORD) s.staffPassword = process.env.STAFF_PASSWORD;
    return s;
  }

  // 欠けている項目を補完（古いデータや手入力データでも動くように）
  normalizeContent() {
    const c = this.content;
    const seed = seedContent();
    for (const key of Object.keys(seed)) {
      if (c[key] === undefined) c[key] = seed[key];
    }
    c.meta = Object.assign({}, seed.meta, c.meta);
    c.design = Object.assign({}, seed.design, c.design);
    const usedTokens = new Set();
    for (const p of c.participants) {
      if (!p.id) p.id = newId('p');
      if (!p.token || usedTokens.has(p.token)) p.token = newToken();
      usedTokens.add(p.token);
      if (p.competing === undefined) p.competing = true;
      if (!p.role) p.role = 'adult';
    }
    for (const g of c.games) {
      if (!Array.isArray(g.questions)) g.questions = [];
      if (!Array.isArray(g.rules)) g.rules = [];
      if (!Array.isArray(g.unlockEvidence)) g.unlockEvidence = [];
      if (!Array.isArray(g.suspects)) g.suspects = [];
      for (const q of g.questions) {
        if (!q.id) q.id = newId('q');
        if (!q.type) q.type = 'choice';
        if (!Array.isArray(q.options)) q.options = [];
      }
    }
    for (const s of c.scenes) if (!s.id) s.id = newId('s');
    this.upgradeSceneDefaults(seed);
    this.applyOnceUpgrades();
  }

  // 保存済みのデータに1回だけ当てる更新（空欄の項目だけ埋める）。
  // 済んだものは upgradesApplied に記録するので、あとで運営画面で消した値が勝手に戻ることはない。
  applyOnceUpgrades() {
    const c = this.content;
    if (!Array.isArray(c.upgradesApplied)) c.upgradesApplied = [];
    for (const u of ONCE_UPGRADES) {
      if (c.upgradesApplied.includes(u.id)) continue;
      // run が false を返したら「今は当てない」（本番の進行中など）。次に読み込んだときにもう一度試す
      try { if (u.run(c, this) === false) continue; } catch (e) { console.error('[store] 更新失敗', u.id, e.message); }
      c.upgradesApplied.push(u.id);
    }
  }

  // 初期値が変わった場面：保存済みの値が「以前の初期値のまま」の項目だけ新しい初期値にする。
  // 運営画面で書き換えた項目や、以前の名前の動画を media に置いている場合はそのまま。
  upgradeSceneDefaults(seed) {
    const now = new Map(seed.scenes.map((s) => [s.id, s]));
    const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
    for (const s of this.content.scenes) {
      const old = LEGACY_SCENE_DEFAULTS[s.id];
      const cur = now.get(s.id);
      if (!old || !cur) continue;
      for (const k of Object.keys(old)) {
        if (!same(s[k], old[k])) continue;
        if (k === 'video' && fs.existsSync(path.join(MEDIA_DIR, old.video))) continue;
        s[k] = cur[k];
      }
    }
    const d = this.content.design;
    for (const set of LEGACY_DESIGN_SETS) {
      for (const [k, old] of Object.entries(set)) {
        if (String(d[k] || '').toLowerCase() === old) d[k] = seed.design[k];
      }
    }
  }

  saveSoon() {
    if (this._timer) return;
    this._timer = setTimeout(() => {
      this._timer = null;
      this.saveNow();
    }, 400);
  }

  saveNow() {
    try {
      writeJSONAtomic(this.contentFile, this.content);
      writeJSONAtomic(this.liveFile, this.live);
    } catch (e) {
      console.error('[store] 保存失敗', e.message);
    }
  }

  appendLedgerLog(entry) {
    try {
      fs.appendFileSync(this.ledgerLog, JSON.stringify(entry) + '\n');
    } catch (e) {
      console.error('[store] ledger log 失敗', e.message);
    }
  }

  resetLive() {
    // 本番前のリハーサル後などに使う。content（企画データ）は保持。
    const backup = path.join(DATA_DIR, `live-backup-${Date.now()}.json`);
    try { writeJSONAtomic(backup, this.live); } catch (e) { /* noop */ }
    this.live = freshLive();
    this.saveNow();
  }

  resetContent() {
    const backup = path.join(DATA_DIR, `content-backup-${Date.now()}.json`);
    try { writeJSONAtomic(backup, this.content); } catch (e) { /* noop */ }
    this.content = seedContent();
    this.normalizeContent();
    this.saveNow();
  }
}

// 本番の名簿（lib/data/roster.json）を保存済みのデータに入れる（1回だけ）。
// ・名簿ファイルがない → 何もしない（false を返し、置かれたあとの起動で入れる）
// ・本番の名前が1人もいない（サンプルの「エージェントA1…」など）→ 名簿ごと入れ替える。
//   並び順ごとに ID・ログイン用の鍵・エージェント番号を引き継ぐので、ログイン中のスマホもそのまま使える
// ・本番の名前が入っている（名簿ファイルを読み込み済みなど）→ 人は変えず、写真のない人に写真、代表者のいないチームに代表者を入れるだけ
// ・本番の進行中（ロビー以外を進めている最中）は入れ替えない（false を返し、次の起動で入れる）
// ・入れ替えは起動時だけ（運営画面で保存した直後などに、名簿が勝手に変わらないように）
// 子供と「一緒に参戦する大人」（名簿の parent ＝ 大人の名前。同じチームの大人だけ）。運営が決めた組み合わせは変えない
function linkParent(c, p, r) {
  if (!p || !r || p.role !== 'child' || !r.parent || p.parentId) return;
  const par = (c.participants || []).find((x) => x.name === r.parent && x.teamId === p.teamId && x.role !== 'child');
  if (par) p.parentId = par.id;
}
function applyRealRoster(c, live, starting) {
  const R = realRoster();
  if (!R) return false;
  const L = live || {};
  const has = (f) => !!f && fs.existsSync(path.join(MEDIA_DIR, path.basename(String(f))));
  if (!Array.isArray(c.participants)) c.participants = [];
  if (!Array.isArray(c.teams)) c.teams = [];
  const realNames = new Set(R.map((r) => r.name));
  const seedTeams = seedContent().teams;
  const validLeader = (t) => t.leaderId && c.participants.some((p) => p.id === t.leaderId && p.teamId === t.id && p.role !== 'child' && p.competing !== false);
  if (c.participants.some((p) => realNames.has(p.name))) {
    for (const r of R) {
      const st = seedTeams.find((t) => t.id === r.teamId) || {};
      const p = c.participants.find((x) => x.name === r.name
        && c.teams.some((t) => t.id === x.teamId && (t.name === st.name || t.id === r.teamId)));
      if (!p) continue;
      if (r.photo && !has(p.photo) && has(r.photo)) p.photo = r.photo;
      linkParent(c, p, r);
      const t = c.teams.find((x) => x.id === p.teamId);
      if (r.leader && t && !validLeader(t) && p.role !== 'child' && p.competing !== false) t.leaderId = p.id;
    }
    return true;
  }
  const rehearsal = L.rehearsal && L.rehearsal.on;
  const running = Number(L.sceneIndex) > 0 && !rehearsal && Date.now() - Number(L.sceneStartedAt || 0) < 3 * 3600 * 1000;
  if (running || !starting) return false;
  // チーム：同じ名前のチーム → 同じ ID のチーム → 初期値の順に使う（色・事業部などはそのまま）
  const teams = seedTeams.map((st) => {
    const t = c.teams.find((x) => x.name === st.name) || c.teams.find((x) => x.id === st.id) || { ...st };
    t.name = st.name;
    if (!t.division) t.division = st.division;
    t.leaderId = '';
    return t;
  });
  const teamOf = {};
  seedTeams.forEach((st, i) => { teamOf[st.id] = teams[i]; });
  const old = c.participants;
  const usedIds = new Set();
  const usedAgents = new Set();
  const people = R.map((r, i) => {
    const o = old[i] || {};
    let id = o.id && !usedIds.has(o.id) ? o.id : r.id;
    if (usedIds.has(id) || (id !== o.id && old.some((x, k) => k !== i && x.id === id))) id = newId('p');
    usedIds.add(id);
    let agentId = o.agentId && !usedAgents.has(o.agentId) ? o.agentId : '';
    for (let n = i + 1; !agentId || usedAgents.has(agentId); n++) agentId = 'LV-' + String(n).padStart(3, '0');
    usedAgents.add(agentId);
    return {
      id, token: o.token || newToken(), agentId, name: r.name, teamId: teamOf[r.teamId].id,
      role: r.role, competing: r.competing, title: '', avatar: '', photo: has(r.photo) ? r.photo : '',
    };
  });
  people.forEach((p, i) => linkParent({ participants: people }, p, R[i]));
  for (const t of teams) {
    const r = R.find((x) => x.leader && teamOf[x.teamId] === t);
    const p = r && people[R.indexOf(r)];
    t.leaderId = p ? p.id : '';
  }
  c.teams = teams;
  c.participants = people;
  return true;
}

// 1回だけの更新。id は変えないこと（変えると、もう一度当たる）
// 本番の進行中（3時間以内に始めた場面）が、これらのゲームのどれかの「回答中〜答え合わせ」なら true（その間はゲームの中身を書き換えない）
// 説明（intro）・結果（result）の間なら書き換えてよい（リハーサルの途中で止めたままのデータでも更新が当たるように）
const ACTIVE_PHASES = ['play', 'question', 'memory', 'closed', 'reveal', 'review'];
function playingNow(c, store, gameIds) {
  const L = (store && store.live) || {};
  const idx = Number(L.sceneIndex) || 0;
  const cur = (c.scenes || [])[idx];
  const recent = Date.now() - Number(L.sceneStartedAt || 0) < 3 * 3600 * 1000;
  return !!(cur && idx > 0 && recent && gameIds.includes(cur.gameId) && ACTIVE_PHASES.includes(L.phase));
}
const clone = (x) => JSON.parse(JSON.stringify(x));
// FINAL MISSION を「4つのステージ」にする（手がかり・容疑者・解説）。容疑者のキャラクターがなければ足す
function applyFinalStages(c) {
  const fx = (c.games || []).find((x) => x.id === 'g_filex');
  if (fx) {
    Object.assign(fx, clone(FINAL_GAME_PATCH), { rules: FINAL_RULES.slice(), steps: clone(FINAL_STEPS), questions: clone(FINAL_QUESTIONS) });
    fx.navigator = { ...(fx.navigator || {}), characterId: 'commander', text: FINAL_NAV };
  }
  const chars = Array.isArray(c.characters) ? c.characters : (c.characters = []);
  for (const ch of FINAL_CHARACTERS) if (!chars.some((x) => x.id === ch.id)) chars.push(clone(ch));
  const cg = (c.games || []).find((x) => x.id === 'g_culprit');
  if (cg) {
    cg.navigator = { ...(cg.navigator || {}), ...clone(CULPRIT_GAME.navigator) };
    const q = (cg.questions || []).find((x) => x.id === 'culprit_q1');
    if (q) q.prompt = CULPRIT_GAME.questions[0].prompt;
  }
}

const ONCE_UPGRADES = [
  {
    // AIハヤトの画像（hayato.png）と、MISSION 02 のスタート時の BGM（bgm_kart_start.mp3）
    id: '2026-12-20-hayato-kart-start',
    run(c) {
      const h = (c.characters || []).find((x) => x.id === 'hayato');
      if (h && !h.image) h.image = 'hayato.png';
      const k = (c.games || []).find((g) => g.id === 'g_kart');
      if (k && !k.startBgm) k.startBgm = 'bgm_kart_start.mp3';
    },
  },
  {
    // 本番ルール：WANTED はポイント表示・チーム戦は代表者のスマホだけ・子供はチームのポイントだけ・
    // ランキングは1位から公開・最終ランキングの前で自動進行を止める（本番スタートから約60分のかたまり）
    id: '2026-12-20-rules-60min',
    run(c) {
      const m = c.meta || (c.meta = {});
      if (Number(m.wantedRate) === 1000000 && m.wantedUnit === '円') { m.wantedRate = 1; m.wantedUnit = 'COIN'; }
      if (!m.teamSubmit || m.teamSubmit === 'any') m.teamSubmit = 'leader';
      if (m.includeChildrenInTeam !== false) m.includeChildrenInTeam = false;
      if (m.childrenIndividual === undefined) m.childrenIndividual = false;
      // MISSION 01（間違い探し）：チーム全員が丸を付けられる（提出は代表者）・判定の円を指で押せる広さに
      const toy = (c.games || []).find((g) => g.id === 'g_toy');
      if (toy) {
        if (toy.teamDraft === undefined) toy.teamDraft = 'all';
        if (toy.tapTolerance === undefined) toy.tapTolerance = 1.6;
        const rules = Array.isArray(toy.rules) ? toy.rules : [];
        const i1 = rules.indexOf('右の絵だけをタップ。チーム全員のマークが共有される');
        if (i1 >= 0) rules[i1] = '右の絵だけをタップ。チームのみんなが丸を付けられ、全員のスマホに共有される';
        const i2 = rules.indexOf('マークは最大10個。代表者が確定して提出');
        if (i2 >= 0) rules[i2] = '丸は最大10個。代表者が確定して提出（時間切れのときはその時点の丸で自動提出）';
      }
      for (const s of c.scenes || []) {
        if (s.type === 'ranking' && s.stepReveal && !s.revealOrder) s.revealOrder = 'top';
        if (s.id === 's17' && s.type === 'ranking' && s.manualStart === undefined) s.manualStart = true;
      }
    },
  },
  {
    // ミッション中の会場画面の背景動画：MISSION 01 は bg_toy.mp4、MISSION 04 は bg_monster.mp4（入っていなければ）
    id: '2026-12-21-bg-video',
    run(c) {
      for (const [id, file] of [['g_toy', 'bg_toy.mp4'], ['g_monster', 'bg_monster.mp4']]) {
        const g = (c.games || []).find((x) => x.id === id);
        if (!g || g.bgVideo) continue;
        g.bgVideo = file;
        if (!g.bgVideoWhen) g.bgVideoWhen = 'play';
        if (g.bgVideoOpacity === undefined) g.bgVideoOpacity = 0.75;
      }
    },
  },
  {
    // 本番の名簿（名前・チーム・代表者・キャラ画像）を入れる（lib/data/roster.json があるとき）
    id: '2026-12-21-real-roster',
    run(c, store) { return applyRealRoster(c, store && store.live, !!(store && store.starting)); },
  },
  {
    // エンディングを、黒い画面に文字が流れるエンドロールに（動画なし・曲 bgm_ending.mp3 を1回だけ）
    id: '2026-12-21-ending-roll',
    run(c) {
      for (const s of c.scenes || []) {
        if (s.type !== 'ending') continue;
        if (s.video === 'ending.mp4') s.video = '';
        if (!s.bgm) s.bgm = 'bgm_ending.mp3';
        if (s.bgmLoop === undefined) s.bgmLoop = false;
        if (s.rollSec === undefined) s.rollSec = 0;
        if (!Array.isArray(s.credits)) s.credits = ENDING_CREDITS.slice();
        if (Number(s.duration) === 180) s.duration = 230;
      }
    },
  },
  {
    // MISSION 02 の背景動画（bg_kart.mp4）。運営画面で別の動画を選んでいればそのまま
    id: '2026-12-21-bg-kart',
    run(c) {
      const g = (c.games || []).find((x) => x.id === 'g_kart');
      if (!g || g.bgVideo) return;
      g.bgVideo = 'bg_kart.mp4';
      if (!g.bgVideoWhen) g.bgVideoWhen = 'play';
      if (g.bgVideoOpacity === undefined) g.bgVideoOpacity = 0.75;
    },
  },
  {
    // MISSION 04：会場画面は指示とタイマーだけ（盤面・問題・答え合わせはスマホ）。盤面を覚える時間は 60秒 → 40秒。
    // 個人戦（MISSION 02・04）のルールに「お子さんは誰かと一緒に」。運営画面で書き換えた文はそのまま
    id: '2026-12-21-m4-clock-40',
    run(c) {
      const KID = 'お子さんは、おうちの人など誰かと一緒にやってね';
      const m = (c.games || []).find((x) => x.id === 'g_monster');
      if (m) {
        if (m.screenClockOnly === undefined) m.screenClockOnly = true;
        if (m.memory && Number(m.memory.duration) === 60) m.memory.duration = 40;
        const R = {
          '個人戦・10分（説明45秒＋3セット×3分＋結果15秒）': '個人戦・約9分（説明45秒＋3セット×2分40秒＋結果15秒）',
          '盤面（5×6マス）を60秒で記憶。スクリーンとスマホに表示': '盤面（5×6マス）を40秒で記憶。盤面と問題はスマホに表示',
          '各セットの最後に20秒の答え合わせ': '各セットの最後に20秒の答え合わせ（スマホ）',
        };
        if (Array.isArray(m.rules)) m.rules = m.rules.map((r) => R[r] || r);
        if (m.navigator && m.navigator.text === '盤面を60秒で覚えてね。消えたら10問、各10秒！ 名前を覚えるだけで大丈夫だよ。') m.navigator.text = '盤面を40秒で覚えてね。消えたら10問、各10秒！ 名前を覚えるだけで大丈夫だよ。';
        for (const st of m.steps || []) if (st.set !== undefined && Number(st.sec) === 180) st.sec = 160;
        for (const sc of c.scenes || []) if (sc.gameId === 'g_monster' && Number(sc.duration) === 600) sc.duration = 540;
      }
      for (const id of ['g_kart', 'g_monster']) {
        const g = (c.games || []).find((x) => x.id === id);
        if (g && Array.isArray(g.rules) && !g.rules.some((r) => String(r).includes('お子さん'))) g.rules.push(KID);
      }
    },
  },
  {
    // 中間ストーリーをなくす（使わないことになったため）。その場面で出していた証拠 E-07（時系列の矛盾）は、
    // 次のストーリー（Vol.4）の始めに出す。中間ストーリーを表示している最中なら、あとで（次に読み込んだとき）
    id: '2026-12-21-no-mid-story',
    run(c, store) {
      const scenes = c.scenes || [];
      const i = scenes.findIndex((s) => s.type === 'story' && (s.video === 'mid_story.mp4' || s.title === '中間ストーリー' || (s.id === 's09' && s.video === 'V04.mp4')));
      if (i < 0) return true;
      const L = (store && store.live) || {};
      const at = Number(L.sceneIndex) || 0;
      if (at === i && at > 0) return false;
      const [mid] = scenes.splice(i, 1);
      if (at > i) L.sceneIndex = at - 1;
      // 中間ストーリーで止まっていた BGM（ミッションの曲）が、次の中間発表で流れ続けないように、次の場面で止める
      const after = scenes[i];
      if (mid.bgm === 'none' && after && after.type !== 'game' && !after.bgm) after.bgm = 'none';
      const ev = (mid.unlockEvidence || []).filter((id) => !scenes.some((s) => (s.unlockEvidence || []).includes(id)));
      if (ev.length) {
        const nx = scenes.slice(i).find((s) => s.type === 'story') || scenes[i];
        if (nx) nx.unlockEvidence = [...(nx.unlockEvidence || []), ...ev];
      }
      const e7 = (c.evidence || []).find((e) => e.id === 'E-07');
      if (e7 && e7.source === '中間ストーリー') e7.source = 'ログ照合';
      return true;
    },
  },
  {
    // HR（東京一家）の問題を入れる：MISSION 01 の公園の絵（10か所）と MISSION 02 の4択70問（50問＋予備20問）。
    // 東京一家の事業部を CR → HR に。MISSION 01 に「丸を付けたらチーム全員15秒待つ」（あてずっぽう防止）。
    // MISSION 01・02 の最中なら、あとで（次に読み込んだとき）。運営画面で書き換えた値・文はそのまま
    id: '2026-12-21-hr-division',
    run(c, store) {
      const games = c.games || [];
      const toy = games.find((g) => g.id === 'g_toy');
      const kart = games.find((g) => g.id === 'g_kart');
      const L = (store && store.live) || {};
      const cur = (c.scenes || [])[Number(L.sceneIndex) || 0];
      const recent = Date.now() - Number(L.sceneStartedAt || 0) < 3 * 3600 * 1000;
      if (cur && (cur.gameId === 'g_toy' || cur.gameId === 'g_kart') && Number(L.sceneIndex) > 0 && recent) return false;
      const seed = seedContent();
      const sg = (id) => seed.games.find((g) => g.id === id) || { questions: [] };
      const addHR = (g, from) => {
        if (!g) return;
        if (!Array.isArray(g.questions)) g.questions = [];
        if (g.questions.some((q) => q.division === 'HR')) return;
        for (const q of from.questions) if (q.division === 'HR' && !g.questions.some((x) => x.id === q.id)) g.questions.push(JSON.parse(JSON.stringify(q)));
      };
      addHR(toy, sg('g_toy'));
      addHR(kart, sg('g_kart'));
      const t = (c.teams || []).find((x) => x.name === '東京一家') || (c.teams || []).find((x) => x.id === 'tA');
      if (t && (!t.division || t.division === 'CR')) t.division = 'HR';
      const R = {
        'CR・アライアンスは、それぞれ自分の事業部の絵': 'CR・アライアンス・HR は、それぞれ自分の事業部の絵',
        'CR・アライアンスは、それぞれ自分の事業部の問題': 'CR・アライアンス・HR は、それぞれ自分の事業部の問題',
      };
      for (const g of [toy, kart]) if (g && Array.isArray(g.rules)) g.rules = g.rules.map((r) => R[r] || r);
      if (toy) {
        if (toy.tapCooldownSec === undefined) {
          toy.tapCooldownSec = 15;
          const rules = Array.isArray(toy.rules) ? toy.rules : (toy.rules = []);
          const COOL = '丸を1つ付けたら、チームの全員が15秒間は次の丸を付けられない（あてずっぽう防止）';
          if (!rules.includes(COOL)) {
            const i = rules.findIndex((r) => String(r).startsWith('右の絵だけをタップ'));
            rules.splice(i >= 0 ? i + 1 : rules.length, 0, COOL);
          }
        }
      }
      return true;
    },
  },
  {
    // チームの紋章（東京一家＝桜・福岡BOYZ＝巴・AAガールズ＝鳳凰）と、紋章に合わせたチームの色（以前の初期色のときだけ）
    id: '2026-12-21-team-emblems',
    run(c) {
      const seedTeams = seedContent().teams;
      for (const st of seedTeams) {
        const t = (c.teams || []).find((x) => x.name === st.name) || (c.teams || []).find((x) => x.id === st.id);
        if (!t) continue;
        if (!t.logo) t.logo = st.logo;
        const nc = LEGACY_TEAM_COLORS[String(t.color || '').toLowerCase()];
        if (nc) t.color = nc;
      }
      // AIハヤトの丸枠（以前の水色）も金に
      const hy = (c.characters || []).find((x) => x.id === 'hayato');
      if (hy && String(hy.color || '').toLowerCase() === '#58d3ff') hy.color = '#d6b46a';
    },
  },
  {
    // リハーサルの修正①：MISSION 02 の問題は全チーム共通（CR・アライアンス・HR の問題を混ぜて出す）。
    // チームの事業部が空のときは、チーム名から補う（MISSION 01 の間違い探しは事業部ごとの絵のまま）
    id: '2026-12-22-kart-shared',
    run(c, store) {
      if (playingNow(c, store, ['g_kart'])) return false;
      const g = (c.games || []).find((x) => x.id === 'g_kart');
      if (g) {
        const qs = Array.isArray(g.questions) ? g.questions : [];
        if (qs.some((q) => q.division)) {
          const divs = ['CR', 'Alliance', 'HR'];
          const lists = divs.map((d) => qs.filter((q) => q.division === d));
          lists.push(qs.filter((q) => !divs.includes(q.division)));
          g.questions = interleave(lists);
          for (const q of g.questions) delete q.division;
        }
        g.shuffle = true;
        if (g.screenClockOnly === undefined) g.screenClockOnly = true;
        const OLD = ['CR・アライアンス・HR は、それぞれ自分の事業部の問題', 'CR・アライアンスは、それぞれ自分の事業部の問題'];
        if (Array.isArray(g.rules)) {
          g.rules = g.rules.map((r) => (OLD.includes(r) ? KART_SHARED_RULE : r));
          if (!g.rules.includes(KART_SHARED_RULE)) g.rules.splice(Math.min(1, g.rules.length), 0, KART_SHARED_RULE);
        }
      }
      const BY_NAME = { 東京一家: 'HR', 福岡BOYZ: 'Alliance', AAガールズ: 'CR' };
      for (const t of c.teams || []) if (!t.division && BY_NAME[t.name]) t.division = BY_NAME[t.name];
      return true;
    },
  },
  {
    // リハーサルの修正②：MISSION 03 は秘密兵器10個を全部使う（1問30秒・正解10 COIN・10問で最大100）。
    // 子供はスマホを使わない（演じる道具と順番はイベント前に子供に伝える）
    id: '2026-12-22-gesture-10',
    run(c, store) {
      if (playingNow(c, store, ['g_gesture'])) return false;
      const g = (c.games || []).find((x) => x.id === 'g_gesture');
      if (g) {
        for (const q of g.questions || []) { q.spare = false; q.points = GESTURE_POINTS; q.time = 0; }
        g.questionTime = GESTURE_SEC;
        g.rules = GESTURE_RULES.slice();
        g.steps = clone(GESTURE_STEPS);
        g.navigator = { ...(g.navigator || {}), characterId: (g.navigator && g.navigator.characterId) || 'hayato', text: GESTURE_NAV2 };
      }
      const s = (c.scenes || []).find((x) => x.gameId === 'g_gesture');
      if (s && (Number(s.duration) || 0) < 470) s.duration = 470;
      if (c.meta && c.meta.childrenPhones === undefined) c.meta.childrenPhones = false;
      return true;
    },
  },
  {
    // リハーサルの修正④：FINAL MISSION を作り直し（CASE 1222「消えた豪華景品と完全犯罪」・黒幕は AI HAYATO）。
    // 捜査資料8点を入れ替え・チームで4問 → 続けて「犯人の特定」（一人ひとりが名前を入力）の場面を足す。
    // 以前の「証拠ファイル」の場面（S-07）は Vol.5 の映像と同じ内容なので外す
    id: '2026-12-22-final-hayato',
    run(c, store) {
      if (playingNow(c, store, ['g_filex', 'g_culprit'])) return false;
      const L = (store && store.live) || {};
      const curScene = (c.scenes || [])[Number(L.sceneIndex) || 0];
      // 捜査資料（運営画面で入れた画像はそのまま）
      const ev = Array.isArray(c.evidence) ? c.evidence : (c.evidence = []);
      for (const ne of FINAL_EVIDENCE) {
        const e = ev.find((x) => x.id === ne.id);
        if (e) Object.assign(e, { ...clone(ne), image: e.image || ne.image });
        else ev.push(clone(ne));
      }
      // 任務ごとに手に入る資料
      for (const [gid, ids] of Object.entries(FINAL_UNLOCKS)) {
        const g = (c.games || []).find((x) => x.id === gid);
        if (g) g.unlockEvidence = ids.slice();
      }
      // FINAL MISSION（4つのステージ）
      applyFinalStages(c);
      // 犯人の特定（個人・文字入力）
      if (!(c.games || []).some((x) => x.id === 'g_culprit')) {
        const i = (c.games || []).findIndex((x) => x.id === 'g_filex');
        c.games.splice(i >= 0 ? i + 1 : c.games.length, 0, clone(CULPRIT_GAME));
      }
      // 場面：S-07 証拠ファイルを外す・FINAL MISSION の始めに資料8点・続けて「犯人の特定」
      const scenes = c.scenes || [];
      const ei = scenes.findIndex((x) => x.id === 's14' && x.type === 'evidence');
      if (ei >= 0 && scenes[ei] !== curScene) {
        scenes.splice(ei, 1);
        if (store && store.live && Number(store.live.sceneIndex) > ei) store.live.sceneIndex = Number(store.live.sceneIndex) - 1;
      }
      for (const x of scenes) {
        if ((x.id === 's02' || x.id === 's11') && Array.isArray(x.unlockEvidence)) x.unlockEvidence = x.unlockEvidence.filter((id) => !['E-01', 'E-07'].includes(id));
      }
      const fs15 = scenes.find((x) => x.gameId === 'g_filex');
      if (fs15) {
        fs15.unlockEvidence = FINAL_EVIDENCE_IDS.slice();
        if ([600, 565].includes(Number(fs15.duration))) fs15.duration = FINAL_SCENE_SEC;
      }
      if (!scenes.some((x) => x.gameId === 'g_culprit')) {
        const fi = scenes.findIndex((x) => x.gameId === 'g_filex');
        if (fi >= 0) {
          scenes.splice(fi + 1, 0, { ...clone(CULPRIT_SCENE), id: scenes.some((x) => x.id === CULPRIT_SCENE.id) ? CULPRIT_SCENE.id + '_' + Date.now().toString(36) : CULPRIT_SCENE.id });
          if (store && store.live && Number(store.live.sceneIndex) > fi) store.live.sceneIndex = Number(store.live.sceneIndex) + 1;
        }
      }
      // キャラクターと任務の文言（FILE X の話を外す）
      const cm = (c.characters || []).find((x) => x.id === 'commander');
      if (cm && /FILE X/.test(cm.description || '')) cm.description = 'Vol.1 で任務を指示する。最後に黒幕を取り調べる。';
      const hy = (c.characters || []).find((x) => x.id === 'hayato');
      if (hy && /H-01/.test(hy.role || '')) hy.role = '案内AI（SYS-0318）';
      const mi = (c.missions || []).find((x) => x.id === 'mi2');
      if (mi && /FILE X/.test(mi.title || '')) mi.title = '合言葉「景品は無事」を誰かに言わせろ';
      return true;
    },
  },
  {
    // リハーサル2回目の修正：
    //  ・MISSION 01：捜索 5分30秒 → 4分。チーム順位ボーナス（見つけた数 → 先に提出した順）1位30・2位20・3位10
    //  ・MISSION 04：3セット（ウォーミングアップ 3×3 画像つき／名前だけ 5×6／盤面うめ 5×6 画像つき）・画像を同梱
    //  ・FINAL MISSION：4つのステージ（手がかり・容疑者がシロになる演出）
    //  ・Vol.1（オープニング修正版）は 1分30秒
    //  ・AIハヤトの「匂わせ」のせりふ（各ミッションの案内）
    id: '2026-12-22-rehearsal2',
    run(c, store) {
      if (playingNow(c, store, ['g_toy', 'g_monster', 'g_filex', 'g_culprit'])) return false;
      const game = (id) => (c.games || []).find((x) => x.id === id);
      const scene = (gid) => (c.scenes || []).find((x) => x.gameId === gid);
      const setNav = (g, oldTexts, text) => {
        if (!g) return;
        const cur = (g.navigator && g.navigator.text) || '';
        if (!cur || oldTexts.includes(cur)) g.navigator = { ...(g.navigator || {}), characterId: (g.navigator && g.navigator.characterId) || 'hayato', text };
      };
      // MISSION 01
      const toy = game('g_toy');
      if (toy) {
        toy.timeLimit = TOY_TIME;
        if (!Array.isArray(toy.rankBonus)) toy.rankBonus = TOY_RANK_BONUS.slice();
        toy.rules = TOY_RULES.slice();
        toy.steps = clone(TOY_STEPS);
        setNav(toy, ['左と右の絵をくらべて、右の絵の違うところをタップしてね。チームのみんなのマークは共有されるよ！'], TOY_NAV);
      }
      const s04 = scene('g_toy');
      if (s04 && [420, 495].includes(Number(s04.duration))) s04.duration = 330;
      // MISSION 02・03 の案内（匂わせ）
      setNav(game('g_kart'), ['スマホに次々と出るクイズに答えてね。まちがえると3秒ストップしちゃうから気をつけて！'], KART_NAV);
      const ges = game('g_gesture');
      if (ges && ges.navigator && ges.navigator.text === GESTURE_NAV) ges.navigator.text = GESTURE_NAV2;
      // MISSION 03 の背景動画（ゲーム中だけ）
      if (ges && !ges.bgVideo) Object.assign(ges, { bgVideo: 'bg_gesture.mp4', bgVideoWhen: 'play', bgVideoOpacity: 0.6 });
      // MISSION 04
      const mon = game('g_monster');
      if (mon) {
        const userImgs = (mon.memory && mon.memory.images) || {};
        mon.memory = { ...(mon.memory || {}), duration: 40, reviewTime: 20, onPhones: true, images: { ...MON_IMAGES, ...userImgs }, sets: monsterSets() };
        mon.questions = monsterQuestions();
        Object.assign(mon, { totalPoints: 0, pointsPerCorrect: 0, questionTime: 10, autoAdvance: true, screenClockOnly: true, rules: MON_RULES.slice(), steps: clone(MON_STEPS) });
        if (!mon.title || mon.title === 'モンスター研究所') mon.title = 'ポケモン記憶チャレンジ';
        if (!mon.subtitle || mon.subtitle === '盤面を記憶して答えろ') mon.subtitle = '3つのセットで記憶力を試せ';
        setNav(mon, ['盤面を40秒で覚えてね。消えたら10問、各10秒！ 名前を覚えるだけで大丈夫だよ。'], MON_NAV);
      }
      const s12 = scene('g_monster');
      if (s12 && Number(s12.duration) === 540) s12.duration = MON_SCENE_SEC;
      // FINAL MISSION
      applyFinalStages(c);
      const s15 = scene('g_filex');
      if (s15 && [600, 565].includes(Number(s15.duration))) s15.duration = FINAL_SCENE_SEC;
      // Vol.1（オープニング修正版・1分30秒）
      const s02 = (c.scenes || []).find((x) => x.id === 's02');
      if (s02 && s02.video === 'vol1.mp4' && Number(s02.duration) === 180) s02.duration = 90;
      return true;
    },
  },
  {
    // 子供3人の写真と「一緒に参戦する大人」（あいと＝前田社長・しゅうと＝中倉・おうせい＝小田）
    id: '2026-12-22-kids-with-parent',
    run(c) {
      const R = realRoster();
      if (!R) return false;
      const has = (f) => !!f && fs.existsSync(path.join(MEDIA_DIR, path.basename(String(f))));
      for (const r of R.filter((x) => x.role === 'child')) {
        const st = (seedContent().teams || []).find((t) => t.id === r.teamId) || {};
        const p = (c.participants || []).find((x) => x.name === r.name && x.role === 'child'
          && (c.teams || []).some((t) => t.id === x.teamId && (t.name === st.name || t.id === r.teamId)));
        if (!p) continue;
        if (r.photo && !has(p.photo) && has(r.photo)) p.photo = r.photo;
        linkParent(c, p, r);
      }
      return true;
    },
  },
  {
    // 最終調整：オープニングのあと「ログイン＆部隊紹介」（QR つき）→ Vol.1.5（MISSION 01 の説明の映像）→ MISSION 01。
    // ミッションの説明は映像でするので、システムのルールは短く・説明の時間も短く。MISSION 02 はスマホにも背景動画。
    // FINAL MISSION は1ステージ2分＋正解発表のときの AIハヤト のひとこと
    id: '2026-12-22-final-polish',
    run(c, store) {
      if (playingNow(c, store, ['g_toy', 'g_kart', 'g_gesture', 'g_monster', 'g_filex', 'g_culprit'])) return false;
      const scenes = c.scenes || (c.scenes = []);
      const game = (id) => (c.games || []).find((x) => x.id === id);
      const scene = (gid) => scenes.find((x) => x.gameId === gid);
      // ログイン＆部隊紹介
      const vs = scenes.find((x) => x.id === 's03' && x.type === 'vs') || scenes.find((x) => x.type === 'vs');
      if (vs) {
        if (!vs.title || vs.title === '部隊紹介') vs.title = LOGIN_VS_SCENE.title;
        if (!vs.bgm) vs.bgm = LOGIN_VS_SCENE.bgm; // 空欄だと Vol.1 で止めた曲のまま無音
        if (Number(vs.duration) === 60) vs.duration = LOGIN_VS_SCENE.duration;
        vs.joinQr = true;
        if (!vs.navigator || vs.navigator === '3つの部隊がそろいました。任務開始です！') vs.navigator = LOGIN_VS_SCENE.navigator;
      }
      // Vol.1.5（MISSION 01 の説明）を MISSION 01 の直前に
      if (!scenes.some((x) => x.id === VOL15_SCENE.id || x.video === VOL15_SCENE.video)) {
        const ti = scenes.findIndex((x) => x.gameId === 'g_toy');
        const at = ti >= 0 ? ti : (vs ? scenes.indexOf(vs) + 1 : scenes.length);
        scenes.splice(at, 0, clone(VOL15_SCENE));
        if (store && store.live && Number(store.live.sceneIndex) > 0 && Number(store.live.sceneIndex) >= at) store.live.sceneIndex = Number(store.live.sceneIndex) + 1;
      }
      // ミッションの説明は短く（ルールの文と説明の秒数）
      const toy = game('g_toy');
      if (toy) Object.assign(toy, { rules: TOY_RULES.slice(), steps: clone(TOY_STEPS) });
      const kart = game('g_kart');
      if (kart) {
        Object.assign(kart, { rules: KART_RULES.slice(), steps: clone(KART_STEPS) });
        if (!kart.phoneBgVideo) kart.phoneBgVideo = KART_PHONE_BG;
      }
      const ges = game('g_gesture');
      if (ges) Object.assign(ges, { rules: GESTURE_RULES.slice(), steps: clone(GESTURE_STEPS) });
      const mon = game('g_monster');
      if (mon) Object.assign(mon, { rules: MON_RULES.slice(), steps: clone(MON_STEPS) });
      // 場面の長さ（以前の初期値のときだけ）
      for (const [gid, olds, sec] of [['g_toy', [330], TOY_SCENE_SEC], ['g_kart', [300], KART_SCENE_SEC], ['g_gesture', [470], GESTURE_SCENE_SEC], ['g_monster', [555], MON_SCENE_SEC], ['g_filex', [500, 625], FINAL_SCENE_SEC]]) {
        const sc = scene(gid);
        if (sc && olds.includes(Number(sc.duration))) sc.duration = sec;
      }
      // FINAL MISSION（1ステージ2分・AIハヤトのひとこと・早押しボーナス +5・正解発表の前のドラムロール）
      applyFinalStages(c);
      return true;
    },
  },
  {
    // MISSION 01 はスピード戦：タップしたらその場で判定（当たり ○ はチームで共有・はずれ × はチーム全員10秒ストップ）。
    // 全部見つけたら自動で終わり（提出はいらない）。順位は見つけた数 → 早さ
    id: '2026-12-22-toy-instant',
    run(c, store) {
      if (playingNow(c, store, ['g_toy'])) return false;
      const toy = (c.games || []).find((x) => x.id === 'g_toy');
      if (!toy) return true;
      toy.tapInstant = true;
      if (toy.tapCooldownSec == null || Number(toy.tapCooldownSec) === 15) toy.tapCooldownSec = TOY_MISS_SEC;
      const rules = Array.isArray(toy.rules) ? toy.rules : [];
      const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
      if (!rules.length || TOY_RULES_OLD.some((o) => same(o, rules)) || rules.some((x) => /代表者が提出|15秒待ち|提出の早さ/.test(String(x)))) toy.rules = TOY_RULES.slice();
      const cur = (toy.navigator && toy.navigator.text) || '';
      if (!cur || TOY_NAV_OLD.includes(cur)) toy.navigator = { ...(toy.navigator || {}), characterId: (toy.navigator && toy.navigator.characterId) || 'hayato', text: TOY_NAV };
      return true;
    },
  },
  {
    // はじまりの流れ：開始前（待機・QR なし）→「本番スタート」→ Vol.1 → ログイン待機（全員そろったら自動で次へ）→ 部隊紹介（短め）→ Vol.1.5 → MISSION 01。
    // 「システム起動」（曲が届いていない場面）はなくす。進行中の場面は同じ場面を指したまま
    id: '2026-12-22-opening-order',
    run(c, store) {
      const scenes = c.scenes || (c.scenes = []);
      const L = (store && store.live) || {};
      const gi = scenes.findIndex((x) => x.type === 'game');
      const headEnd = gi >= 0 ? gi : scenes.length;
      const head = scenes.slice(0, headEnd);
      const vol1 = head.find((x) => x.id === 's02' && x.type === 'story') || head.find((x) => x.type === 'story' && x.video === 'vol1.mp4');
      if (!vol1) return true; // 運営で作り直したタイムラインはそのまま
      const idx = Number(L.sceneIndex) || 0;
      const cur = scenes[idx];
      // 本番のオープニングの最中（3時間以内に始めた場面）は並べ替えない（次の起動で当てる）
      const recent = Date.now() - Number(L.sceneStartedAt || 0) < 3 * 3600 * 1000;
      if (cur && idx > 0 && head.includes(cur) && L.eventStartedAt && recent) return false;
      let standby = head.find((x) => x.type === 'lobby' && x.standby);
      const lobby = head.find((x) => x.type === 'lobby' && !x.standby);
      const boot = head.find((x) => x.type === 'story' && x.effect === 'boot' && !x.video && (x.id === 's01' || x.title === 'システム起動'));
      const vs = head.find((x) => x.type === 'vs');
      if (!standby) {
        standby = clone(STANDBY_SCENE);
        if (scenes.some((x) => x.id === standby.id)) standby.id = newId('s');
      }
      const used = new Set([standby, vol1, lobby, vs, boot].filter(Boolean));
      const rest = head.filter((x) => !used.has(x));
      const newHead = [standby, vol1, lobby, vs].filter(Boolean).concat(rest);
      if (lobby) {
        if (Number(lobby.duration) === 300) lobby.duration = LOGIN_LOBBY_SEC;
        if (!lobby.bgm) lobby.bgm = 'bgm_lobby.mp3'; // Vol.1 で曲が止まるので、ここで流し直す
        if (!lobby.navigator || lobby.navigator === 'QRコードを読み取って、エージェント登録をしてね！') lobby.navigator = 'QRコードを読み取って、エージェント登録をしてね！ 全員そろったら自動で次へ進むよ！';
        if (!lobby.note) lobby.note = `全員ログインしたら 6 秒後に自動で部隊紹介へ。そろわなくても ${LOGIN_LOBBY_SEC} 秒で次へ（運営の「次へ」でもすぐ進む）`;
      }
      if (vs) {
        if (!vs.title || LOGIN_VS_OLD.titles.includes(vs.title)) vs.title = LOGIN_VS_SCENE.title;
        if (LOGIN_VS_OLD.durations.includes(Number(vs.duration))) vs.duration = LOGIN_VS_SCENE.duration;
        if (!vs.navigator || LOGIN_VS_OLD.navigators.includes(vs.navigator)) vs.navigator = LOGIN_VS_SCENE.navigator;
        if (!vs.bgm) vs.bgm = LOGIN_VS_SCENE.bgm;
      }
      scenes.splice(0, headEnd, ...newHead);
      if (store && store.live) {
        // 本番前（最初の場面・まだスタートしていない）なら、開始前の待機から。進行中なら同じ場面のまま
        const ni = cur ? scenes.indexOf(cur) : -1;
        store.live.sceneIndex = idx === 0 || !L.eventStartedAt || ni < 0 ? 0 : ni;
      }
      return true;
    },
  },
  {
    // FINAL MISSION を作り直し：2つの場面（チームで4ステージ → 犯人の特定）をやめて、1つの場面に。
    // 地図・資料・6つの謎をスマホに出し、全部解いた人から黒幕の名前を告発（1回だけ・早い順にボーナス）。
    // 前の FINAL MISSION（g_filex・g_culprit）は控えとして残す（タイムラインからは外す）
    id: '2026-12-22-final-case',
    run(c, store) {
      if (playingNow(c, store, ['g_filex', 'g_culprit', 'g_case'])) return false;
      const games = Array.isArray(c.games) ? c.games : (c.games = []);
      const scenes = c.scenes || (c.scenes = []);
      const L = (store && store.live) || null;
      if (!games.some((x) => x.id === 'g_case')) {
        const i = games.findIndex((x) => x.id === 'g_culprit');
        const j = i >= 0 ? i : games.findIndex((x) => x.id === 'g_filex');
        games.splice(j >= 0 ? j + 1 : games.length, 0, clone(CASE_GAME));
      }
      // 資料（運営で書きかえた文はそのまま。前の初期の文のときだけ新しい文に）
      const seedEv = (id) => FINAL_EVIDENCE.find((x) => x.id === id);
      const ev = (id) => (c.evidence || []).find((x) => x.id === id);
      const e7 = ev('E-07');
      if (e7 && typeof e7.detail === 'string' && !e7.detail.includes('申請者メモ') && e7.detail.includes('18:38　景品を選ぶ順位の変更予約')) e7.detail = seedEv('E-07').detail;
      const e8 = ev('E-08');
      if (e8 && typeof e8.detail === 'string' && e8.detail.includes('報告　「景品管理システムで在庫異常')) e8.detail = seedEv('E-08').detail;
      const cur = L ? scenes[Number(L.sceneIndex) || 0] : null;
      // 場面：前の FINAL MISSION → 新しい FINAL MISSION。「犯人の特定」の場面は外す
      const fs = scenes.find((x) => x.type === 'game' && x.gameId === 'g_filex');
      if (fs) {
        fs.gameId = 'g_case';
        fs.duration = CASE_SCENE_SEC;
        fs.unlockEvidence = FINAL_EVIDENCE_IDS.slice();
        if (!fs.bgm) fs.bgm = 'bgm_detective.mp3';
      }
      for (let i = scenes.length - 1; i >= 0; i--) {
        if (scenes[i].type !== 'game' || scenes[i].gameId !== 'g_culprit') continue;
        scenes.splice(i, 1);
      }
      if (L) {
        const ni = cur ? scenes.indexOf(cur) : -1;
        // 外した「犯人の特定」を表示していたときは、FINAL MISSION に
        const at = ni >= 0 ? ni : fs ? scenes.indexOf(fs) : -1;
        L.sceneIndex = at >= 0 ? at : Math.min(Number(L.sceneIndex) || 0, Math.max(0, scenes.length - 1));
        // いまの場面が作り直した FINAL MISSION なら、説明からやり直し
        if (fs && cur && scenes[L.sceneIndex] === fs) { L.phase = 'intro'; L.timer = null; }
      }
      return true;
    },
  },
  {
    // Vol.1 からエンディングまで止まらずに進む。エンディングは最後の映像（Vol.6）のすぐあと。
    // ランキングと表彰は後ほど共有：エンディングのあと、運営が「はじめる」を押してから（部隊 → WANTED → 表彰）。
    // ランキングの途中の「中間発表」はなくす。エンドロールは少し早く（150 秒で流しきる）
    id: '2026-12-22-ending-nonstop',
    run(c, store) {
      const scenes = c.scenes || (c.scenes = []);
      const L = (store && store.live) || null;
      const idx = L ? Number(L.sceneIndex) || 0 : 0;
      const cur = scenes[idx];
      const lastGame = scenes.map((x) => x.type).lastIndexOf('game');
      const ending = scenes.filter((x) => x.type === 'ending').pop();
      if (lastGame < 0 || !ending) return true; // 運営で作り直したタイムラインはそのまま
      // 本番の終わりのほう（最後のミッションのあと）を3時間以内に進めているときは、並べ替えない（次の起動で当てる）
      const recent = L && Date.now() - Number(L.sceneStartedAt || 0) < 3 * 3600 * 1000;
      if (L && idx > lastGame && L.eventStartedAt && recent) return false;
      // 中間発表（最後のミッションより前のランキング）をなくす。いま出している場面なら残す
      for (let i = lastGame - 1; i >= 0; i--) {
        if (scenes[i].type === 'ranking' && scenes[i] !== cur) { scenes.splice(i, 1); }
      }
      const lg = scenes.map((x) => x.type).lastIndexOf('game');
      // エンディングを、最後のミッションのあとの映像（続くストーリー）のすぐあとへ
      let at = lg + 1;
      while (at < scenes.length && scenes[at].type === 'story' && scenes[at] !== ending) at++;
      const ei = scenes.indexOf(ending);
      if (ei !== at && ei > lg) {
        scenes.splice(ei, 1);
        scenes.splice(ei < at ? at - 1 : at, 0, ending);
      }
      // 前の並び（WANTED 最終 → 部隊）のときは、部隊 → WANTED に
      const wi = scenes.findIndex((x) => x.id === 's17' && x.type === 'ranking');
      if (wi >= 0 && scenes[wi + 1] && scenes[wi + 1].id === 's18' && scenes[wi + 1].type === 'ranking') {
        const [w] = scenes.splice(wi, 1);
        scenes.splice(wi + 1, 0, w);
      }
      // 止まるのはエンディングのあとだけ
      const en = scenes.indexOf(ending);
      scenes.forEach((x, i) => {
        if (i === en + 1) x.manualStart = true;
        else if (x.manualStart) x.manualStart = false;
      });
      // 曲：エンディングの曲は1回で終わるので、あとのランキングで流し直す（2つ目からは流しっぱなし）
      const after = scenes.slice(en + 1).filter((x) => x.type === 'ranking' || x.type === 'awards');
      if (after[0] && !after[0].bgm) after[0].bgm = 'bgm_ranking.mp3';
      for (const x of after.slice(1)) if (x.bgm === 'bgm_ranking.mp3') x.bgm = '';
      // エンドロール：少し早く
      if (!(Number(ending.rollSec) > 0)) ending.rollSec = ENDING_ROLL_SEC;
      if (L) {
        const ni = cur ? scenes.indexOf(cur) : -1;
        L.sceneIndex = ni >= 0 ? ni : Math.min(idx, Math.max(0, scenes.length - 1));
      }
      return true;
    },
  },
  {
    // Vol.6（黒幕判明）の修正版：2分15秒 → 1分12秒（場面の長さを合わせる。運営が変えた長さはそのまま）
    id: '2026-12-22-vol6-v2',
    run(c) {
      for (const s of c.scenes || []) if (s.video === 'vol6.mp4' && Number(s.duration) === 135) s.duration = VOL6_SEC;
    },
  },
  {
    // FINAL MISSION をチーム戦に（チームのだれが解いてもよい・告発は代表者がチームで1回）。
    // 謎は、調べないとわからない知識をはさんだ6問に作り直し（捜査12分・ヒント4分／8分・早さボーナス 30／20／10）。
    // 前の謎の資料（初期の文のとき）も新しい謎に合わせる。個人戦で試した記録は消す（COIN も取り消し）
    id: '2026-12-22-final-team',
    run(c, store) {
      if (playingNow(c, store, ['g_case'])) return false;
      const g = (c.games || []).find((x) => x.id === 'g_case');
      if (!g) return true;
      const seed = clone(CASE_GAME);
      Object.assign(g, {
        scope: seed.scope, teamAward: seed.teamAward, teamDraft: seed.teamDraft, subtitle: seed.subtitle,
        timeLimit: seed.timeLimit, wrongLockMs: seed.wrongLockMs, hunt: seed.hunt, rules: seed.rules, steps: seed.steps, questions: seed.questions,
      });
      g.navigator = { ...(g.navigator || {}), characterId: (g.navigator && g.navigator.characterId) || seed.navigator.characterId, text: seed.navigator.text };
      const seedEv = (id) => FINAL_EVIDENCE.find((x) => x.id === id);
      const ev = (id) => (c.evidence || []).find((x) => x.id === id);
      const swap = (id, test) => { const e = ev(id); if (e && typeof e.detail === 'string' && test(e.detail)) e.detail = seedEv(id).detail; };
      swap('E-03', (d) => d.includes('48.2kg') && !d.includes('lb'));
      swap('E-04', (d) => d.includes('在庫異常を検知（20点 → 0点）'));
      swap('E-07', (d) => d.includes('暗号のカギ：あ → い'));
      swap('E-08', (d) => d.includes('ぼくから報告します。') && !d.includes('いろは'));
      for (const s of c.scenes || []) if (s.type === 'game' && s.gameId === 'g_case' && Number(s.duration) === 30 + 600 + 3 + 20) s.duration = CASE_SCENE_SEC;
      // 個人戦で試した記録（一人ずつの記録）は、チーム戦では使えないので消す
      const L = (store && store.live) || null;
      const gs = L && L.games && L.games.g_case;
      if (gs) {
        const tids = new Set((c.teams || []).map((t) => t.id));
        const keys = [...Object.keys(gs.hunt || {}), ...Object.keys((gs.answers || {}).case_final || {})];
        if (keys.some((k) => !tids.has(k))) {
          for (const e of L.ledger || []) if (e.gameId === 'g_case' && e.auto && !e.undone) { e.undone = true; e.undoneReason = 'reset'; }
          delete L.games.g_case;
          for (const pid of Object.keys(L.stamps || {})) L.stamps[pid] = (L.stamps[pid] || []).filter((x) => x !== 'g_case');
        }
      }
      return true;
    },
  },
  {
    // FINAL MISSION：「自分のスマホの AI に質問してもOK」と出す。解いた謎ごとの「わかったこと」（推理メモ）と、
    // 6つ全部解いたチームに出す「推理のまとめ」（SYS-0318＝案内AI → 黒幕 AIハヤト につながる）を入れる。
    // 運営が書きかえた説明やルールはそのまま（初期の文のときだけ入れかえる）。本番の捜査中は次の起動で
    id: '2026-12-22-final-ai-link',
    run(c, store) {
      if (playingNow(c, store, ['g_case'])) return false;
      const g = (c.games || []).find((x) => x.id === 'g_case');
      if (!g || g.mode !== 'hunt') return true;
      const seed = clone(CASE_GAME);
      g.hunt = g.hunt || {};
      if (typeof g.hunt.tip !== 'string') g.hunt.tip = seed.hunt.tip;
      if (typeof g.hunt.conclusion !== 'string') g.hunt.conclusion = seed.hunt.conclusion;
      for (const q of g.questions || []) {
        const sq = seed.questions.find((x) => x.id === q.id);
        if (sq && sq.lead && !q.lead) q.lead = sq.lead;
      }
      const OLD_RULE = 'チーム戦・捜査12分（スマホで調べてOK）';
      if (Array.isArray(g.rules) && g.rules[0] === OLD_RULE) g.rules[0] = seed.rules[0];
      const OLD_NAV = '会場の地図と捜査資料に、事件の手がかりがばらまかれている。謎には、調べないとわからない知識がかくされているぞ。チームで手分けして6つの謎を解き、代表者が黒幕を告発せよ！';
      if (g.navigator && g.navigator.text === OLD_NAV) g.navigator.text = seed.navigator.text;
      // 見直しで直した文（答えの書き方を増やす・AI がまちがえやすい所のヒント・豆知識・中倉の時刻）。
      // 前の初期データのままのものだけ入れ替える（運営画面で書き換えたものはそのまま）
      const OLD = {
        "q": {
          "case_p1": {
            "answer": "20\n20点\n20こ\n20個\n二十"
          },
          "case_p2": {
            "answer": "サーバー室\nサーバーしつ\nサーバ室\nサーバー\nサーバールーム"
          },
          "case_p3": {
            "answer": "0318\nSYS-0318\nSYS0318\n318",
            "explanation": "「－－－－－ ・・・－－」は 03、「・－－－－ －－－・・」は 18。SYS-03＊＊ と SYS-＊＊18 を重ねると SYS-0318＝案内AI。中倉（0312）と景品管理スタッフ（1218）は、片方にしか当てはまらない。（豆知識：モールス信号の数字は、1〜5 が「・」から、6〜9 が「－」から始まる）"
          },
          "case_p4": {
            "answer": "0\n0人\nゼロ\nれい\nいない\nだれもいない\n誰もいない"
          },
          "case_p5": {
            "answer": "ぼくのしわざ\n僕の仕業\nぼくの仕業\n僕のしわざ",
            "hint0": "「いろはにほへと ちりぬるを…」の何番目の文字かを表している。゛は濁点"
          },
          "case_p6": {
            "answer": "けいひんほしい\n景品ほしい\n景品欲しい\nけいひんがほしい\n景品がほしい\n景品が欲しい\nkeihinhosii\nkeihinhoshii",
            "hint0": "パソコンのキーボードには、英字といっしょに「かな」も書いてある（JIS かな配列）。「の」のキーの英字は？"
          },
          "case_final": {
            "answer": "AIハヤト\nAIはやと\nAI HAYATO\nエーアイハヤト\nAI隼人",
            "prompt": "SYS-0318 の正体――景品をひとり占めしようとした黒幕の名前を入力せよ"
          }
        },
        "pins": {
          "m6": "開発ブース 💻 端末あり（中倉の席・端子番号 29）\n端末の操作記録（この端末の時計は ニューヨーク時間）\n12/21 17:54　中倉がログイン（準備）\n12/22 03:45〜04:05　操作なし\n中倉（SYS-0312）は 17:45〜18:05（日本時間）、ステージ（⑦）で進行していた",
          "m7": "ステージ（CAM 02）\n17:45〜18:05　中倉がステージ横で MISSION 01 の画面を進行している姿が、ずっと映っている"
        },
        "culprit": "AIハヤト\nAIはやと\nAI HAYATO\nエーアイハヤト\nAI隼人"
      };
      for (const q of g.questions || []) {
        const o = OLD.q[q.id];
        const sq = seed.questions.find((x) => x.id === q.id);
        if (!o || !sq) continue;
        for (const k of Object.keys(o)) {
          const m = /^hint(\d+)$/.exec(k);
          if (m) {
            const i = Number(m[1]);
            if (Array.isArray(q.hints) && q.hints[i] === o[k] && sq.hints && sq.hints[i]) q.hints[i] = sq.hints[i];
          } else if (q[k] === o[k]) q[k] = sq[k];
        }
      }
      const pins = g.hunt.map && Array.isArray(g.hunt.map.pins) ? g.hunt.map.pins : [];
      for (const pin of pins) {
        const sp = seed.hunt.map.pins.find((x) => x.id === pin.id);
        if (sp && OLD.pins[pin.id] && pin.detail === OLD.pins[pin.id]) pin.detail = sp.detail;
      }
      const cg = (c.games || []).find((x) => x.id === 'g_culprit');
      const cq = cg && (cg.questions || []).find((x) => x.id === 'culprit_q1');
      if (cq && cq.answer === OLD.culprit) cq.answer = CULPRIT_GAME.questions[0].answer;
      return true;
    },
  },
  {
    // Vol.1 の映像は「景品管理システム 16点 → 0点」。FINAL の謎「棚の重さ」の答え（20点）を 16点 にそろえる
    // （棚の重さ 106.26 lb → 85.98 lb ≒ 39.0kg。(39.0 − 2.2) ÷ 2.3 ＝ 16）。前の初期データのままの文だけ入れ替える
    id: '2026-12-22-final-prize16',
    run(c, store) {
      if (playingNow(c, store, ['g_case'])) return false;
      const g = (c.games || []).find((x) => x.id === 'g_case');
      if (!g || g.mode !== 'hunt') return true;
      const seed = clone(CASE_GAME);
      const OLD = {
        "q": {
          "case_p1": {
            "prompt": "景品棚の重さセンサーはアメリカ製で、単位は「ポンド（lb）」。17:35 から 18:15 まで、ずっと 106.26 lb だった。棚の板と景品1点の重さは kg で書いてある。いま棚にのっている景品は何点？（数字で）",
            "answer": "20\n20点\n20こ\n20個\n二十\n二十点\nにじゅう\n20品",
            "explanation": "106.26 ポンドは約 48.2kg。板の 2.2kg を引くと 46kg、÷ 2.3kg ＝ 20点。景品は20点とも棚にのったまま！ 消えたのは在庫画面の「数字」だけだった。（豆知識：1ポンドは、ちょうど 0.45359237kg と決められている）",
            "lead": "景品は20点とも棚の上にある。盗まれていない。0 に変えられたのは、在庫画面の「数字」だけ。",
            "hint1": "1 lb ＝ 約 0.4536 kg。106.26 lb ≒ 48.2 kg。(48.2 − 2.2) ÷ 2.3 ＝ ？"
          }
        },
        "pins": {
          "m2": "景品棚（重さセンサーはアメリカ製。単位はポンド lb）\n17:35〜18:15　ずっと 106.26 lb\n棚の板　2.2kg\n景品　1点 2.3kg（どれも同じ重さ）"
        },
        "ev": {
          "E-03": "景品棚（重さセンサーはアメリカ製）\n棚の重さ（単位：ポンド lb）\n17:35 106.26 lb ／ 17:45 106.26 lb ／ 17:55 106.26 lb ／ 18:05 106.26 lb ／ 18:15 106.26 lb\n識別タグの読み取り機　17:30 から故障中\n景品管理システムの画面　17:55 から「在庫 0点」\n→ 棚の重さは、ずっと変わっていない"
        }
      };
      for (const q of g.questions || []) {
        const o = OLD.q[q.id];
        const sq = seed.questions.find((x) => x.id === q.id);
        if (!o || !sq) continue;
        for (const k of Object.keys(o)) {
          const m = /^hint(\d+)$/.exec(k);
          if (m) {
            const i = Number(m[1]);
            if (Array.isArray(q.hints) && q.hints[i] === o[k] && sq.hints && sq.hints[i]) q.hints[i] = sq.hints[i];
          } else if (q[k] === o[k]) q[k] = sq[k];
        }
      }
      const pins = g.hunt && g.hunt.map && Array.isArray(g.hunt.map.pins) ? g.hunt.map.pins : [];
      for (const pin of pins) {
        const sp = seed.hunt.map.pins.find((x) => x.id === pin.id);
        if (sp && OLD.pins[pin.id] && pin.detail === OLD.pins[pin.id]) pin.detail = sp.detail;
      }
      for (const e of c.evidence || []) {
        const se = FINAL_EVIDENCE.find((x) => x.id === e.id);
        if (se && OLD.ev[e.id] && e.detail === OLD.ev[e.id]) e.detail = se.detail;
      }
      return true;
    },
  },  {
    // サイドミッション2つ（「他チームの3人と握手せよ」「合言葉『景品は無事』を誰かに言わせろ」）は今回使わないので外す。
    // 運営が書きかえたもの・足したものはそのまま（達成で入った COIN もそのまま）
    id: '2026-12-22-no-side-missions',
    run(c) {
      const OLD = {
        mi1: ['他チームの3人と握手せよ'],
        mi2: ['合言葉「景品は無事」を誰かに言わせろ', '合言葉「FILE X は無事」を誰かに言わせろ'],
      };
      if (Array.isArray(c.missions)) c.missions = c.missions.filter((m) => !(OLD[m.id] && OLD[m.id].includes(m.title)));
      return true;
    },
  },  {
    // MISSION 02：スタートの曲の「3・2・1・スタート！」（曲の始めから 20.4秒）で問題を出し、そこから 3分。
    // それまではスマホに問題を出さない（運営が秒数を入れていればそのまま）。場面の長さも 20秒 のばす
    id: '2026-12-22-kart-start-lead',
    run(c, store) {
      if (playingNow(c, store, ['g_kart'])) return false;
      const g = (c.games || []).find((x) => x.id === 'g_kart');
      if (g && !(Number(g.startLead) > 0) && g.startBgm === 'bgm_kart_start.mp3') g.startLead = KART_START_LEAD;
      const s = (c.scenes || []).find((x) => x.type === 'game' && x.gameId === 'g_kart');
      if (s && Number(s.duration) === 270) s.duration = KART_SCENE_SEC;
      return true;
    },
  },
];

module.exports = { Store, DATA_DIR, MEDIA_DIR, newId, newToken };
