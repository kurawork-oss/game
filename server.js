'use strict';
// =============================================================
// ZERO SYSTEM サーバー
//   会場画面   /screen   （メインスクリーン：映像・BGM・ゲーム・参戦演出）
//   個人端末   /play     （参加者スマホ：ログイン・回答・パスポート）
//   運営画面   /admin    （進行・制作・設定・時間管理・メディア保管）
//   子供カード /kids     （黒子が子供にだけ見せる秘密兵器カード）
//   進行タイマー /cue    （司会・スタッフ用：残り時間・押し／巻き・カンペ）
// =============================================================
const path = require('path');
const fs = require('fs');
const os = require('os');
const http = require('http');
const express = require('express');
const { Server } = require('socket.io');
const QRCode = require('qrcode');
const { Store, MEDIA_DIR, newId, newToken } = require('./lib/store');
const { readZip } = require('./lib/unzip');
const { Engine } = require('./lib/engine');
const { Bots } = require('./lib/bots');
const schedule = require('./public/js/schedule');

const PORT = Number(process.env.PORT) || 3000;
// `npm run online`（= node server.js --tunnel）でインターネット公開（lib/tunnel.js）
const TUNNEL = process.argv.includes('--tunnel') || /^(1|true|on)$/i.test(process.env.TUNNEL || '');
let tunnelUrl = null;
const store = new Store();
const isStaffPw = (pw) => !!pw && (pw === store.secret.adminPassword || pw === store.secret.staffPassword);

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
// 本番データ一式（.zip：名簿ファイル・BGM・画像・動画）。保存はせず、中身を取り出して media と名簿に入れる
const isBundle = (f) => path.extname(String(f || '')).toLowerCase() === '.zip';
const safeName = (name) => path.basename(String(name || '')).replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').trim();
const mediaPath = (f) => {
  const name = safeName(f);
  if (!name || name.startsWith('.')) return null;
  return path.join(MEDIA_DIR, name);
};
const existsCache = new Map();
function mediaExists(f) {
  const p = mediaPath(f);
  if (!p) return false;
  const hit = existsCache.get(p);
  if (hit && Date.now() - hit.t < 2000) return hit.v;
  const v = fs.existsSync(p);
  existsCache.set(p, { v, t: Date.now() });
  return v;
}
function listMedia() {
  try {
    return fs.readdirSync(MEDIA_DIR)
      .filter((f) => !f.startsWith('.') && f !== 'README.md')
      .map((f) => {
        const st = fs.statSync(path.join(MEDIA_DIR, f));
        return st.isFile() ? { file: f, kind: kindOf(f), size: st.size, mtime: st.mtimeMs } : null;
      })
      .filter((x) => x && x.kind !== 'other')
      .sort((a, b) => a.file.localeCompare(b.file));
  } catch (e) {
    return [];
  }
}

// 保存先の使用量・空き容量（運営画面に表示）
const MAX_UPLOAD = (Number(process.env.MAX_UPLOAD_MB) || 10240) * 1024 * 1024;
function storageInfo(list = listMedia()) {
  const used = list.reduce((s, m) => s + m.size, 0);
  let free = null;
  let total = null;
  try {
    if (typeof fs.statfsSync === 'function') {
      const st = fs.statfsSync(MEDIA_DIR);
      free = st.bavail * st.bsize;
      total = st.blocks * st.bsize;
    }
  } catch (e) { /* 取得できない環境では表示しない */ }
  return { dir: MEDIA_DIR, used, count: list.length, free, total, maxUpload: MAX_UPLOAD };
}

// 分割アップロード（大きな動画でも途中で切れたら続きから再開できる）
const UPLOAD_DIR = path.join(MEDIA_DIR, '.uploads');
fs.mkdirSync(UPLOAD_DIR, { recursive: true });
const CHUNK_MAX = 64 * 1024 * 1024;
const uploadLocks = new Set();
const uploadId = (s) => (/^[A-Za-z0-9_-]{6,80}$/.test(String(s || '')) ? String(s) : null);
const partPath = (id) => path.join(UPLOAD_DIR, id + '.part');
const fileSize = (p) => { try { return fs.statSync(p).size; } catch (e) { return 0; } };
// 2日以上放置された途中ファイルを掃除
try {
  for (const f of fs.readdirSync(UPLOAD_DIR)) {
    const p = path.join(UPLOAD_DIR, f);
    if (Date.now() - fs.statSync(p).mtimeMs > 2 * 86400e3) fs.rmSync(p, { force: true });
  }
} catch (e) { /* noop */ }

// 企画データ内のファイル名参照を置き換える（ファイル名変更時に使用箇所も更新）
function replaceRefs(obj, from, to) {
  let n = 0;
  const walk = (o) => {
    if (!o || typeof o !== 'object') return;
    for (const k of Object.keys(o)) {
      if (typeof o[k] === 'string') { if (o[k] === from) { o[k] = to; n += 1; } } else walk(o[k]);
    }
  };
  walk(obj);
  return n;
}

