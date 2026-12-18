'use strict';
// =============================================================
// ZERO SYSTEM サーバー
//   会場画面   /screen   （メインスクリーン：映像・BGM・ゲーム・参戦演出）
//   個人端末   /play     （参加者スマホ：ログイン・回答・パスポート）
//   運営画面   /admin    （進行・制作・設定）
//   子供カード /kids     （黒子が子供にだけ見せる秘密兵器カード）
// =============================================================
const path = require('path');
const fs = require('fs');
const os = require('os');
const http = require('http');
const express = require('express');
const { Server } = require('socket.io');
const QRCode = require('qrcode');
const { Store, MEDIA_DIR, newId, newToken } = require('./lib/store');
const { Engine } = require('./lib/engine');

const PORT = Number(process.env.PORT) || 3000;
const store = new Store();

// ---------------------------------------------------------------
// メディア（動画・BGM・画像）
// ---------------------------------------------------------------
const MEDIA_KINDS = {
  video: ['.mp4', '.webm', '.mov', '.m4v'],
  audio: ['.mp3', '.wav', '.m4a', '.ogg', '.aac'],
  image: ['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg'],
};
const kindOf = (f) => {
  const ext = path.extname(f).toLowerCase();
  return Object.keys(MEDIA_KINDS).find((k) => MEDIA_KINDS[k].includes(ext)) || 'other';
};
const safeName = (name) => path.basename(String(name || '')).replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').trim();
const mediaPath = (f) => {
  const name = safeName(f);
  if (!name || name.startsWith('.')) return null;
  return path.join(MEDIA_DIR, name);
};
// 同梱の標準素材（オリジナル BGM など）。media/ に同名ファイルがあればそちらが優先される。
const DEFAULT_MEDIA_DIR = path.join(__dirname, 'media-default');
const defaultPath = (f) => {
  const name = safeName(f);
  if (!name || name.startsWith('.')) return null;
  return path.join(DEFAULT_MEDIA_DIR, name);
};
const existsCache = new Map();
function mediaExists(f) {
  const p = mediaPath(f);
  if (!p) return false;
  const hit = existsCache.get(p);
  if (hit && Date.now() - hit.t < 2000) return hit.v;
  const v = fs.existsSync(p) || fs.existsSync(defaultPath(f));
  existsCache.set(p, { v, t: Date.now() });
  return v;
}
function readMediaDir(dir, builtin) {
  try {
    return fs.readdirSync(dir)
      .filter((f) => !f.startsWith('.') && f !== 'README.md')
      .map((f) => {
        const st = fs.statSync(path.join(dir, f));
        return { file: f, kind: kindOf(f), size: st.size, mtime: st.mtimeMs, builtin };
      })
      .filter((x) => x.kind !== 'other');
  } catch (e) {
    return [];
  }
}
function listMedia() {
  const own = readMediaDir(MEDIA_DIR, false);
  const names = new Set(own.map((m) => m.file));
  const builtin = readMediaDir(DEFAULT_MEDIA_DIR, true).filter((m) => !names.has(m.file));
  return own.concat(builtin).sort((a, b) => a.file.localeCompare(b.file));
}

const engine = new Engine(store, {
  mediaExists,
  mediaUrl: (f) => '/media/' + encodeURIComponent(safeName(f)),
});

// ---------------------------------------------------------------
// URL（QRコード用）
// ---------------------------------------------------------------
function lanAddresses() {
  const out = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list || []) if (a.family === 'IPv4' && !a.internal) out.push(a.address);
  }
  return out;
}
function baseUrl() {
  const pub = (store.content.meta.publicUrl || '').trim().replace(/\/+$/, '');
  if (pub) return pub;
  const ip = lanAddresses()[0] || 'localhost';
  return `http://${ip}:${PORT}`;
}

// ---------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------
const app = express();
app.disable('x-powered-by');
const server = http.createServer(app);
const io = new Server(server, { pingInterval: 10000, pingTimeout: 20000, maxHttpBufferSize: 2e6 });