const engine = new Engine(store, {
  mediaExists,
  mediaUrl: (f) => '/media/' + encodeURIComponent(safeName(f)),
  mediaFiles: () => listMedia().filter((m) => m.kind === 'image').map((m) => m.file),
});
engine.bots = new Bots(engine);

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
// クラウドで動かしている場合は公開URLを自動で使う（運営画面の「参加用URL」が優先）
function envPublicUrl() {
  if (process.env.PUBLIC_URL) return process.env.PUBLIC_URL;
  if (process.env.RAILWAY_PUBLIC_DOMAIN) return 'https://' + process.env.RAILWAY_PUBLIC_DOMAIN;
  if (process.env.RENDER_EXTERNAL_URL) return process.env.RENDER_EXTERNAL_URL;
  if (process.env.FLY_APP_NAME) return `https://${process.env.FLY_APP_NAME}.fly.dev`;
  return '';
}
function baseUrl() {
  if (tunnelUrl) return tunnelUrl; // インターネット公開中はその URL（起動ごとに変わるので保存しない）
  const pub = (store.content.meta.publicUrl || envPublicUrl() || '').trim().replace(/\/+$/, '');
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
for (const page of ['screen', 'play', 'admin', 'kids', 'cue']) {
  app.get('/' + page, (req, res) => res.sendFile(path.join(PUBLIC, page + '.html')));
}
app.get('/healthz', (req, res) => res.json({ ok: true }));
app.use(express.static(PUBLIC, { extensions: ['html'] }));
app.use('/media', express.static(MEDIA_DIR, { fallthrough: false, dotfiles: 'deny' }));
// 未配置のメディアは 404 を返すだけ（ログにスタックトレースを出さない）
app.use('/media', (err, req, res, next) => (res.headersSent ? next(err) : res.status(err.status || 404).end()));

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
app.get('/api/storage', requireAdmin, (req, res) => res.json(storageInfo()));

// 分割アップロード：途中までのサイズを返す（続きから送るため）
app.get('/api/upload/status', requireAdmin, (req, res) => {
  const id = uploadId(req.query.id);
  if (!id) return res.status(400).json({ error: 'bad id' });
  res.json({ size: fileSize(partPath(id)) });
});

// 分割アップロード：offset の位置から1チャンクを追記。最後のチャンクで media に移動する
app.put('/api/upload/chunk', requireAdmin, (req, res) => {
  const id = uploadId(req.query.id);
  const final = mediaPath(req.query.name);
  const offset = Number(req.query.offset);
  const total = Number(req.query.total);
  const len = Number(req.get('content-length'));
  const bad = (code, error, extra = {}) => { req.resume(); res.status(code).json({ error, ...extra }); };
  if (!id || !final || (kindOf(final) === 'other' && !isBundle(final))) return bad(400, '対応していないファイル形式です（動画：mp4/webm/mov、音声：mp3/wav/m4a、画像：png/jpg/gif/webp/svg、本番データ一式：zip）');
  if (isBundle(final) && total > MAX_BUNDLE) return bad(413, `zip が大きすぎます（上限 ${Math.round(MAX_BUNDLE / 1024 / 1024)}MB）。動画は別に送ってください`);
  if (!Number.isInteger(offset) || offset < 0 || !Number.isInteger(total) || total <= 0) return bad(400, 'パラメータが正しくありません');
  if (total > MAX_UPLOAD) return bad(413, `ファイルが大きすぎます（上限 ${Math.round(MAX_UPLOAD / 1024 / 1024)}MB）`);
  if (!Number.isFinite(len) || len <= 0 || len > CHUNK_MAX || offset + len > total) return bad(400, 'チャンクのサイズが正しくありません');
  const part = partPath(id);
  const size = fileSize(part);
  if (offset !== size) return bad(409, 'offset mismatch', { size });
  if (uploadLocks.has(id)) return bad(409, 'busy', { size });
  if (offset === 0) {
    const st = storageInfo([]);
    if (st.free != null && st.free < total + 50 * 1024 * 1024) return bad(507, '保存先の空き容量が足りません');
  }
  uploadLocks.add(id);
  const out = fs.createWriteStream(part, { flags: 'a' });
  let released = false;
  const release = () => { if (!released) { released = true; uploadLocks.delete(id); } };
  req.pipe(out);
  req.on('close', () => { if (!req.complete) out.end(); });
  out.on('error', (e) => { release(); if (!res.headersSent) res.status(500).json({ error: e.message }); });
  out.on('close', () => {
    release();
    if (res.headersSent) return;
    const now = fileSize(part);
    if (now > total) { fs.rmSync(part, { force: true }); return res.status(400).json({ error: 'サイズが一致しません。もう一度アップロードしてください', size: 0 }); }
    if (now < total) return res.json({ done: false, size: now });
    if (isBundle(final)) {
      // 本番データ一式：取り出して、zip 自体は残さない
      let result;
      try { result = importBundle(part); } catch (e) {
        fs.rmSync(part, { force: true });
        console.error('[bundle] 読み込めませんでした：' + e.message);
        return res.status(400).json({ error: e.message, size: 0 });
      }
      fs.rmSync(part, { force: true });
      return res.json({ done: true, size: now, file: path.basename(final), bundle: result });
    }
    try {
      fs.renameSync(part, final);
    } catch (e) {
      return res.status(500).json({ error: e.message });
    }
    existsCache.clear();
    engine.contentChanged();
    res.json({ done: true, size: now, file: path.basename(final) });
  });
});

// ファイル名の変更（タイムライン・ゲームなどの使用箇所も新しい名前に置き換える）
app.post('/api/media/rename', requireAdmin, express.json(), (req, res) => {
  const { from: a, to: b } = req.body || {};
  const from = mediaPath(a);
  const to = mediaPath(b);
  if (!from || !to) return res.status(400).json({ error: 'ファイル名が正しくありません' });
  if (!fs.existsSync(from)) return res.status(404).json({ error: 'ファイルが見つかりません' });
  if (kindOf(from) !== kindOf(to)) return res.status(400).json({ error: '拡張子（種類）は変更できません' });
  if (from !== to && fs.existsSync(to)) return res.status(409).json({ error: '同じ名前のファイルが既にあります' });
  fs.renameSync(from, to);
  const oldName = path.basename(from);
  const newName = path.basename(to);
  const refs = replaceRefs(store.content, oldName, newName);
  if (store.live.bgm && store.live.bgm.file === oldName) store.live.bgm.file = newName;
  existsCache.clear();
  engine.contentChanged();
  res.json({ ok: true, file: newName, refs });
});

// 1回で送るアップロード（旧方式・互換用）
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
const TEAM_COLORS = ['#d9b45f', '#5b7fc4', '#c8473c', '#5fae7a', '#9a7fd1', '#d98a3c'];
// 事業部の表記ゆれをそろえる（CR / Alliance / HR。アライアンス・ｱﾗｲｱﾝｽ なども Alliance に）
function normDivision(v) {
  const t = String(v || '').normalize('NFKC').trim();
  if (!t) return '';
  if (/^cr$/i.test(t)) return 'CR';
  if (/^(alliance|アライアンス|al)$/i.test(t)) return 'Alliance';
  if (/^hr$/i.test(t)) return 'HR';
  return t;
}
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
    const [team, name, role = '', join = '', division = ''] = r;
    if (!name) continue;
    out.push({
      team: team || '未所属',
      division: normDivision(division),
      name,
      role: /子|child|kid|ジュニア/i.test(role) ? 'child' : 'adult',
      title: /司会/.test(role) ? '司会' : '',
      leader: /代表|リーダー|leader/i.test(role),
      competing: !/^(ー|-|－|×|x|no|不参加|対象外)$/i.test(join),
    });
  }
  return out;
}
function importRoster({ text, layout = 'rows', mode = 'replace' }) {
  const list = parseRoster(text, layout);
  if (!list.length) return { error: '名簿を読み取れませんでした' };
  const r = applyRoster(list, mode);
  store.normalizeContent();
  engine.contentChanged();
  return { ok: true, count: r.people.length };
}

// 名簿を反映する。置き換えのときも、同じチーム・同じ名前の人は ID・QR・写真・アバターを引き継ぐ
// （名簿を貼り直しても、登録済みの写真やログインが消えないように）
function applyRoster(list, mode = 'replace') {
  const c = store.content;
  const cleanTeam = (n) => String(n).replace(/^team\s*/i, '').trim();
  const oldPeople = c.participants;
  const oldTeams = c.teams;
  const teamNameOf = (p) => (oldTeams.find((t) => t.id === p.teamId) || {}).name || '';
  const reused = new Set();
  const previous = (name, teamName) => {
    if (mode !== 'replace') return null;
    const p = oldPeople.find((x) => !reused.has(x) && x.name === name && teamNameOf(x) === teamName);
    if (p) reused.add(p);
    return p || null;
  };
  if (mode === 'replace') {
    const names = [...new Set(list.map((x) => cleanTeam(x.team)))];
    c.teams = names.map((name, i) => {
      const old = oldTeams.find((t) => t.name === name) || oldTeams[i] || {};
      const div = (list.find((x) => cleanTeam(x.team) === name && x.division) || {}).division || old.division || '';
      return { id: old.id || newId('t'), name, unit: old.unit || '', color: old.color || TEAM_COLORS[i % TEAM_COLORS.length], leaderId: '', division: div };
    });
    c.participants = [];
  }
  const usedAgent = new Set(c.participants.map((p) => p.agentId));
  // 引き継ぐ人の番号を先に押さえる（新しい人と番号がかぶらないように）
  const prevs = list.map((x) => previous(x.name, cleanTeam(x.team)));
  prevs.forEach((p) => { if (p && p.agentId) usedAgent.add(p.agentId); });
  let n = 0;
  const nextAgent = () => { let id; do { n += 1; id = 'LV-' + String(n).padStart(3, '0'); } while (usedAgent.has(id)); usedAgent.add(id); return id; };
  const people = [];
  list.forEach((x, i) => {
    let t = c.teams.find((tm) => tm.name === cleanTeam(x.team));
    if (!t) {
      t = { id: newId('t'), name: cleanTeam(x.team), unit: '', color: TEAM_COLORS[c.teams.length % TEAM_COLORS.length], leaderId: '', division: x.division || '' };
      c.teams.push(t);
    } else if (x.division && !t.division) t.division = x.division;
    const prev = prevs[i];
    const p = {
      id: prev ? prev.id : newId('p'), token: prev ? prev.token : newToken(), agentId: (prev && prev.agentId) || nextAgent(), name: x.name, teamId: t.id,
      role: x.role, competing: x.competing, title: x.title || (prev && prev.title) || '', avatar: (prev && prev.avatar) || '', photo: (prev && prev.photo) || '',
    };
    c.participants.push(p);
    people.push(p);
  });
  // チーム戦の回答代表者：名簿で「代表」の人。指定がなければ、前の代表者がまだチームにいればそのまま
  for (const t of c.teams) {
    const i = list.findIndex((x, k) => x.leader && people[k].teamId === t.id && x.role !== 'child' && x.competing !== false);
    const oldT = oldTeams.find((o) => o.id === t.id);
    const keep = oldT && oldT.leaderId && c.participants.some((p) => p.id === oldT.leaderId && p.teamId === t.id) ? oldT.leaderId : '';
    if (i >= 0) t.leaderId = people[i].id;
    else if (!t.leaderId && keep) t.leaderId = keep;
    if (t.leaderId && !c.participants.some((p) => p.id === t.leaderId && p.teamId === t.id && p.role !== 'child' && p.competing !== false)) t.leaderId = '';
  }
  return { people };
}