const isAdminReq = (req) => (req.get('x-admin-password') || req.query.key || '') === store.secret.adminPassword;
const requireAdmin = (req, res, next) => (isAdminReq(req) ? next() : res.status(401).json({ error: 'unauthorized' }));

const PUBLIC = path.join(__dirname, 'public');
for (const page of ['screen', 'play', 'admin', 'kids']) {
  app.get('/' + page, (req, res) => res.sendFile(path.join(PUBLIC, page + '.html')));
}
app.use(express.static(PUBLIC, { extensions: ['html'] }));
app.use('/media', express.static(MEDIA_DIR), express.static(DEFAULT_MEDIA_DIR, { fallthrough: false }));

app.get('/api/info', (req, res) => {
  res.json({ base: baseUrl(), joinUrl: baseUrl() + '/play', lan: lanAddresses().map((ip) => `http://${ip}:${PORT}`), port: PORT });
});

app.get('/api/qr.svg', async (req, res) => {
  try {
    const text = String(req.query.text || baseUrl() + '/play').slice(0, 500);
    const svg = await QRCode.toString(text, { type: 'svg', margin: 1, errorCorrectionLevel: 'M', color: { dark: '#0a1322', light: '#ffffff' } });
    res.type('image/svg+xml').set('Cache-Control', 'no-store').send(svg);
  } catch (e) {
    res.status(500).send(e.message);
  }
});

app.get('/api/media', requireAdmin, (req, res) => res.json(listMedia()));

app.post('/api/upload', requireAdmin, (req, res) => {
  const p = mediaPath(req.query.name);
  if (!p || kindOf(p) === 'other') return res.status(400).json({ error: '対応していないファイル形式です' });
  const tmp = p + '.uploading';
  const out = fs.createWriteStream(tmp);
  req.pipe(out);
  out.on('finish', () => {
    fs.renameSync(tmp, p);
    existsCache.clear();
    engine.contentChanged();
    res.json({ ok: true, file: path.basename(p) });
  });
  out.on('error', (e) => res.status(500).json({ error: e.message }));
  req.on('aborted', () => { out.destroy(); fs.rm(tmp, { force: true }, () => {}); });
});

app.delete('/api/media', requireAdmin, (req, res) => {
  const p = mediaPath(req.query.name);
  if (!p) return res.status(400).json({ error: 'bad name' });
  fs.rm(p, { force: true }, () => {
    existsCache.clear();
    engine.contentChanged();
    res.json({ ok: true });
  });
});

app.get('/api/export/backup.json', requireAdmin, (req, res) => {
  res.set('Content-Disposition', `attachment; filename="livant-backup-${Date.now()}.json"`);
  res.json({ exportedAt: new Date().toISOString(), content: store.content, live: store.live });
});

app.post('/api/import/backup', requireAdmin, express.json({ limit: '20mb' }), (req, res) => {
  const { content, live } = req.body || {};
  if (!content || !Array.isArray(content.scenes)) return res.status(400).json({ error: 'バックアップ形式が正しくありません' });
  store.content = content;
  if (live && req.query.withLive === '1') store.live = Object.assign(store.live, live);
  store.normalizeContent();
  engine.rebuildKeyIndex();
  engine.armTimer();
  engine.contentChanged();
  res.json({ ok: true });
});