// 写真つきの名簿ファイル（.json）。名前と写真を GitHub（公開）に置かずに、運営画面から読み込む
// { participants: [{ team, name, role: 'adult'|'child', competing, leader: true（チーム戦の回答代表者）, title, division, photo: 'data:image/webp;base64,…' または media のファイル名 }] }
const PHOTO_MAX = 8 * 1024 * 1024;
function savePhoto(p, photo) {
  const v = String(photo || '').trim();
  if (!v) return false;
  const m = /^data:image\/(png|jpe?g|webp);base64,([A-Za-z0-9+/=\s]+)$/.exec(v);
  if (!m) {
    // 既に media にあるファイル名
    const f = mediaPath(v);
    if (f && kindOf(f) === 'image' && fs.existsSync(f)) { p.photo = path.basename(f); return true; }
    return false;
  }
  const buf = Buffer.from(m[2], 'base64');
  if (!buf.length || buf.length > PHOTO_MAX) return false;
  const ext = m[1] === 'png' ? 'png' : m[1] === 'webp' ? 'webp' : 'jpg';
  const file = `agent-${p.agentId || p.id}.${ext}`;
  const dest = mediaPath(file);
  if (!dest) return false;
  fs.writeFileSync(dest + '.tmp', buf);
  fs.renameSync(dest + '.tmp', dest);
  p.photo = file;
  return true;
}
function importRosterPack(b) {
  const src = b && Array.isArray(b.participants) ? b.participants : null;
  if (!src || !src.length) return { error: '名簿ファイルの形式が正しくありません（participants がありません）' };
  const list = src.filter((x) => x && String(x.name || '').trim()).map((x) => ({
    team: String(x.team || '未所属'),
    division: normDivision(x.division),
    name: String(x.name).trim().slice(0, 60),
    role: x.role === 'child' || /子|child|kid|ジュニア/i.test(String(x.role || '')) ? 'child' : 'adult',
    title: String(x.title || '').slice(0, 30),
    leader: x.leader === true,
    competing: x.competing !== false,
  }));
  if (!list.length) return { error: '名前のある参加者がいません' };
  existsCache.clear();
  const { people } = applyRoster(list, b.mode === 'append' ? 'append' : 'replace');
  let photos = 0;
  const named = src.filter((x) => x && String(x.name || '').trim());
  people.forEach((p, i) => { if (savePhoto(p, named[i].photo)) photos += 1; });
  existsCache.clear();
  store.normalizeContent();
  engine.contentChanged();
  const leaders = store.content.teams.filter((t) => t.leaderId).length;
  return { ok: true, count: people.length, photos, teams: store.content.teams.length, leaders };
}
app.post('/api/import/roster-pack', requireAdmin, express.json({ limit: '60mb' }), (req, res) => {
  try {
    const r = importRosterPack(req.body || {});
    if (r.error) return res.status(400).json(r);
    res.json(r);
  } catch (e) {
    console.error('[roster-pack]', e);
    res.status(500).json({ error: e.message });
  }
});