const csvCell = (v) => {
  const s = String(v == null ? '' : v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
app.get('/api/export/results.csv', requireAdmin, (req, res) => {
  const sc = engine.scores();
  const rows = [['区分', '順位', 'エージェントID', '名前', 'チーム', 'COIN', 'WANTED']];
  const rate = Number(store.content.meta.wantedRate) || 0;
  const push = (label, list) => list.forEach((r) => {
    const p = engine.participant(r.pid);
    const t = p && engine.team(p.teamId);
    rows.push([label, r.rank, p ? p.agentId : '', p ? p.name : r.pid, t ? t.name : '', r.coins, r.coins * rate]);
  });
  push('個人', sc.individual);
  push('ジュニア', sc.junior);
  sc.teams.forEach((r) => {
    const t = engine.team(r.tid);
    rows.push(['チーム', r.rank, t ? t.unit : '', t ? t.name : r.tid, '', r.score, '']);
  });
  rows.push([]);
  rows.push(['COIN履歴', '日時', '対象', '名前', '増減', '理由', '取消']);
  for (const e of store.live.ledger) {
    const name = e.kind === 't' ? (engine.team(e.target) || {}).name : (engine.participant(e.target) || {}).name;
    rows.push(['', new Date(e.at).toLocaleString('ja-JP'), e.kind === 't' ? 'チーム' : '個人', name || e.target, e.amount, e.reason, e.undone ? '取消' : '']);
  }
  res.set('Content-Type', 'text/csv; charset=utf-8');
  res.set('Content-Disposition', `attachment; filename="livant-results-${Date.now()}.csv"`);
  res.send('﻿' + rows.map((r) => r.map(csvCell).join(',')).join('\n'));
});

// ---------------------------------------------------------------
// 名簿インポート（スプレッドシートからコピー＆ペースト）
// ---------------------------------------------------------------
const TEAM_COLORS = ['#e8b04a', '#4aa3e8', '#e8566e', '#5fd08a', '#a879f0', '#f08a3c'];
function parseRoster(text, layout) {
  const rows = String(text || '').split(/\r?\n/).map((l) => (l.includes('\t') ? l.split('\t') : l.split(','))
    .map((x) => x.trim())).filter((r) => r.some(Boolean));
  const out = [];
  if (layout === 'columns') {
    // 1行目がチーム名、その下に氏名が並ぶ形式（企画まとめシート）
    const [head, ...rest] = rows;
    for (const r of rest) r.forEach((name, i) => { if (name && head[i]) out.push({ team: head[i], name, role: 'adult', competing: true }); });
    return out;
  }
  for (const r of rows) {
    if (r.join('').match(/氏名|名前|チーム.*役割/)) continue; // 見出し行
    const [team, name, role = '', join = ''] = r;
    if (!name) continue;
    out.push({
      team: team || '未所属',
      name,
      role: /子|child|kid|ジュニア/i.test(role) ? 'child' : 'adult',
      title: /司会/.test(role) ? '司会' : '',
      competing: !/^(ー|-|－|×|x|no|不参加|対象外)$/i.test(join),
    });
  }
  return out;
}
function importRoster({ text, layout = 'rows', mode = 'replace' }) {
  const list = parseRoster(text, layout);
  if (!list.length) return { error: '名簿を読み取れませんでした' };
  const c = store.content;
  const cleanTeam = (n) => String(n).replace(/^team\s*/i, '').trim();
  if (mode === 'replace') {
    const names = [...new Set(list.map((x) => cleanTeam(x.team)))];
    const oldTeams = c.teams;
    c.teams = names.map((name, i) => {
      const old = oldTeams.find((t) => t.name === name) || oldTeams[i] || {};
      return { id: old.id || newId('t'), name, unit: old.unit || '', color: old.color || TEAM_COLORS[i % TEAM_COLORS.length], leaderId: '' };
    });
    c.participants = [];
  }
  let n = c.participants.length;
  for (const x of list) {
    let t = c.teams.find((tm) => tm.name === cleanTeam(x.team));
    if (!t) {
      t = { id: newId('t'), name: cleanTeam(x.team), unit: '', color: TEAM_COLORS[c.teams.length % TEAM_COLORS.length], leaderId: '' };
      c.teams.push(t);
    }
    n += 1;
    c.participants.push({
      id: newId('p'), token: newToken(), agentId: 'LV-' + String(n).padStart(3, '0'), name: x.name, teamId: t.id,
      role: x.role, competing: x.competing, title: x.title || '', avatar: '', photo: '',
    });
  }
  store.normalizeContent();
  engine.contentChanged();
  return { ok: true, count: list.length };
}

// ---------------------------------------------------------------
// リアルタイム同期
// ---------------------------------------------------------------
let flushTimer = null;
let contentDirty = true;
engine.onChange = () => { if (!flushTimer) flushTimer = setTimeout(flush, 40); };
engine.onContentChange = () => { contentDirty = true; };

function adminContent() {
  const c = store.content;
  return { content: c, media: listMedia(), info: { base: baseUrl(), joinUrl: baseUrl() + '/play', lan: lanAddresses().map((ip) => `http://${ip}:${PORT}`) } };
}

function flush() {
  flushTimer = null;
  const scores = engine.scores();
  const pub = engine.publicView(scores);
  pub.joinUrl = baseUrl() + '/play';
  let kids = null;
  let admin = null;
  let content = null;
  for (const socket of io.sockets.sockets.values()) {
    const { role, pid } = socket.data;
    if (role === 'admin') {
      admin = admin || engine.adminLive(scores);
      if (contentDirty) { content = content || adminContent(); socket.emit('content', content); }
      socket.emit('view', pub);
      socket.emit('admin', admin);
    } else if (role === 'kids') {
      kids = kids || engine.kidsView();
      socket.emit('kids', kids);
    } else if (role === 'player') {
      socket.emit('view', pub);
      if (pid) socket.emit('me', engine.playerView(pid, scores));
    } else {
      socket.emit('view', pub);
    }
  }
  contentDirty = false;
}

function setOnline(pid, delta) {
  if (!pid) return;
  const n = (engine.online.get(pid) || 0) + delta;
  if (n <= 0) engine.online.delete(pid); else engine.online.set(pid, n);
}

function loginPlayer(socket, p) {
  if (socket.data.pid === p.id) return;
  if (socket.data.pid) setOnline(socket.data.pid, -1);
  socket.data.pid = p.id;
  setOnline(p.id, +1);
  const L = store.live;
  if (!L.logins[p.id]) {
    L.logins[p.id] = { firstAt: Date.now(), avatar: '' };
    L.loginOrder.push(p.id);
    engine.fx('entry', { pid: p.id });
  }
  L.logins[p.id].lastSeen = Date.now();
}

const ok = (cb, data = {}) => typeof cb === 'function' && cb({ ok: true, ...data });
const fail = (cb, error) => typeof cb === 'function' && cb({ ok: false, error });
const reply = (cb, r) => (r && r.error ? fail(cb, r.error) : ok(cb, r || {}));

io.on('connection', (socket) => {
  const auth = socket.handshake.auth || {};
  const role = ['admin', 'player', 'kids', 'screen'].includes(auth.role) ? auth.role : 'screen';
  socket.data.role = role;

  if ((role === 'admin' || role === 'kids') && auth.password !== store.secret.adminPassword) {
    socket.emit('auth_error', 'パスワードが違います');
    socket.disconnect(true);
    return;
  }
  if (role === 'player' && auth.token) {
    const p = store.content.participants.find((x) => x.token === auth.token);
    if (p) loginPlayer(socket, p);
    else socket.emit('token_invalid');
  }
  if (role === 'admin') contentDirty = true;

  socket.on('time', (cb) => typeof cb === 'function' && cb(Date.now()));

  socket.on('disconnect', () => {
    if (socket.data.pid) setOnline(socket.data.pid, -1);
    engine.onChange();
  });

  // ---------------- 会場画面 ----------------
  socket.on('screen:videoEnded', ({ cmdId } = {}) => {
    const L = store.live;
    if (!L.video || L.video.cmdId !== cmdId || L.video.state === 'ended') return;
    L.video.state = 'ended';
    const s = engine.scene();
    if (s && s.autoNext) engine.gotoScene(L.sceneIndex + 1);
    else engine.changed();
  });

  // ---------------- 個人端末 ----------------
  if (role === 'player') {
    socket.on('player:claim', ({ pid } = {}, cb) => {
      const p = engine.participant(pid);
      if (!p) return fail(cb, '参加者が見つかりません');
      loginPlayer(socket, p);
      engine.changed();
      ok(cb, { token: p.token });
    });
    socket.on('player:auth', ({ token } = {}, cb) => {
      const p = store.content.participants.find((x) => x.token === token);
      if (!p) return fail(cb, 'QRコードが無効です');
      loginPlayer(socket, p);
      engine.changed();
      ok(cb, { token: p.token });
    });
    socket.on('player:logout', (cb) => {
      if (socket.data.pid) setOnline(socket.data.pid, -1);
      socket.data.pid = null;
      engine.changed();
      ok(cb);
    });
    const withPid = (fn) => (payload, cb) => {
      if (!socket.data.pid) return fail(cb, 'ログインしてください');
      try { reply(cb, fn(socket.data.pid, payload || {})); } catch (e) { console.error(e); fail(cb, 'エラーが発生しました'); }
    };
    socket.on('player:avatar', withPid((pid, { avatar }) => {
      const L = store.live;
      L.logins[pid] = L.logins[pid] || { firstAt: Date.now() };
      L.logins[pid].avatar = String(avatar || '').slice(0, 8);
      engine.changed();
      return { ok: true };
    }));
    socket.on('player:answer', withPid((pid, p) => engine.submitAnswer(pid, p)));
    socket.on('player:draft', withPid((pid, p) => engine.setDraft(pid, p)));
    socket.on('player:submitSheet', withPid((pid, p) => engine.submitSheet(pid, p)));
    socket.on('player:rush', withPid((pid, p) => engine.rushAnswer(pid, p)));
  }

  // ---------------- 運営画面 ----------------
  if (role === 'admin') {
    socket.on('admin:action', (payload = {}, cb) => {
      try {
        const r = adminAction(payload);
        reply(cb, r);
      } catch (e) {
        console.error('[admin]', payload.type, e);
        fail(cb, e.message);
      }
    });
  }

  engine.onChange();
});

function adminAction(a) {
  const L = store.live;
  const c = store.content;
  switch (a.type) {
    case 'next': return { done: engine.next() };
    case 'do': engine.doAction(a.id); return {};
    case 'goto': engine.gotoScene(Number(a.index)); return {};
    case 'prev': engine.gotoScene(L.sceneIndex - 1); return {};
    case 'pause':
      L.paused = true; engine.pauseTimer();
      L.video = { ...L.video, cmd: 'pause', cmdId: L.video.cmdId + 1 };
      engine.changed(); return {};
    case 'resume':
      L.paused = false; engine.resumeTimer();
      if (L.video.state === 'playing') L.video = { ...L.video, cmd: 'resume', cmdId: L.video.cmdId + 1 };
      engine.changed(); return {};
    case 'extend': return engine.extendTimer(Number(a.sec) || 30) ? (engine.changed(), {}) : { error: 'タイマーが動いていません' };
    case 'stopTimer': engine.clearTimer(); engine.changed(); return {};
    case 'reopen': return engine.reopen(Number(a.sec) || 30) ? {} : { error: '締切状態のときのみ再開できます' };
    case 'revealAll': engine.revealAll(); return {};
    case 'resetGame': engine.resetGame(a.gameId); return {};
    case 'rescore': engine.rescoreGame(a.gameId); return {};
    case 'video': {
      const cmd = ['play', 'pause', 'resume', 'restart', 'stop'].includes(a.cmd) ? a.cmd : 'stop';
      const state = cmd === 'stop' ? 'idle' : cmd === 'pause' ? 'paused' : 'playing';
      L.video = { ...L.video, cmd, state, cmdId: L.video.cmdId + 1 };
      engine.changed(); return {};
    }
    case 'bgm':
      L.bgm = { ...L.bgm, file: a.file || '', cmdId: L.bgm.cmdId + 1 };
      if (a.volume !== undefined) L.bgm.volume = Math.max(0, Math.min(1, Number(a.volume)));
      engine.changed(); return {};
    case 'bgmVolume':
      L.bgm = { ...L.bgm, volume: Math.max(0, Math.min(1, Number(a.volume))), volId: (L.bgm.volId || 0) + 1 };
      engine.changed(); return {};
    case 'sfx': engine.fx('sfx', { name: a.name, file: a.file || '' }); engine.changed(); return {};
    case 'replayEntries': engine.fx('replayEntries', { order: L.loginOrder }); engine.changed(); return {};
    case 'entryFx': engine.fx('entry', { pid: a.pid }); engine.changed(); return {};
    case 'notify':
      engine.notify({ to: a.to || 'all', text: String(a.text || '').slice(0, 500), characterId: a.characterId || '', onScreen: !!a.onScreen, kind: 'message' });
      engine.fx('notice', {});
      engine.changed(); return {};
    case 'unlockEvidence': engine.unlockEvidence(a.ids || [], { announce: a.announce !== false }); engine.changed(); return {};
    case 'lockEvidence': L.evidenceUnlocked = L.evidenceUnlocked.filter((x) => x !== a.id); engine.changed(); return {};
    case 'adjust':
      if (!a.target || !Number(a.amount)) return { error: '対象と数値を指定してください' };
      engine.adjust({ kind: a.kind === 't' ? 't' : 'p', target: a.target, amount: Number(a.amount), reason: a.reason });
      if (a.kind !== 't') engine.notify({ to: 'p:' + a.target, text: `${Number(a.amount) > 0 ? '+' : ''}${a.amount} COIN：${a.reason || '運営調整'}`, kind: 'coin' });
      engine.changed();
      return {};
    case 'ledgerToggle': return engine.toggleLedger(a.id, !!a.undone) ? {} : { error: '変更できません（同じ加算が既に有効です）' };
    case 'mission': return engine.setMission(a.missionId, a.pid, !!a.done) ? {} : { error: 'ミッションが見つかりません' };
    case 'answer': return engine.adminAnswer(a);
    case 'lineSet': L.lineIndex = Math.max(0, Number(a.index) || 0); engine.changed(); return {};
    case 'rankSet': L.rankReveal = Math.max(0, Number(a.n) || 0); engine.changed(); return {};
    case 'saveContent': {
      const allowed = ['meta', 'design', 'teams', 'participants', 'characters', 'monsters', 'evidence', 'missions', 'games', 'scenes', 'sfx'];
      if (!allowed.includes(a.key)) return { error: 'unknown key' };
      c[a.key] = a.value;
      store.normalizeContent();
      engine.contentChanged();
      return {};
    }
    case 'importRoster': return importRoster(a);
    case 'regenToken': {
      const p = engine.participant(a.pid);
      if (!p) return { error: 'not found' };
      p.token = newToken();
      for (const s of io.sockets.sockets.values()) if (s.data.pid === p.id) { s.emit('token_invalid'); setOnline(p.id, -1); s.data.pid = null; }
      engine.contentChanged();
      return {};
    }
    case 'clearLogin': {
      delete L.logins[a.pid];
      L.loginOrder = L.loginOrder.filter((x) => x !== a.pid);
      engine.changed();
      return {};
    }
    case 'resetLive': engine.clearTimer(); store.resetLive(); engine.rebuildKeyIndex(); engine.gotoScene(0); engine.contentChanged(); return {};
    case 'resetContent': store.resetContent(); engine.contentChanged(); return {};
    default: return { error: 'unknown action: ' + a.type };
  }
}

// 時刻だけ毎秒は送らない（クライアントは time イベントで時差補正）
server.listen(PORT, () => {
  const lan = lanAddresses().map((ip) => `http://${ip}:${PORT}`);
  console.log('');
  console.log('  ███ LIVANT ZERO SYSTEM 起動 ███');
  console.log('');
  console.log(`  会場画面   http://localhost:${PORT}/screen`);
  console.log(`  運営画面   http://localhost:${PORT}/admin`);
  console.log(`  子供カード http://localhost:${PORT}/kids`);
  console.log(`  参加者     ${baseUrl()}/play`);
  if (lan.length) console.log(`  LAN        ${lan.join('  ')}`);
  console.log('');
  console.log(`  運営パスワード: ${store.secret.adminPassword}${process.env.ADMIN_PASSWORD ? '（環境変数）' : '（data/secret.json）'}`);
  console.log('');
});

const shutdown = () => { store.saveNow(); process.exit(0); };
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