// 本番データ一式（.zip）：中の BGM・画像・動画を media に（同じ名前は置き換え）、名簿ファイル（participants の入った .json）を参加者に反映
// 先に全部を読んで確かめてから書き込む（途中で壊れていたら何も変えない）。本番中（本番スタート後）は名簿だけ読み込まない
const MAX_BUNDLE = 1024 * 1024 * 1024;
function importBundle(zipPath) {
  const zip = readZip(fs.readFileSync(zipPath));
  const skip = (n) => /(^|\/)__MACOSX\//.test(n) || /(^|\/)\./.test(n);
  const usable = zip.entries.filter((e) => !skip(e.name));
  const skipped = [];
  const media = [];
  let rosterPack = null;
  let rosterFile = '';
  // 1) 読んで確かめる（ここで失敗したら何も変わらない）
  for (const e of usable) {
    const base = e.name.split('/').pop();
    if (path.extname(base).toLowerCase() === '.json') {
      let j = null;
      try { j = JSON.parse(zip.read(e).toString('utf8').replace(/^\uFEFF/, '')); } catch (err) { if (/zip/.test(err.message)) throw err; j = null; }
      if (!j || !Array.isArray(j.participants) || !j.participants.length) { skipped.push(base); continue; }
      if (rosterPack) { skipped.push(base + '（名簿は1つだけ読み込みます）'); continue; }
      rosterPack = j; rosterFile = base;
      continue;
    }
    const dest = mediaPath(base);
    const kind = kindOf(base);
    if (!dest || kind === 'other') { skipped.push(base); continue; }
    media.push({ e, dest, kind, data: zip.read(e) });
  }
  const L = store.live;
  const live = L.sceneIndex > 0 && !(L.rehearsal && L.rehearsal.on); // 本番の進行中（ロビー以外の場面）
  if (rosterPack && live) { skipped.push(`${rosterFile}（本番中は名簿を読み込みません。ロビーに戻してから読み込んでください）`); rosterPack = null; }
  if (!media.length && !rosterPack) throw new Error('zip の中に、読み込める名簿ファイル・BGM・画像・動画がありません');
  const total = media.reduce((t, m) => t + m.data.length, 0);
  const st = storageInfo([]);
  if (st.free != null && st.free < total + 50 * 1024 * 1024) throw new Error('保存先の空き容量が足りません');
  // 2) 一時ファイルに書いてから、まとめて置き換える
  const tmps = [];
  try {
    for (const m of media) { fs.writeFileSync(m.dest + '.bundle-tmp', m.data); tmps.push(m.dest + '.bundle-tmp'); }
  } catch (err) {
    for (const t of tmps) fs.rmSync(t, { force: true });
    throw new Error('ファイルを保存できませんでした：' + err.message);
  }
  const files = [];
  for (const m of media) {
    const tmp = m.dest + '.bundle-tmp';
    try {
      fs.renameSync(tmp, m.dest);
    } catch (err) {
      // Windows で再生中のファイルは置き換えられないことがある → 上書きコピーを試す
      try { fs.copyFileSync(tmp, m.dest); fs.rmSync(tmp, { force: true }); } catch (err2) {
        fs.rmSync(tmp, { force: true });
        skipped.push(`${path.basename(m.dest)}（使用中のため置き換えられませんでした）`);
        continue;
      }
    }
    files.push({ file: path.basename(m.dest), kind: m.kind, size: m.data.length });
  }
  existsCache.clear();
  // 3) 名簿（写真がファイル名で指定されていても見つかるように、ファイルのあと）
  let roster = null;
  if (rosterPack) {
    const r = importRosterPack(rosterPack);
    if (r.error) skipped.push(`${rosterFile}（${r.error}）`);
    else roster = { file: rosterFile, ...r };
  }
  engine.contentChanged();
  console.log(`[bundle] ファイル ${files.length}件${roster ? `・名簿 ${roster.count}人（写真 ${roster.photos}枚）` : ''}${skipped.length ? `・読み込まなかったもの ${skipped.length}件` : ''}`);
  return { files, roster, skipped };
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
  const media = listMedia();
  return {
    content: c,
    media,
    storage: storageInfo(media),
    info: { base: baseUrl(), joinUrl: baseUrl() + '/play', cueUrl: baseUrl() + '/cue', lan: lanAddresses().map((ip) => `http://${ip}:${PORT}`), staffPassword: store.secret.staffPassword, tunnel: TUNNEL ? (tunnelUrl || 'starting') : null },
  };
}

// 会場画面の隅に出す「ログインし直す人はこちら」の QR。
// インターネット公開の URL は、アプリを起動し直したときやトンネルがつなぎ直したときに変わり、スマホがつながらなくなる。
// 本番の途中でそうなったら自動で 5 分出す（運営画面のボタンでも出す・消すができる）
let joinQrUntil = 0;
let joinQrTimer = null;
let joinQrManual = false;
function setJoinQr(ms, manual = false) {
  clearTimeout(joinQrTimer);
  joinQrUntil = ms > 0 ? Date.now() + ms : 0;
  joinQrManual = ms > 0 && manual;
  if (ms > 0) joinQrTimer = setTimeout(() => { joinQrUntil = 0; engine.changed(); }, ms);
  engine.changed();
}
// 本番の途中か（本番スタート後で、ログイン待機などのロビーではない）
function showInProgress() {
  const s = engine.scene();
  return !!(store.live.eventStartedAt && s && s.type !== 'lobby');
}

function flush() {
  flushTimer = null;
  const scores = engine.scores();
  const pub = engine.publicView(scores);
  pub.joinUrl = baseUrl() + '/play';
  // 自動で出すのは、インターネット公開の URL が決まってから（つなぎ直しの途中は出さない）。
  // 運営がボタンで出したときは、トンネルが使えなくても会場 Wi-Fi 用の URL で出す
  pub.joinQr = joinQrUntil > Date.now() && (!TUNNEL || !!tunnelUrl || joinQrManual);
  let kids = null;
  let admin = null;
  let content = null;
  let staff = null;
  for (const socket of io.sockets.sockets.values()) {
    const { role, pid } = socket.data;
    if (role === 'admin') {
      if (!admin) { admin = engine.adminLive(scores); admin.joinQr = { on: pub.joinQr, until: joinQrUntil }; }
      if (contentDirty) { content = content || adminContent(); socket.emit('content', content); }
      socket.emit('view', pub);
      socket.emit('admin', admin);
    } else if (role === 'kids') {
      kids = kids || engine.kidsView();
      socket.emit('kids', kids);
    } else if (role === 'staff') {
      staff = staff || engine.staffView();
      socket.emit('staff', staff);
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
  if (socket.data.pid !== p.id) {
    if (socket.data.pid) setOnline(socket.data.pid, -1);
    socket.data.pid = p.id;
    setOnline(p.id, +1);
  }
  // 同じスマホで選び直したときも、ログインの記録が消されていたら作り直す（運営画面で記録を消したあとなど）
  const L = store.live;
  if (!L.logins[p.id]) {
    L.logins[p.id] = { firstAt: Date.now(), avatar: '' };
    L.loginOrder.push(p.id);
    engine.fx('entry', { pid: p.id });
  }
  // リハーサルのダミー参加者として入っていた人が、本物のスマホでつながったら本物のログインにする
  if (L.logins[p.id].bot) L.logins[p.id] = { firstAt: Date.now(), avatar: '' };
  L.logins[p.id].lastSeen = Date.now();
}

// ロビー（開始前の待機・ログイン待機）かどうか。ゲームはまだ始まっていないので、名前を選び直したらログインの記録も消す
function beforeStart() {
  const s = engine.scene();
  if (!s) return !store.live.eventStartedAt;
  return s.type === 'lobby';
}

// ログインの記録を消す（次にログインしたとき、もう一度「参戦」演出が出る）
function forgetLogin(pid) {
  const L = store.live;
  delete L.logins[pid];
  L.loginOrder = (L.loginOrder || []).filter((x) => x !== pid);
}

// 進行をリセットしたあと、いまつながっているスマホを「ログイン済み」に戻す（再読み込みしなくてよいように）
function relogConnected() {
  const L = store.live;
  for (const sk of io.sockets.sockets.values()) {
    const pid = sk.data.pid;
    if (!pid || L.logins[pid]) continue;
    L.logins[pid] = { firstAt: Date.now(), avatar: '', lastSeen: Date.now() };
    L.loginOrder.push(pid);
  }
}

// 応援スタンプ：スマホ → 会場画面（保存はしない）。1人 3 秒に 5 回まで
const CHEERS = ['🔥', '👏', '😂', '😱', '🎉', '💯'];
const cheerLog = new Map();
function sendCheer(pid, { e } = {}) {
  if (!CHEERS.includes(e)) return { error: 'このスタンプは送れません' };
  if (!engine.cheerAllowed()) return { error: '今は応援スタンプを送れません' };
  const now = Date.now();
  const recent = (cheerLog.get(pid) || []).filter((t) => now - t < 3000);
  if (recent.length >= 5) return { limited: true };
  recent.push(now);
  cheerLog.set(pid, recent);
  const p = engine.participant(pid);
  if (!p) return { error: '参加者が見つかりません' };
  const t = engine.team(p.teamId) || {};
  const msg = { e, name: p.name, color: t.color || '#d6b46a' };
  for (const sk of io.sockets.sockets.values()) if (sk.data.role === 'screen') sk.emit('cheer', msg);
  return {};
}

const ok = (cb, data = {}) => typeof cb === 'function' && cb({ ok: true, ...data });
const fail = (cb, error) => typeof cb === 'function' && cb({ ok: false, error });
// エラーのときも、ほかの項目（間違い探しの待ち時間 lockUntil など）はそのまま返す
const reply = (cb, r) => (r && r.error ? typeof cb === 'function' && cb({ ...r, ok: false }) : ok(cb, r || {}));

io.on('connection', (socket) => {
  const auth = socket.handshake.auth || {};
  const role = ['admin', 'player', 'kids', 'staff', 'screen'].includes(auth.role) ? auth.role : 'screen';
  socket.data.role = role;

  // 運営画面は運営パスワードのみ。子供カード・進行タイマーはスタッフ用パスワードでも可
  const authed = role === 'admin' ? auth.password === store.secret.adminPassword : isStaffPw(auth.password);
  if (['admin', 'kids', 'staff'].includes(role) && !authed) {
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
    const next = engine.scene(L.sceneIndex + 1);
    // 「この場面の前で自動進行を止める」場面（最終ランキング）には、動画が終わっても自動では進まない
    if (s && s.autoNext && next && !next.manualStart) engine.gotoScene(L.sceneIndex + 1);
    else engine.changed();
  });
  // 動画の長さ（自動進行で、動画が終わったことが届かないときの予備に使う）
  socket.on('screen:videoMeta', ({ cmdId, duration } = {}) => {
    const L = store.live;
    const d = Number(duration);
    if (!L.video || L.video.cmdId !== cmdId || !Number.isFinite(d) || d <= 0 || L.video.duration === Math.round(d)) return;
    L.video.duration = Math.round(d);
    engine.changed();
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
    // スマホの「名前を選び直す」。本番スタート前なら、ログインの記録も消す
    // （名前を押しまちがえた人も、本人がログインし直したときも、参戦演出がちゃんと出るように）
    socket.on('player:logout', (_payload, cb) => {
      const pid = socket.data.pid;
      if (pid) setOnline(pid, -1);
      socket.data.pid = null;
      if (pid && beforeStart() && !engine.online.get(pid)) forgetLogin(pid);
      engine.changed();
      ok(cb);
    });
    const withPid = (fn) => (payload, cb) => {
      if (!socket.data.pid) return fail(cb, 'ログインしてください');
      try { reply(cb, fn(socket.data.pid, payload || {})); } catch (e) { console.error(e); fail(cb, 'エラーが発生しました'); }
    };
    socket.on('player:answer', withPid((pid, p) => engine.submitAnswer(pid, p)));
    socket.on('player:draft', withPid((pid, p) => engine.setDraft(pid, p)));
    socket.on('player:tap', withPid((pid, p) => engine.tapMark(pid, p)));
    socket.on('player:submitSheet', withPid((pid, p) => engine.submitSheet(pid, p)));
    socket.on('player:rush', withPid((pid, p) => engine.rushAnswer(pid, p)));
    socket.on('player:hunt', withPid((pid, p) => engine.huntAnswer(pid, p)));
    socket.on('player:accuse', withPid((pid, p) => engine.huntAccuse(pid, p)));
    socket.on('player:cheer', withPid((pid, p) => sendCheer(pid, p)));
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
      L.paused = true; engine.pauseTimer(); engine.pauseSceneAuto();
      L.video = { ...L.video, cmd: 'pause', cmdId: L.video.cmdId + 1 };
      engine.changed(); return {};
    case 'resume':
      L.paused = false; engine.resumeTimer(); engine.resumeSceneAuto();
      if (L.video.state === 'playing') L.video = { ...L.video, cmd: 'resume', cmdId: L.video.cmdId + 1 };
      engine.changed(); return {};
    case 'autoCancel': engine.cancelSceneAuto(); engine.changed(); return {};
    case 'autoPilot': engine.setAutoPilot(!!a.on); return {};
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
      if (cmd === 'play' || cmd === 'restart') L.video.playAt = Date.now();
      engine.changed(); return {};
    }
    case 'bgm':
      L.bgm = { ...L.bgm, file: a.file || '', next: '', cmdId: L.bgm.cmdId + 1 };
      if (a.volume !== undefined) L.bgm.volume = Math.max(0, Math.min(1, Number(a.volume)));
      engine.changed(); return {};
    case 'bgmVolume':
      L.bgm = { ...L.bgm, volume: Math.max(0, Math.min(1, Number(a.volume))), volId: (L.bgm.volId || 0) + 1 };
      engine.changed(); return {};
    case 'sfx': engine.fx('sfx', { name: a.name, file: a.file || '' }); engine.changed(); return {};
    case 'replayEntries': engine.fx('replayEntries', { order: L.loginOrder }); engine.changed(); return {};
    // 運営画面からの試し再生。どのシーン中でも全画面の参戦演出で流す
    case 'entryFx': engine.fx('replayEntries', { order: [a.pid] }); engine.changed(); return {};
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
    case 'cue': {
      // 進行タイマー画面（司会・スタッフ）へのカンペ。空文字で消去
      const text = String(a.text || '').trim().slice(0, 200);
      L.cue = text ? { id: ((L.cue && L.cue.id) || 0) + 1, text, at: Date.now() } : null;
      engine.changed();
      return {};
    }
    case 'scheduleBase':
      // リハーサル用：今のシーンを「定刻」とみなして予定時刻をずらす。clear で時刻表どおりに戻す
      if (a.mode === 'clear') L.scheduleBase = null;
      else {
        const row = schedule.plan(c.meta, c.scenes).rows[L.sceneIndex];
        L.scheduleBase = row ? L.sceneStartedAt - row.start * 1000 : null;
      }
      engine.changed();
      return {};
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
      forgetLogin(a.pid);
      engine.changed();
      return {};
    }
    // 本番前に、テストでログインした分を全部消す：全員のスマホをログアウト（名前の一覧に戻す）。
    // 当日みんながログインしたとき、一人ずつ「参戦」演出が出る
    case 'clearAllLogins': {
      L.logins = {};
      L.loginOrder = [];
      for (const sk of io.sockets.sockets.values()) {
        if (sk.data.role !== 'player' || !sk.data.pid) continue;
        setOnline(sk.data.pid, -1);
        sk.data.pid = null;
        sk.emit('logged_out');
      }
      engine.changed();
      return {};
    }
    // 会場画面の隅にログイン用の QR を出す（10分）・消す
    case 'joinQr': setJoinQr(a.on ? 10 * 60 * 1000 : 0, true); return {};
    case 'resetLive': engine.clearTimer(); store.resetLive(); relogConnected(); engine.rebuildKeyIndex(); engine.bots.reset(); engine.gotoScene(0); engine.contentChanged(); return {};
    // リハーサル：始める・終えるときに進行・回答・COIN を消して、ロビーに戻す。
    // スマホのログイン（アバター）はそのまま。消す前の状態は data/ に自動でバックアップされる。企画内容（問題・名簿・写真）もそのまま。
    case 'rehearsal': {
      const on = !!a.on;
      // リハーサルのダミー参加者（bot）のログインは消す
      const logins = Object.fromEntries(Object.entries(L.logins || {}).filter(([, v]) => !(v && v.bot)));
      const keep = { logins, loginOrder: (L.loginOrder || []).filter((pid) => logins[pid]) };
      const prev = L.rehearsal || null;
      engine.clearTimer();
      store.resetLive();
      Object.assign(store.live, keep);
      if (on) {
        const speed = [1, 5, 10, 20, 60].includes(Number(a.speed)) ? Number(a.speed) : 1;
        // リハーサルは自動進行で通す。終わったら、始める前の設定（自動／手動）に戻す
        const prevAutoPilot = prev && prev.on ? prev.prevAutoPilot : store.content.meta.autoPilot !== false;
        store.live.rehearsal = { on: true, speed, bots: a.bots !== false, startedAt: Date.now(), prevAutoPilot };
        store.content.meta.autoPilot = true;
      } else if (prev && prev.on && prev.prevAutoPilot === false) {
        store.content.meta.autoPilot = false;
      }
      relogConnected();
      engine.rebuildKeyIndex();
      engine.bots.reset();
      engine.gotoScene(0);
      engine.contentChanged();
      return {};
    }
    // チーム戦の回答代表者を変える（代表者のスマホが使えなくなったときなど）。空で「代表者なし（全員回答できる）」
    case 'setLeader': {
      const t = c.teams.find((x) => x.id === a.teamId);
      if (!t) return { error: 'チームが見つかりません' };
      const p = a.pid ? c.participants.find((x) => x.id === a.pid && x.teamId === t.id) : null;
      if (a.pid && !p) return { error: 'このチームの参加者ではありません' };
      if (p && (p.role === 'child' || p.competing === false)) return { error: '子供・競技対象外の人は代表者にできません（大人を選んでください）' };
      t.leaderId = p ? p.id : '';
      engine.contentChanged();
      return {};
    }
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
  console.log(`  進行タイマー http://localhost:${PORT}/cue`);
  console.log(`  参加者     ${baseUrl()}/play`);
  if (lan.length) console.log(`  LAN        ${lan.join('  ')}`);
  console.log('');
  console.log(`  運営パスワード: ${store.secret.adminPassword}${process.env.ADMIN_PASSWORD ? '（環境変数）' : '（data/secret.json）'}`);
  console.log(`  スタッフ用パスワード（進行タイマー・子供カード）: ${store.secret.staffPassword}`);
  console.log('');
  if (TUNNEL) {
    console.log('  インターネット公開を準備しています…（10〜30秒）');
    require('./lib/tunnel').start({
      port: PORT,
      binDir: path.join(__dirname, 'bin'),
      onUrl: (u) => {
        const prev = tunnelUrl;
        tunnelUrl = u;
        // 本番の途中で URL が決まった・変わった（起動し直し／つなぎ直し）→ 会場画面の隅に QR を 5 分出す
        if (u && u !== prev && showInProgress()) setJoinQr(5 * 60 * 1000);
        if (u) {
          console.log('');
          console.log(`  ✅ インターネット公開中： ${u}/play`);
          console.log('     参加者はモバイル回線のまま、会場画面の QR から参加できます。');
          console.log(`     会場画面はこの PC で http://localhost:${PORT}/screen を開いてください（動画がネットを通らない）。`);
          console.log('');
        }
        engine.contentChanged(); // 会場画面・運営画面の QR を切り替える
      },
    });
  }
});

const shutdown = () => { store.saveNow(); process.exit(0); };
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
