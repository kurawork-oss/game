/* 運営画面（進行・制作・設定） */
(function () {
  'use strict';
  const { esc, $ } = Z;
  const PW_KEY = 'livant_admin_pw';
  let pw = localStorage.getItem(PW_KEY) || '';
  let socket = null;
  let C = null; // 企画データ（編集用コピー）
  let MEDIA = [];
  let INFO = {};
  let A = null; // 本番の進行状態
  let tab = (location.hash || '#live').slice(1);
  let selGame = 0;
  const open = new Set();
  let showAnswers = false;
  let needRender = false;
  const saveTimers = {};
  let lastTabRender = 0;

  const TYPE_LABEL = { lobby: 'ログイン待機', story: 'ストーリー', vs: 'VS演出', game: 'ゲーム', evidence: '証拠ファイル', ranking: 'ランキング', awards: '表彰', break: '休憩・幕間', ending: 'エンディング' };
  const S = Z.sched;
  // 差し替えできる効果音（会場画面で鳴る音）
  const SOUND_KEYS = [['start', 'スタート（ゲーム開始・記憶タイム開始）'], ['question', '出題'], ['close', '締切'], ['timeup', 'タイムアップ'],
    ['drumroll', '正解発表の前のドラムロール'], ['reveal', '正解発表・答え合わせ'], ['fanfare', '結果発表'], ['tick', '残り5秒のカウント'], ['entry', '参加者の参戦'], ['evidence', '証拠入手'], ['notice', '通知・提出']];
  const soundTable = (base, cur, note) => `<table class="t"><tr><th style="width:38%">鳴るタイミング</th><th>音声ファイル（${note}）</th></tr>${SOUND_KEYS.map(([k, label]) => `<tr><td>${label}</td><td>${F('', `${base}.${k}`, 'media', { kind: 'audio', ph: (cur && cur[k]) || '内蔵の音' })}</td></tr>`).join('')}</table>`;
  const DIV_OPTS = [['', '（未設定）'], ['CR', 'CR'], ['Alliance', 'アライアンス'], ['HR', 'HR']];
  const divLabel = (d) => (DIV_OPTS.find((o) => o[0] === d) || [d, d])[1];
  const divisional = (g) => g.mode !== 'host' || g.questions.some((q) => q.division);
  const activeCount = (g) => {
    if (g.memory && g.memory.sets) {
      const ids = g.memory.sets.filter((st) => !st.spare).map((st) => st.id);
      return g.questions.filter((q) => ids.includes(q.set)).length;
    }
    return g.questions.filter((q) => !q.spare).length;
  };
  const MODE_LABEL = { host: '1問ずつ（運営が進行）', sheet: 'まとめて回答（全問表示・提出）', rush: 'スピード回答（個人が連続回答）', hunt: '謎解き捜査（地図・資料・謎 → 告発）' };
  const QTYPE_LABEL = { choice: '選択式（4択・10択など）', tap: '画像タップ（間違い探し）', text: '文字入力', grid: '盤面うめ（覚えた盤面のマスを埋める）' };

  // ---------------------------------------------------------
  // ユーティリティ
  // ---------------------------------------------------------
  const getP = (obj, path) => path.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);
  const setP = (obj, path, val) => {
    const ks = path.split('.');
    let o = obj;
    for (let i = 0; i < ks.length - 1; i++) {
      if (o[ks[i]] == null) o[ks[i]] = /^\d+$/.test(ks[i + 1]) ? [] : {};
      o = o[ks[i]];
    }
    o[ks[ks.length - 1]] = val;
  };
  const rid = (p) => p + Math.random().toString(36).slice(2, 8);
  const clone = (x) => JSON.parse(JSON.stringify(x));
  const game = (id) => C.games.find((g) => g.id === id);
  const person = (id) => C.participants.find((p) => p.id === id);
  const team = (id) => C.teams.find((t) => t.id === id);
  const subjName = (g, sid) => (g && g.scope === 'team' ? (team(sid) || {}).name : (person(sid) || {}).name) || sid;
  const fmtMS = (sec) => { sec = Math.max(0, Math.round(sec)); return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`; };
  // 時間管理：予定時刻・押し／巻き・終了見込み（public/js/schedule.js）
  const timeStatus = () => S.status({ meta: C.meta, scenes: C.scenes, live: A.live, now: Z.now() });
  const isEditing = () => { const a = document.activeElement; return a && $('#panel').contains(a) && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName) && a.type !== 'button'; };

  function setSafe(el, html) {
    if (!el || el._h === html) return;
    const a = document.activeElement;
    if (a && el.contains(a) && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName)) { el._pending = html; return; }
    el.innerHTML = html;
    el._h = html;
    el._pending = null;
  }
  document.addEventListener('focusout', () => setTimeout(() => {
    document.querySelectorAll('#panel [id]').forEach((el) => { if (el._pending) setSafe(el, el._pending); });
    if (needRender && !isEditing()) { needRender = false; renderTab(); }
  }, 50));

  async function act(type, payload = {}, { quiet = false } = {}) {
    const r = await Z.emit(socket, 'admin:action', { type, ...payload });
    if (!r.ok && !quiet) Z.toast(r.error || '失敗しました', 'error');
    return r;
  }

  function saveKey(key) {
    clearTimeout(saveTimers[key]);
    $('#saveState').textContent = '保存待ち…';
    saveTimers[key] = setTimeout(async () => {
      const r = await act('saveContent', { key, value: C[key] });
      delete saveTimers[key];
      $('#saveState').textContent = r.ok ? `保存済み ✓ ${new Date().toLocaleTimeString('ja-JP')}` : '保存失敗！';
    }, 450);
  }

  // ---------------------------------------------------------
  // ログイン・接続
  // ---------------------------------------------------------
  function login(msg) {
    $('#shell').classList.add('hidden');
    const box = $('#loginBox');
    box.classList.remove('hidden');
    box.innerHTML = `<form id="lf"><div class="logo">LIVANT</div><div class="muted">運営画面 ・ ZERO SYSTEM</div>
      ${msg ? `<div style="color:var(--danger)">${esc(msg)}</div>` : ''}
      <input type="password" id="pwi" placeholder="運営パスワード" autocomplete="current-password" autofocus>
      <button class="btn primary" style="padding:12px;font-size:16px">ログイン</button>
      <small class="muted">パスワードはサーバー起動時のログ、または data/secret.json に表示されています</small></form>`;
    $('#lf').onsubmit = (e) => { e.preventDefault(); pw = $('#pwi').value.trim(); localStorage.setItem(PW_KEY, pw); start(); };
  }

  function start() {
    if (socket) socket.close();
    socket = Z.connect({ role: 'admin', password: pw });
    socket.on('auth_error', (m) => { socket.close(); login(m); });
    socket.on('content', (d) => {
      if (!C) C = clone(d.content);
      else for (const k of Object.keys(d.content)) if (!saveTimers[k]) C[k] = clone(d.content[k]);
      MEDIA = d.media || [];
      STORAGE = d.storage || null;
      INFO = d.info || {};
      updateDatalists();
      if (picker) refreshPicker();
      $('#loginBox').classList.add('hidden');
      $('#shell').classList.remove('hidden');
      if (isEditing()) needRender = true; else renderTab();
    });
    socket.on('admin', (a) => {
      A = a;
      if (!C) return;
      if (tab === 'live') renderLive();
      else if (['people', 'coin', 'missions', 'story'].includes(tab) && Date.now() - lastTabRender > 1200) {
        if (isEditing()) needRender = true; else renderTab();
      }
    });
  }

  function updateDatalists() {
    for (const kind of ['video', 'audio', 'image']) {
      $('#dl-' + kind).innerHTML = MEDIA.filter((m) => m.kind === kind).map((m) => `<option value="${esc(m.file)}">`).join('');
    }
  }

  // ---------------------------------------------------------
  // タブ
  // ---------------------------------------------------------
  document.addEventListener('click', (e) => {
    const b = e.target.closest('#nav button[data-tab]');
    if (!b) return;
    tab = b.dataset.tab;
    location.hash = tab;
    renderTab();
    window.scrollTo(0, 0);
  });

  function renderTab() {
    if (!C) return;
    lastTabRender = Date.now();
    document.querySelectorAll('#nav button[data-tab]').forEach((b) => b.classList.toggle('on', b.dataset.tab === tab));
    const panel = $('#panel');
    const y = window.scrollY;
    const html = {
      live: liveHTML, timeline: timelineHTML, games: gamesHTML, people: peopleHTML, coin: coinHTML,
      missions: missionsHTML, story: storyHTML, media: mediaHTML, settings: settingsHTML,
    }[tab] || liveHTML;
    panel.innerHTML = html();
    enhanceMediaInputs(panel);
    if (tab === 'live') { fitPreview(); renderLive(); }
    window.scrollTo(0, y);
  }

  // ---------------------------------------------------------
  // フォーム部品（data-bind で企画データに直接書き込み・自動保存）
  // ---------------------------------------------------------
  function F(label, path, type = 'text', o = {}) {
    const v = getP(C, path);
    const rr = o.rerender ? ' data-rerender="1"' : '';
    let input = '';
    switch (type) {
      case 'number': input = `<input type="number" data-bind="${path}" data-type="number" value="${esc(v == null ? '' : v)}" step="${o.step || 1}"${rr}>`; break;
      case 'textarea': input = `<textarea data-bind="${path}" rows="${o.rows || 3}"${rr} placeholder="${esc(o.ph || '')}">${esc(v == null ? '' : v)}</textarea>`; break;
      case 'lines': input = `<textarea data-bind="${path}" data-type="lines" rows="${o.rows || 4}"${rr} placeholder="${esc(o.ph || '1行に1つ')}">${esc((v || []).join('\n'))}</textarea>`; break;
      case 'options': input = `<textarea data-bind="${path}" data-type="options" rows="${o.rows || 4}" data-rerender="1" placeholder="1行に1つ">${esc((v || []).map((x) => x.text).join('\n'))}</textarea>`; break;
      case 'check': return `<label class="chk ${o.cls || ''}"><input type="checkbox" data-bind="${path}" data-type="bool" ${v ? 'checked' : ''}${rr}> ${esc(label)}</label>`;
      case 'select': input = `<select data-bind="${path}" data-type="${o.num ? 'number' : o.nullnum ? 'nullnum' : ''}"${rr}>${o.options.map(([val, lab]) => `<option value="${esc(val)}" ${String(v == null ? '' : v) === String(val) ? 'selected' : ''}>${esc(lab)}</option>`).join('')}</select>`; break;
      case 'color': input = `<input type="color" data-bind="${path}" value="${esc(v || '#000000')}">`; break;
      case 'media': input = `<input data-bind="${path}" value="${esc(v || '')}" list="dl-${o.kind || 'video'}" placeholder="${esc(o.ph || 'ファイル名（「選ぶ」でライブラリから）')}">`; break;
      case 'ids': return `<div class="f ${o.cls || ''}"><span>${esc(label)}</span><div class="checks">${o.options.map(([id, lab]) => `<label class="chk"><input type="checkbox" data-bind-arr="${path}" value="${esc(id)}" ${(v || []).includes(id) ? 'checked' : ''}> ${esc(lab)}</label>`).join('') || '<span class="muted">（候補なし）</span>'}</div></div>`;
      default: input = `<input data-bind="${path}" ${o.dtype ? `data-type="${o.dtype}"` : ''} value="${esc(v == null ? '' : Array.isArray(v) ? v.join(',') : v)}" placeholder="${esc(o.ph || '')}"${rr}>`;
    }
    return `<label class="f ${o.cls || ''}"><span>${esc(label)}</span>${input}${o.help ? `<small>${esc(o.help)}</small>` : ''}</label>`;
  }

  function onBind(e) {
    const el = e.target;
    if (el.dataset.bind) {
      const path = el.dataset.bind;
      const t = el.dataset.type;
      let val = el.value;
      if (t === 'bool') val = el.checked;
      else if (t === 'number') val = el.value === '' ? 0 : Number(el.value);
      else if (t === 'nullnum') val = el.value === '' ? null : Number(el.value);
      else if (t === 'lines') val = el.value.split('\n').map((s) => s.trim()).filter(Boolean);
      else if (t === 'nums') val = el.value.split(/[,、\s]+/).filter(Boolean).map(Number).filter((n) => Number.isFinite(n));
      else if (t === 'options') {
        const prev = getP(C, path) || [];
        val = el.value.split('\n').map((s) => s.trim()).filter(Boolean).map((text, i) => ({ text, image: (prev[i] && prev[i].image) || '' }));
      }
      setP(C, path, val);
      saveKey(path.split('.')[0]);
      if (el.dataset.rerender && e.type === 'change') renderTab();
    } else if (el.dataset.bindArr && e.type === 'change') {
      const path = el.dataset.bindArr;
      const arr = (getP(C, path) || []).slice();
      const i = arr.indexOf(el.value);
      if (el.checked && i < 0) arr.push(el.value);
      if (!el.checked && i >= 0) arr.splice(i, 1);
      setP(C, path, arr);
      saveKey(path.split('.')[0]);
    }
  }
  document.addEventListener('input', onBind);
  document.addEventListener('change', onBind);

  // 配列操作（追加・削除・並べ替え・複製）
  const TEMPLATES = {
    scene_story: () => ({ id: rid('s'), type: 'story', code: '', title: '新しいストーリー', duration: 60, effect: 'none', video: '', bgm: 'none', characterId: '', lines: [], unlockEvidence: [], autoNext: false }),
    scene_game: () => ({ id: rid('s'), type: 'game', code: 'S-02', title: 'ゲーム', gameId: (C.games[0] || {}).id || '', duration: 420, bgm: '' }),
    scene_lobby: () => ({ id: rid('s'), type: 'lobby', code: 'S-00', title: 'ログイン待機', duration: 300, bgm: '', characterId: '', navigator: '' }),
    scene_vs: () => ({ id: rid('s'), type: 'vs', code: 'VS', title: '部隊紹介', duration: 60, bgm: '', characterId: '', navigator: '' }),
    scene_evidence: () => ({ id: rid('s'), type: 'evidence', code: 'S-07', title: '証拠ファイル', duration: 60, bgm: '', evidenceIds: [] }),
    scene_ranking: () => ({ id: rid('s'), type: 'ranking', code: 'WANTED', title: 'ランキング', duration: 60, bgm: '', rankingType: 'individual', topN: 0, stepReveal: true, hideValues: false, label: '' }),
    scene_awards: () => ({ id: rid('s'), type: 'awards', code: '表彰', title: '表彰', duration: 120, bgm: '', specialAwards: [] }),
    scene_ending: () => ({ id: rid('s'), type: 'ending', code: 'S-11', title: 'エンディング', duration: 230, video: '', bgm: '', bgmLoop: false, rollSec: 0, credits: [], message: 'THANK YOU' }),
    scene_break: () => ({ id: rid('s'), type: 'break', code: 'BREAK', title: '休憩', duration: 600, bgm: '', characterId: '', message: 'まもなく再開します', showClock: true }),
    q_choice: () => ({ id: rid('q'), type: 'choice', prompt: '新しい問題', options: [{ text: '選択肢A' }, { text: '選択肢B' }, { text: '選択肢C' }, { text: '選択肢D' }], answer: 0, points: 0, time: 0, image: '', explanation: '', kidCard: null }),
    q_choice10: () => ({ id: rid('q'), type: 'choice', prompt: '新しい問題（10択）', options: Array.from({ length: 10 }, (_, i) => ({ text: '選択肢' + (i + 1) })), answer: 0, points: 0, time: 0, image: '', explanation: '', kidCard: { text: '', hint: 'ジェスチャーで伝えよう！', image: '' } }),
    q_tap: () => ({ id: rid('q'), type: 'tap', prompt: '違うところをタップ！', image: '', image2: '', aspect: 0.75, spots: [], maxTaps: 8, points: 10, time: 0, explanation: '', options: [], answer: null }),
    q_text: () => ({ id: rid('q'), type: 'text', prompt: '答えを入力', answer: '', options: [], points: 10, time: 0, image: '', explanation: '' }),
    game_host: () => ({ id: rid('g'), code: 'MISSION', title: '新しいゲーム', subtitle: '', theme: '', mode: 'host', scope: 'individual', teamAward: 'members', timeLimit: 0, questionTime: 30, pointsPerCorrect: 10, draw: 0, shuffle: false, wrongLockMs: 0, goal: 0, introVideo: '', startBgm: '', bgm: '', navigator: { characterId: '', text: '' }, rules: [], unlockEvidence: [], memory: null, evolution: null, suspects: [], showEvidence: false, questions: [] }),
    game_sheet: () => ({ ...TEMPLATES.game_host(), mode: 'sheet', scope: 'team', timeLimit: 300, questionTime: 0 }),
    game_rush: () => ({ ...TEMPLATES.game_host(), mode: 'rush', timeLimit: 180, questionTime: 0, pointsPerCorrect: 5, shuffle: true, wrongLockMs: 2000, goal: 15 }),
    team: () => ({ id: rid('t'), name: '新しいチーム', unit: '', division: '', color: '#5fd08a', leaderId: '' }),
    participant: () => ({ id: rid('p'), token: null, agentId: 'LV-' + String(C.participants.length + 1).padStart(3, '0'), name: '新しい参加者', teamId: (C.teams[0] || {}).id || '', role: 'adult', competing: true, title: '', avatar: '', photo: '' }),
    character: () => ({ id: rid('c'), name: '新キャラ', role: '', emoji: '⭐', color: '#3fa7ff', image: '', description: '' }),
    evidence: () => ({ id: 'E-' + String(C.evidence.length + 1).padStart(2, '0'), title: '新しい証拠', detail: '', source: '', conclusion: '', image: '' }),
    monster: () => ({ id: rid('m'), name: '新モンスター', type: 'ほのお', color: '#ff7a59', colorName: 'あか', image: '', stage: 0, ability: '' }),
    mission: () => ({ id: rid('mi'), title: '新しいミッション', description: '', coin: 10, assignees: [] }),
    sfx: () => ({ name: '効果音', file: '' }),
  };

  document.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-op]');
    if (!b) return;
    const path = b.dataset.path;
    const arr = getP(C, path);
    if (!Array.isArray(arr)) return;
    const i = Number(b.dataset.i);
    const op = b.dataset.op;
    if (op === 'add') {
      const item = TEMPLATES[b.dataset.tpl]();
      arr.push(item);
      if (item.id) open.add(item.id);
      if (path === 'games') selGame = arr.length - 1;
    } else if (op === 'del') {
      if (!confirm('削除しますか？')) return;
      arr.splice(i, 1);
      if (path === 'games') selGame = Math.max(0, Math.min(selGame, arr.length - 1));
    } else if (op === 'up' && i > 0) [arr[i - 1], arr[i]] = [arr[i], arr[i - 1]];
    else if (op === 'down' && i < arr.length - 1) [arr[i + 1], arr[i]] = [arr[i], arr[i + 1]];
    else if (op === 'dup') {
      const copy = clone(arr[i]);
      if (copy.id) copy.id = rid(String(copy.id).replace(/[^a-z]/gi, '').slice(0, 2) || 'x');
      if ('token' in copy) copy.token = null;
      arr.splice(i + 1, 0, copy);
    }
    saveKey(path.split('.')[0]);
    renderTab();
  });

  // 折りたたみ
  document.addEventListener('click', (e) => {
    const h = e.target.closest('[data-toggle]');
    if (!h || e.target.closest('button,input,select,textarea,[data-op]')) return;
    const k = h.dataset.toggle;
    if (open.has(k)) open.delete(k); else open.add(k);
    renderTab();
  });

  const opBtns = (path, i, { dup = true } = {}) => `<span class="row" style="gap:4px">
    <button class="btn xs" data-op="up" data-path="${path}" data-i="${i}" title="上へ">↑</button>
    <button class="btn xs" data-op="down" data-path="${path}" data-i="${i}" title="下へ">↓</button>
    ${dup ? `<button class="btn xs" data-op="dup" data-path="${path}" data-i="${i}" title="複製">⧉</button>` : ''}
    <button class="btn xs red" data-op="del" data-path="${path}" data-i="${i}" title="削除">✕</button></span>`;

  const charOptions = () => [['', '（なし）'], ...C.characters.map((c) => [c.id, `${c.emoji || ''} ${c.name}`])];
  const evOptions = () => C.evidence.map((e) => [e.id, `${e.id} ${e.title}`]);

  // =========================================================
  // 本番進行タブ
  // =========================================================
  function liveHTML() {
    return `<div class="live">
      <aside class="box scene-list" id="lv-scenes"></aside>
      <section><div class="box gold now" id="lv-control"></div><div id="lv-game"></div></section>
      <aside class="side">
        <div class="box"><div class="preview" id="pv"><iframe src="/screen?preview=1" tabindex="-1" title="会場画面プレビュー"></iframe></div><div id="lv-status" style="margin-top:10px"></div></div>
        <div id="lv-tools"><div id="lv-cue">${A ? cueBox() : ''}</div>${toolsHTML()}</div>
      </aside></div>`;
  }
  function fitPreview() {
    const pv = $('#pv');
    if (!pv) return;
    const f = pv.querySelector('iframe');
    f.style.transform = `scale(${pv.clientWidth / 1920})`;
  }
  window.addEventListener('resize', fitPreview);

  function renderLive() {
    if (!A || tab !== 'live' || !$('#lv-control')) return;
    setSafe($('#lv-scenes'), scenesListHTML());
    setSafe($('#lv-control'), controlHTML());
    setSafe($('#lv-game'), gameDetailHTML());
    setSafe($('#lv-status'), statusHTML());
    const cb = $('#lv-cue');
    if (cb) setSafe(cb, cueBox());
  }

  // 左の進行表：済み＝実際の開始時刻、これから＝見込み時刻（予定から2分以上ずれたら色付き）
  function scenesListHTML() {
    const L = A.live;
    const x = timeStatus();
    return `<div class="muted" style="font-size:11px;padding:4px 8px">TIMELINE（クリックでジャンプ）${L.scheduleBase ? ' <span class="tag gold">リハ基準</span>' : ''}</div>` + C.scenes.map((s, i) => {
      const r = x.rows[i];
      const log = L.sceneLog[s.id];
      const done = log && log.endedAt && i !== L.sceneIndex;
      const m = A.sceneMedia[i] || {};
      const warn = m.video === false ? ' <span title="動画未配置（字幕カードで代替）">🎞️⚠</span>' : '';
      let tm = S.hm(r.plannedAt);
      let tip = `予定 ${S.hm(r.plannedAt)}`;
      let cls = '';
      const at = i < x.idx ? (done ? r.actualStart : null) : i === x.idx ? x.cur.start : r.projectedAt;
      if (at) {
        const diff = (at - r.plannedAt) / 1000;
        tm = S.hm(at);
        tip += i < x.idx ? ` ／ 実際 ${S.hm(at)}` : i === x.idx ? ` ／ 開始 ${S.hm(at)}` : ` ／ 見込み ${S.hm(at)}`;
        if (diff >= 120) cls = 'late'; else if (diff <= -120) cls = 'early';
      }
      return `<div class="scene-item ${i === L.sceneIndex ? 'cur' : ''} ${done ? 'done' : ''}" data-goto="${i}" title="${esc(tip)}">
        <span class="i">${i + 1}</span><span class="tt">${r.fixed ? '📌' : ''}${esc(s.title)}${warn}</span><span class="tm ${cls}">${tm}</span></div>`;
    }).join('');
  }

  // 自動進行：ON なら運営が押さなくても進む。いつ・何に進むかを表示（押せばすぐ次へ）
  function autoPilotHTML() {
    const L = A.live;
    if (!L.autoPilot) {
      return `<div class="autopilot off"><span class="ap-tag">✋ 手動進行</span><span class="ap-msg">運営が「次へ」を押して進めます</span>
        <button class="btn primary" data-live="autoPilot" data-on="1">🤖 自動進行にする</button></div>`;
    }
    const a = L.auto;
    let msg = '最後の場面です';
    if (a && a.at) msg = `<b data-autopilot class="mono">-</b> 後に自動で「${esc(a.label)}」<span class="muted">（すぐ進めるなら上のボタン）</span>${a.note ? `<br><b>${esc(a.note)}</b>` : ''}`;
    else if (a) msg = esc(a.label);
    return `<div class="autopilot on"><span class="ap-tag">🤖 自動進行中</span><span class="ap-msg">${msg}</span>
      <button class="btn sm" data-live="autoPilot" data-on="0">手動にする</button></div>`;
  }

  // 「本番スタート」「部隊ランキングをはじめる」などは押し間違いがないように確認する
  function confirmStart() {
    const na = A && A.nextAction;
    if (!na || !na.start) return true;
    const rh = A.live.rehearsal && A.live.rehearsal.on;
    const from = A.live.sceneIndex + 1;
    const stop = C.scenes.find((x, i) => i > from && x.manualStart);
    const until = stop ? `「${stop.title}」の前で止まります` : '最後まで自動で進みます';
    if (A.live.sceneIndex === 0) {
      return confirm(rh ? 'リハーサルを始めます（本番スタートの練習）。よろしいですか？'
        : `本番をスタートします。\nここから自動で進みます（${until}）。よろしいですか？`);
    }
    return confirm(`${na.label.replace(/^「|」をはじめる$/g, '')} をはじめます。よろしいですか？\n（${stop ? `ここから自動で進み、${until}` : `ここから${until}`}）`);
  }

  // 「本番スタート」などの説明：次に止まるところまでの予定時間
  function startNote(na) {
    if (!na || !na.start) return '';
    const L = A.live;
    const from = L.sceneIndex + 1;
    let to = C.scenes.findIndex((x, i) => i > from && x.manualStart);
    if (to < 0) to = C.scenes.length;
    const sec = C.scenes.slice(from, to).reduce((t, x) => t + (Number(x.duration) || 0), 0);
    const stop = C.scenes[to];
    const ap = (L.autoPilot ? '' : '<br><b style="color:var(--danger)">⚠ いまは手動進行です。下の「自動進行にする」で自動に</b>')
      + (L.rehearsal && L.rehearsal.on ? '<br><b style="color:var(--danger)">⚠ いまはリハーサル中です。本番の前に「リハーサル終了」を押してください</b>' : '');
    return `<div class="start-note">押すと <b>${esc(C.scenes[from] ? C.scenes[from].title : '')}</b> から自動で進みます（予定 約${Math.round(sec / 60)}分）。
      ${stop ? `<b>「${esc(stop.title)}」の前で止まる</b>ので、そこからは運営がスタートします。` : '最後まで自動で進みます。'}${ap}</div>`;
  }

  // リハーサル：早送り・ダミー参加者で本番の流れを通しで確認する（始める・終えるときに進行と COIN はリセット）
  function rehearsalHTML() {
    const r = A.live.rehearsal;
    if (r && r.on) {
      return `<div class="rehearsal on"><span class="rh-tag">🎬 リハーサル中</span><span class="rh-msg">${r.speed > 1 ? `<b>${r.speed}倍速</b>` : '等倍'} ・ ダミー参加者 ${r.bots ? 'ON（ログインしていない人の代わりに自動で回答）' : 'OFF'}<br>
        <span class="muted">会場画面・スマホにも「リハーサル中」と出ます。終わったら右のボタンで本番の準備（ロビー）に戻します。</span></span>
        <button class="btn red" data-live="rehearsalEnd">リハーサル終了</button></div>`;
    }
    if (A.live.sceneIndex !== 0 || A.live.eventStartedAt) return '';
    return `<div class="rehearsal"><span class="rh-tag">🎬 リハーサル</span>
      <span class="rh-msg">本番前に、最初から最後まで通しで確認できます。<br><span class="muted">始めるとき・終えるときに進行・回答・COIN はリセット（ログインはそのまま）</span></span>
      <select id="rh-speed"><option value="1">等倍（本番と同じ時間）</option><option value="10" selected>10倍速（約6分）</option><option value="20">20倍速（約3分）</option><option value="60">60倍速（約1分）</option></select>
      <label style="font-size:12px;white-space:nowrap"><input type="checkbox" id="rh-bots" checked> ダミー参加者</label>
      <button class="btn blue" data-live="rehearsalStart">リハーサル開始</button></div>`;
  }

  // 本番前のチェック（ロビーで「本番スタート」の前だけ表示）：名簿・写真・代表者・ファイル・スマホ
  function preflightHTML() {
    const L = A.live;
    const sc = C.scenes[L.sceneIndex];
    if (!sc || sc.type !== 'lobby' || L.eventStartedAt) return '';
    const have = new Set(MEDIA.map((m) => m.file));
    const people = C.participants;
    // スマホでログインする人：競技対象の大人（「子供もスマホを使う」が ON なら子供も）
    const competing = people.filter((p) => p.competing !== false && (p.role !== 'child' || C.meta.childrenPhones === true));
    const sample = people.some((p) => /^(エージェント|ジュニア|ベビー)[A-Z]\d+$/.test(p.name));
    const adults = people.filter((p) => p.role !== 'child');
    const photos = people.filter((p) => p.photo && have.has(p.photo)).length;
    const teams = C.teams.filter((t) => people.some((p) => p.teamId === t.id));
    const leaders = teams.filter((t) => t.leaderId && people.some((p) => p.id === t.leaderId && p.teamId === t.id && p.role !== 'child' && p.competing !== false)).length;
    const needLeader = C.meta.teamSubmit === 'leader' && C.games.some((g) => g.scope === 'team');
    const miss = [...new Map(requiredFiles().filter((r) => !have.has(r.file)).map((r) => [r.file, r])).values()];
    const logins = L.logins || {};
    const joined = competing.filter((p) => logins[p.id] && !logins[p.id].bot).length;
    const leftover = (L.ledger || []).filter((e) => !e.undone).length;
    const rehearsing = !!(L.rehearsal && L.rehearsal.on);
    const go = (t, label) => `<button class="btn xs" data-gotab="${t}">${label}</button>`;
    const rows = [
      [!sample && people.length > 0, '名簿', sample ? 'まだサンプルの名簿（エージェントA1…）のままです。下の「本番データ一式」か、参加者タブの「名簿ファイル」を読み込んでください' : `${people.length}人・${teams.length}チーム`, go('people', '参加者を見る')],
      [photos >= adults.length, '写真', `${photos}人分（大人 ${adults.length}人）${photos < adults.length ? '。写真のない人は名前の頭文字で表示します' : ''}`, ''],
      needLeader ? [leaders === teams.length, 'チーム戦の代表者', `${leaders} / ${teams.length} チーム${leaders < teams.length ? '（代表者のいないチームは、チームの全員が回答できます）' : ''}`, ''] : null,
      [!miss.length, 'BGM・動画・画像', miss.length ? `未配置 ${miss.length}件：${miss.slice(0, 4).map((r) => r.file).join('、')}${miss.length > 4 ? ' ほか' : ''}` : 'すべて配置済み', miss.length ? go('media', '映像・画像タブ') : ''],
      [joined >= competing.length, 'スマホのログイン', `${joined} / ${competing.length}人${Object.keys(logins).length ? '（テストでログインした分は、本番の前に「ログインを全部消す」で消すと、当日ログインしたときに参戦演出が出ます）' : ''}`,
        Object.keys(logins).length ? '<button class="btn xs" data-live="clearAllLogins">ログインを全部消す</button>' : ''],
      // 試しに遊んだときの COIN が残ったまま本番を始めないように（リハーサル中は「リハーサル終了」で消える）
      [!leftover || rehearsing, '前の COIN', !leftover ? 'なし（全員 0 からスタート）' : rehearsing ? `リハーサルの COIN ${leftover}件（リハーサル終了で消えます）` : `試したときの COIN が ${leftover}件 残っています。「設定・デザイン」の「本番データをリセット」で消してから始めてください`, leftover && !rehearsing ? go('settings', '設定タブ') : ''],
      [!!L.autoPilot, '自動進行', L.autoPilot ? 'ON（本番スタートから自動で進みます）' : 'OFF（手動）。下の「自動進行」で ON にしてください', ''],
    ].filter(Boolean);
    const ng = rows.filter((r) => !r[0]).length;
    const lb = lastBundle && Date.now() - lastBundle.at < 30 * 60 * 1000 && (lastBundle.skipped || []).length
      ? `<div class="muted" style="font-size:11px">直前の一式で読み込まなかったもの：${esc(lastBundle.skipped.slice(0, 6).join('、'))}</div>` : '';
    return `<div class="preflight ${ng ? 'ng' : 'ok'}"><div class="pf-head"><b>本番前チェック</b>${ng ? `<span class="tag ng">要確認 ${ng}</span>` : '<span class="tag ok">準備OK</span>'}
        <label class="btn sm blue" title="名簿ファイル（写真つき）・BGM・画像をまとめた zip">📦 本番データ一式（.zip）を読み込む<input type="file" data-bundle accept=".zip,application/zip,.json,application/json" hidden></label></div>
      ${rows.map(([ok, label, text, btn]) => `<div class="pf-row ${ok ? 'ok' : 'ng'}"><span class="pf-i">${ok ? '✅' : '⚠️'}</span><b>${esc(label)}</b><span class="pf-t">${esc(text)}</span>${btn}</div>`).join('')}
      <div data-uploads></div>${lb}</div>`;
  }
  document.addEventListener('click', (e) => {
    const b = e.target.closest('[data-gotab]');
    if (!b) return;
    tab = b.dataset.gotab;
    location.hash = tab;
    renderTab();
    window.scrollTo(0, 0);
  });

  // チーム戦：各チームの回答代表者とスマホの接続状態（つながっていなければその場で代表者を変えられる）
  function leadersHTML() {
    if (C.meta.teamSubmit !== 'leader') return '';
    const rows = C.teams.map((t) => {
      const members = C.participants.filter((p) => p.teamId === t.id && p.competing !== false && p.role !== 'child');
      const leader = members.find((p) => p.id === t.leaderId);
      const on = leader && A.online[leader.id];
      const rh = A.live.rehearsal;
      const bot = leader && !on && rh && rh.on && rh.bots && A.live.logins && A.live.logins[leader.id] && A.live.logins[leader.id].bot;
      const state = !leader ? '<span class="tag gold">代表者なし（チーム全員が回答できます）</span>'
        : on ? '<span class="tag ok">接続中</span>' : bot ? '<span class="tag gold">リハーサル：ダミーが回答</span>' : '<span class="tag ng">⚠ スマホがつながっていません</span>';
      return `<div class="leader-row">${Z.emblem({ ...t, logo: t.logo ? mediaSrc(t.logo) : '' })}<b>${esc(t.name)}</b>
        <select data-setleader="${esc(t.id)}"><option value="">（代表者なし）</option>${members.map((p) => `<option value="${esc(p.id)}" ${leader && leader.id === p.id ? 'selected' : ''}>${esc(p.name)}${A.online[p.id] ? '' : '（未接続）'}</option>`).join('')}</select>${state}</div>`;
    }).join('');
    return `<div class="ctrl-group leaders"><span class="lbl">回答代表者</span><div style="flex:1">${rows}
      <div class="muted" style="font-size:11px;margin-top:4px">代表者のスマホが使えないときは、ここで別の人に変えるか、下の回答状況の「代理回答」で運営が入力できます。</div></div></div>`;
  }

  function controlHTML() {
    const L = A.live;
    const s = C.scenes[L.sceneIndex];
    if (!s) return '<p>シーンがありません。タイムラインで追加してください。</p>';
    const g = s.type === 'game' ? game(s.gameId) : null;
    const na = A.nextAction;
    const parts = [];
    parts.push(`<div class="code">${esc(s.code || '')} ・ ${esc(TYPE_LABEL[s.type] || s.type)} ・ ${L.sceneIndex + 1}/${C.scenes.length}</div>
      <h2>${esc(g ? `${g.code} ${g.title}` : s.title)}</h2>
      <span class="phase">${esc(A.phaseLabel)}</span>${L.paused ? ' <span class="tag ng">一時停止中</span>' : ''}
      <div class="clocks"><span data-clock="now">現在 <b>-</b></span><span data-clock="scene">シーン <b>-</b> ／ 予定尺 ${fmtMS(s.duration || 0)}</span>
        <span data-clock="delay">予定との差 <b>-</b></span><span data-clock="end">終了見込み <b>-</b></span>
        <span data-clock="event">イベント経過 <b>-</b></span><span data-timer>タイマー <b>-</b></span></div>
      <button class="big-next ${na && na.start ? 'start' : ''}" data-live="next" ${na ? '' : 'disabled'}>▶ ${esc(na ? na.label : '最後のシーンです')}</button>${startNote(na)}`);
    parts.push(preflightHTML());
    parts.push(rehearsalHTML());
    parts.push(autoPilotHTML());
    const grp = (label, html) => `<div class="ctrl-group"><span class="lbl">${label}</span>${html}</div>`;
    parts.push(grp('進行', `<button class="btn" data-live="prev">◀ 前のシーン</button>
      ${L.paused ? '<button class="btn green" data-live="resume">▶ 再開</button>' : '<button class="btn" data-live="pause">⏸ 一時停止</button>'}
      <span class="muted" style="font-size:11px">ショートカット：→ 次へ ／ P 一時停止</span>`));
    if (L.sceneAuto) {
      parts.push(grp('自動進行', `<span data-sceneauto class="mono"><b>-</b></span><span class="muted" style="font-size:12px">後に自動で次のシーンへ</span>
        <button class="btn sm" data-live="autoCancel">自動進行を止める</button>`));
    }
    if (L.timer) {
      parts.push(grp('タイマー', `<button class="btn" data-live="extend" data-sec="10">+10秒</button><button class="btn" data-live="extend" data-sec="30">+30秒</button>
        <button class="btn" data-live="extend" data-sec="60">+1分</button><button class="btn" data-live="extend" data-sec="-10">-10秒</button><button class="btn red" data-live="stopTimer">タイマー停止</button>`));
    }
    if ((g && g.scope === 'team') || s.type === 'lobby') parts.push(leadersHTML());
    if (g) {
      const ph = L.phase;
      const btns = [];
      if (ph === 'question' || ph === 'play') btns.push('<button class="btn red" data-live="do" data-id="close">回答締切</button>');
      if (ph === 'closed' && g.mode !== 'rush') btns.push('<button class="btn primary" data-live="do" data-id="reveal">正解発表</button>');
      if (ph === 'closed') btns.push('<button class="btn" data-live="reopen">締切を取り消して +30秒</button>');
      if (g.mode === 'sheet' && ['play', 'closed', 'reveal'].includes(ph)) btns.push('<button class="btn" data-live="revealAll">全問まとめて採点</button>');
      if (['closed', 'reveal'].includes(ph)) btns.push('<button class="btn" data-live="do" data-id="result">結果発表へ</button>');
      if (g.mode === 'host' && ph === 'reveal') btns.push('<button class="btn" data-live="do" data-id="nextQuestion">次の問題</button>');
      btns.push(`<button class="btn" data-live="rescore" title="正解を修正した後などに再計算">再採点</button><button class="btn red" data-live="resetGame">このゲームをやり直す</button>`);
      parts.push(grp('ゲーム', btns.join('')));
    }
    if (s.type === 'story' && (s.lines || []).length && s.effect !== 'boot') {
      parts.push(grp('字幕', `<button class="btn sm" data-live="line" data-d="-1">◀</button><span class="mono">${L.lineIndex + 1} / ${s.lines.length}</span><button class="btn sm" data-live="line" data-d="1">▶</button>
        <span class="muted" style="font-size:12px;flex:1">${esc(s.lines[Math.min(L.lineIndex, s.lines.length - 1)] || '')}</span>`));
    }
    if (s.type === 'ranking') {
      parts.push(grp('公開', `<button class="btn primary" data-live="rank" data-d="1">1人（1チーム）公開</button><button class="btn" data-live="rankAll">全員公開</button><button class="btn" data-live="rankReset">伏せる</button><span class="mono">${L.rankReveal}</span>`));
    }
    const vfile = g && L.phase === 'intro' && g.introVideo ? g.introVideo : s.video;
    if (vfile) {
      const ok = MEDIA.some((m) => m.file === vfile) || /^(https?:)?\//.test(vfile);
      parts.push(grp('動画', `${ok ? '' : `<span class="tag ng" title="映像・画像タブでアップロードすると自動で再生されます">${esc(vfile)} 未配置</span>`}
        <button class="btn" data-live="video" data-cmd="restart" ${ok ? '' : 'disabled'}>⏮ 最初から再生</button><button class="btn" data-live="video" data-cmd="pause" ${ok ? '' : 'disabled'}>⏸</button>
        <button class="btn" data-live="video" data-cmd="resume" ${ok ? '' : 'disabled'}>▶</button><button class="btn" data-live="video" data-cmd="stop" ${ok ? '' : 'disabled'}>■ 停止</button>
        <span class="tag">${esc(L.video.state || '')}</span>`));
    }
    return parts.join('');
  }

  function gameDetailHTML() {
    const L = A.live;
    const s = C.scenes[L.sceneIndex];
    const g = s && s.type === 'game' ? game(s.gameId) : null;
    if (!g || !A.detail) return '';
    const d = A.detail;
    const qs = d.qs.map((id) => g.questions.find((q) => q.id === id)).filter(Boolean);
    // 個人戦：子供は出ない（設定で「子供も個人戦に参加」のときだけ表示）
    const subjects = g.scope === 'team' ? C.teams.map((t) => t.id)
      : C.participants.filter((p) => p.competing !== false && (p.role !== 'child' || C.meta.childrenIndividual === true)).map((p) => p.id);
    const maskCls = showAnswers ? '' : 'mask';
    const head = `<div class="row" style="margin-bottom:8px"><h2 class="grow" style="margin:0">回答状況 <span class="muted" style="font-size:12px">${esc(MODE_LABEL[g.mode])} ・ ${g.scope === 'team' ? 'チーム戦' : '個人戦'}</span></h2>
      <button class="btn sm ${showAnswers ? 'on' : ''}" data-live="toggleAnswers">${showAnswers ? '🙈 正解を隠す' : '👁 正解を表示'}</button></div>`;
    const ansLabel = (q, v) => {
      if (v === undefined || v === null) return '—';
      if (q.type === 'choice') return `${Z.letter(v)}. ${(q.options[v] || {}).text || ''}`;
      if (q.type === 'tap') return `マーク ${v.length}`;
      if (q.type === 'grid') return `${(Array.isArray(v) ? v : []).filter(Boolean).length}マス置いた`;
      return String(v);
    };
    const proxySelect = (q, sid, cur) => (q.type === 'choice'
      ? `<select data-proxy data-q="${esc(q.id)}" data-s="${esc(sid)}"><option value="">代理回答…</option>${q.options.map((o, i) => `<option value="${i}" ${cur === i ? 'selected' : ''}>${Z.letter(i)} ${esc(o.text)}</option>`).join('')}<option value="__clear">（取消）</option></select>`
      : '');
    let body = '';
    if (g.mode === 'host') {
      const q = qs[L.qIndex];
      if (q) {
        const revealed = d.scoredQs.includes(q.id);
        const ans = d.answers[q.id] || {};
        const drafts = d.drafts[q.id] || {};
        body += `<div class="box"><div class="code">Q${L.qIndex + 1}/${qs.length} ${q.points || g.pointsPerCorrect ? `・ ${q.points || g.pointsPerCorrect} COIN` : ''}</div><div style="font-size:16px;font-weight:800;margin:6px 0 8px">${esc(q.prompt)}</div>
          ${q.type === 'choice' ? q.options.map((o, i) => `<div class="opt-line ${Number(q.answer) === i ? `correct ${revealed ? '' : maskCls}` : ''}"><span class="l">${Z.letter(i)}</span>${esc(o.text)}</div>`).join('') : ''}
          ${q.kidCard && q.kidCard.text ? `<div class="muted" style="margin-top:6px">子供カード：<span class="${maskCls}">${esc(q.kidCard.text)}</span>（<a href="/kids" target="_blank" style="color:var(--accent)">子供カード画面</a>）</div>` : ''}</div>`;
        body += `<div class="box"><table class="t ans-table"><tr><th>${g.scope === 'team' ? 'チーム' : '参加者'}</th><th>回答</th><th>正誤</th><th>選択中（下書き）</th><th style="width:200px">運営による代理回答</th></tr>
          ${subjects.map((sid) => {
            const a = ans[sid];
            const res = d.results[sid] && d.results[sid][q.id];
            const ok = res ? res.correct : null;
            return `<tr><td>${esc(subjName(g, sid))}</td><td class="v">${a ? esc(ansLabel(q, a.value)) + (a.by === 'admin' ? ' <span class="tag gold">代理</span>' : '') : '<span class="muted">未回答</span>'}</td>
              <td>${ok === null ? '' : ok ? '<span class="tag ok">◯</span>' : '<span class="tag ng">×</span>'}</td>
              <td class="muted">${drafts[sid] ? esc(ansLabel(q, drafts[sid].value)) : ''}</td><td>${proxySelect(q, sid, a ? a.value : null)}</td></tr>`;
          }).join('')}</table></div>`;
      } else body += '<div class="box muted">第1問の開始前です</div>';
    } else if (g.mode === 'sheet') {
      body += `<div class="box scroll"><table class="t ans-table"><tr><th>${g.scope === 'team' ? 'チーム' : '参加者'}</th><th>提出</th>${qs.map((q, i) => `<th>Q${i + 1}<br><span class="${d.scoredQs.includes(q.id) ? '' : maskCls}" style="color:var(--ok)">${q.type === 'choice' ? Z.letter(Number(q.answer)) : q.type === 'tap' ? `${(q.spots || []).length}か所` : esc(q.answer || '')}</span></th>`).join('')}</tr>
        ${subjects.map((sid) => {
          const sub = d.submitted[sid];
          return `<tr><td>${esc(subjName(g, sid))}</td><td>${sub ? `<span class="tag ok">${sub.auto ? '自動' : '提出'}</span>` : '<span class="muted">-</span>'}</td>
            ${qs.map((q) => {
              const a = (d.answers[q.id] || {})[sid];
              const dr = (d.drafts[q.id] || {})[sid];
              const res = d.results[sid] && d.results[sid][q.id];
              const val = a ? a.value : dr ? dr.value : undefined;
              const mark = res ? (res.score > 0 ? '<span class="tag ok">◯</span>' : '<span class="tag ng">×</span>') : '';
              const label = q.type === 'choice' && val != null ? Z.letter(val) : q.type === 'tap' && val ? `${(res && res.hits) ? res.hits.length + '/' : ''}${val.length}`
                : q.type === 'grid' && Array.isArray(val) ? `${(res && res.hits) ? res.hits.length + '/' : ''}${val.filter(Boolean).length}マス` : (val || '—');
              return `<td><span class="${a ? '' : 'muted'}">${esc(label)}</span> ${mark}${q.type === 'choice' ? `<br>${proxySelect(q, sid, a ? a.value : null)}` : ''}</td>`;
            }).join('')}</tr>`;
        }).join('')}</table></div>`;
    } else if (g.mode === 'hunt') {
      const H = d.hunt || {};
      const puzzles = qs.filter((q) => !q.final);
      const isTeam = g.scope === 'team';
      const rows = subjects.map((sid) => [sid, H[sid] || { solved: [], by: {}, wrong: 0, accused: null }])
        .sort((a, b) => (a[1].accused ? a[1].accused.order || 99 : 99) - (b[1].accused ? b[1].accused.order || 99 : 99) || b[1].solved.length - a[1].solved.length);
      const who = (pid) => esc(((person(pid) || {}).name || '').split(/[\s　]/)[0]);
      body += `<div class="box scroll"><table class="t"><tr><th>${isTeam ? 'チーム' : '参加者'}</th>${puzzles.map((q, i) => `<th title="${esc(q.title || '')}">謎${i + 1}</th>`).join('')}<th>×</th><th>告発</th></tr>
        ${rows.map(([sid, r]) => `<tr><td>${esc(subjName(g, sid))}</td>${puzzles.map((q) => `<td>${r.solved.includes(q.id) ? `<span class="tag ok">◯</span>${isTeam && r.by && r.by[q.id] ? `<br><span class="muted" style="font-size:11px">${who(r.by[q.id])}</span>` : ''}` : '<span class="muted">-</span>'}</td>`).join('')}
          <td class="mono">${r.wrong || 0}</td><td>${r.accused ? `${r.accused.order ? `<b>#${r.accused.order}</b> ` : ''}<span class="${maskCls}">${esc(r.accused.value)}</span>${showAnswers ? (r.accused.correct ? ' <span class="tag ok">当たり</span>' : ' <span class="tag ng">はずれ</span>') : ''}${r.accused.mode === 'last' ? ' <span class="muted">（残りわずか）</span>' : ''}${isTeam && r.accused.by ? `<br><span class="muted" style="font-size:11px">入力：${who(r.accused.by)}</span>` : ''}` : '<span class="muted">-</span>'}</td></tr>`).join('')}</table>
        <div class="muted" style="font-size:11px;margin-top:6px">謎は1つ ${puzzles[0] ? Number(puzzles[0].points) || 0 : 0} COIN（その場で入る${isTeam ? '・チーム全員に' : ''}）。${isTeam ? 'チームのだれが解いてもよく、告発は代表者がチームで1回。' : ''}告発の当たり外れと早さボーナスは、次の映像（Vol.6）に進んだときに入ります（「正解を表示」で当たり・はずれが見えます）</div></div>`;
    } else if (g.mode === 'rush') {
      const rows = Object.entries(d.rush).sort((a, b) => b[1].correct - a[1].correct);
      body += `<div class="box scroll"><table class="t"><tr><th>参加者</th><th>正解</th><th>回答</th><th>状態</th></tr>
        ${rows.map(([pid, r]) => `<tr><td>${esc((person(pid) || {}).name || pid)}</td><td class="mono"><b>${r.correct}</b></td><td class="mono">${r.answered}</td><td>${r.finished ? '<span class="tag ok">全問完了</span>' : ''}</td></tr>`).join('') || '<tr><td colspan="4" class="muted">まだ回答がありません</td></tr>'}</table></div>`;
    }
    const res = Object.entries(d.results).map(([sid, r]) => ({ sid, coins: Object.values(r).reduce((s, x) => s + (x.score || 0), 0) })).sort((a, b) => b.coins - a.coins);
    if (res.length && ['reveal', 'result', 'closed'].includes(L.phase)) {
      body += `<div class="box"><h2>このゲームの獲得COIN</h2><div class="chips">${res.map((r) => `<span class="chip">${esc(subjName(g, r.sid))} <b class="gold">+${r.coins}</b></span>`).join('')}</div>
        ${g.scope === 'team' ? `<div class="muted" style="font-size:11px;margin-top:6px">${g.teamAward === 'team' ? 'チームスコアとして別管理' : '所属メンバー全員に同額を付与'}</div>` : ''}</div>`;
    }
    return head + body;
  }

  function statusHTML() {
    const online = C.participants.filter((p) => A.online[p.id]).length;
    const joined = C.participants.filter((p) => A.live.logins[p.id]).length;
    const bgm = A.live.bgm || {};
    const unlocked = A.live.evidenceUnlocked || [];
    const jq = A.joinQr || {};
    const jqLeft = jq.on ? Math.max(1, Math.round((jq.until - Date.now()) / 60000)) : 0;
    return `<div class="row" style="justify-content:space-between"><span>👥 オンライン <b>${online}</b> / 登録済み ${joined} / ${C.participants.length}</span>
        <span class="muted mono" style="font-size:11px">${esc((INFO.joinUrl || '').replace(/^https?:\/\//, ''))}</span></div>
      <div class="row" style="gap:8px;align-items:center;margin-top:6px">${jq.on
        ? `<span class="chip on">📱 会場画面にログインQRを表示中（あと約${jqLeft}分）</span><button class="btn xs" data-live="joinQr" data-on="0">QRを消す</button>`
        : `<button class="btn xs" data-live="joinQr" data-on="1" title="スマホがつながらなくなった人が、会場画面の QR から入り直せます（名前を選ぶだけで COIN はそのまま）">📱 会場画面にログインQRを出す（10分）</button>`}</div>
      <div class="chips" style="margin:8px 0">${C.participants.map((p) => `<span class="chip" title="${esc(p.name)}"><span class="dot ${A.online[p.id] ? 'on' : ''}"></span> ${esc(p.name)}</span>`).join('')}</div>
      <div class="muted" style="font-size:12px">♪ BGM：${bgm.file ? esc(bgm.file) + (bgm.next ? ` → ${esc(bgm.next)}` : '') : '停止中'}</div>
      <h3>証拠ファイル（クリックで公開/非公開）</h3><div class="chips">${C.evidence.map((e) => `<span class="chip ${unlocked.includes(e.id) ? 'on' : ''}" data-ev="${esc(e.id)}" title="${esc(e.title)}">${esc(e.id)}</span>`).join('')}</div>`;
  }

  function notifyBox() {
    const targets = `<option value="all">全員</option>${C.teams.map((t) => `<option value="team:${esc(t.id)}">チーム：${esc(t.name)}</option>`).join('')}${C.participants.map((p) => `<option value="p:${esc(p.id)}">${esc(p.name)}</option>`).join('')}`;
    return `<div class="box"><h2>📣 通知を送る</h2>
        <div class="grid g2"><label class="f"><span>宛先</span><select id="nt-to">${targets}</select></label><label class="f"><span>キャラ</span><select id="nt-ch">${charOptions().map(([v, l]) => `<option value="${esc(v)}">${esc(l)}</option>`).join('')}</select></label></div>
        <textarea id="nt-text" rows="2" style="width:100%;margin:8px 0" placeholder="例：まもなく次の任務が始まります"></textarea>
        <div class="row"><label class="chk"><input type="checkbox" id="nt-screen"> 会場画面にも表示</label><span class="grow"></span><button class="btn primary" data-live="notify">送信</button></div></div>`;
  }
  function coinBox(title = '🪙 COIN 手動調整') {
    const coinTargets = `${C.participants.map((p) => `<option value="p:${esc(p.id)}">${esc(p.name)}（${esc((team(p.teamId) || {}).name || '')}）</option>`).join('')}${C.teams.map((t) => `<option value="t:${esc(t.id)}">【チーム別管理】${esc(t.name)}</option>`).join('')}`;
    return `<div class="box"><h2>${title}</h2>
        <select id="cj-target" style="width:100%">${coinTargets}</select>
        <div class="row" style="margin-top:8px"><input id="cj-amount" type="number" value="10" style="width:80px"><input id="cj-reason" class="grow" placeholder="理由（例：ボーナス）">
          <button class="btn green" data-live="adjust" data-sign="1">＋加算</button><button class="btn red" data-live="adjust" data-sign="-1">−減算</button></div>
        <p class="muted" style="font-size:11px;margin:6px 0 0">個人への調整は本人のスマホに通知されます。取消は COIN 履歴から。</p></div>`;
  }
  function sfxBox() {
    return `<div class="box"><h2>🔊 効果音（会場画面で再生）</h2><div class="sfx-pad">${Object.entries(Z.SFX_NAMES).map(([k, l]) => `<button class="btn sm" data-live="sfx" data-name="${k}">${esc(l)}</button>`).join('')}
        ${(C.sfx || []).filter((x) => x.file).map((x) => `<button class="btn sm blue" data-live="sfx" data-file="${esc(x.file)}">${esc(x.name)}</button>`).join('')}</div></div>`;
  }
  function bgmBox() {
    const audio = MEDIA.filter((m) => m.kind === 'audio');
    return `<div class="box"><h2>♪ BGM</h2><div class="row"><select id="bgm-file" class="grow"><option value="">（停止）</option>${audio.map((m) => `<option value="${esc(m.file)}">${esc(m.file)}</option>`).join('')}</select>
        <button class="btn" data-live="bgmPlay">再生</button><button class="btn red" data-live="bgmStop">停止</button></div>
        <label class="f" style="margin-top:8px"><span>音量</span><input type="range" id="bgm-vol" min="0" max="1" step="0.05" value="${A ? A.live.bgm.volume : 0.7}"></label></div>`;
  }
  // 進行タイマー（司会・スタッフのスマホ）へのカンペ
  const CUE_PRESETS = ['あと1分', 'あと30秒', '巻いてください', '引っ張ってください', 'そのまま続けて', '次へ進みます', '一時中断'];
  function cueBox() {
    const cue = A && A.live.cue;
    const base = A && A.live.scheduleBase;
    return `<div class="box"><h2>⏱ 時間管理・カンペ <a href="/cue" target="_blank" style="font-size:12px;color:var(--accent);font-weight:400">進行タイマーを開く ↗</a></h2>
        <div class="muted" style="font-size:12px;margin-bottom:6px">司会・スタッフのスマホの「進行タイマー」（/cue）に大きく表示されます</div>
        <div class="chips" style="margin-bottom:8px">${CUE_PRESETS.map((t) => `<button class="btn sm" data-live="cue" data-text="${esc(t)}">${esc(t)}</button>`).join('')}</div>
        <div class="row"><input id="cue-text" class="grow" placeholder="自由入力（例：COMMANDER の台詞の後に入場）" maxlength="200"><button class="btn primary" data-live="cueSend">送る</button></div>
        <div class="row" style="margin-top:8px"><span class="grow muted" style="font-size:12px" data-cuenow>${cue ? `表示中：<b style="color:#ffd84a">${esc(cue.text)}</b>（${Z.clock(cue.at)}）` : '表示中のカンペはありません'}</span>
          <button class="btn sm" data-live="cueClear" ${cue ? '' : 'disabled'}>消す</button></div>
        <h3>予定時刻の基準</h3>
        <div class="row"><span class="grow muted" style="font-size:12px">${base ? '<b class="gold">リハーサル基準</b>：今のシーンを定刻とみなして計算中' : `時刻表どおり（${esc(C.meta.eventDate || '当日')} ${esc(C.meta.startTime || '18:00')} 開始）`}</span>
          ${base ? '<button class="btn sm" data-live="schedClear">時刻表どおりに戻す</button>' : '<button class="btn sm" data-live="schedNow" title="リハーサルで、予定時刻を今の進行に合わせてずらします">今のシーンを定刻にする</button>'}</div></div>`;
  }
  function toolsHTML() {
    return notifyBox() + coinBox() + sfxBox() + bgmBox() +
      '<div class="box"><h2>✨ 演出</h2><div class="row"><button class="btn" data-live="replayEntries">参戦演出をリプレイ（ログイン順）</button></div></div>';
  }

  // 本番操作のクリック
  document.addEventListener('click', async (e) => {
    const go = e.target.closest('[data-goto]');
    if (go) {
      const L = A.live;
      if (['question', 'play'].includes(L.phase) && !confirm('回答受付中です。シーンを移動しますか？')) return;
      return act('goto', { index: Number(go.dataset.goto) });
    }
    const ev = e.target.closest('[data-ev]');
    if (ev) {
      const on = (A.live.evidenceUnlocked || []).includes(ev.dataset.ev);
      return act(on ? 'lockEvidence' : 'unlockEvidence', on ? { id: ev.dataset.ev } : { ids: [ev.dataset.ev] });
    }
    const b = e.target.closest('[data-live]');
    if (!b) return;
    const k = b.dataset.live;
    const L = A && A.live;
    const s = L && C.scenes[L.sceneIndex];
    const gid = s && s.type === 'game' ? s.gameId : null;
    switch (k) {
      case 'next': if (!confirmStart()) break; b.disabled = true; await act('next'); break;
      case 'prev': if (confirm('前のシーンに戻りますか？')) await act('prev'); break;
      case 'pause': await act('pause'); break;
      case 'resume': await act('resume'); break;
      case 'autoCancel': await act('autoCancel'); break;
      case 'autoPilot':
        if (b.dataset.on !== '1' && !confirm('自動進行を止めて、運営が「次へ」を押して進める形にしますか？')) break;
        await act('autoPilot', { on: b.dataset.on === '1' }); break;
      case 'joinQr': await act('joinQr', { on: b.dataset.on === '1' }); break;
      case 'extend': await act('extend', { sec: Number(b.dataset.sec) }); break;
      case 'stopTimer': if (confirm('タイマーを停止しますか？（時間切れ処理は行われません）')) await act('stopTimer'); break;
      case 'do': await act('do', { id: b.dataset.id }); break;
      case 'reopen': await act('reopen', { sec: 30 }); break;
      case 'revealAll': if (confirm('全問をまとめて採点・公開しますか？')) await act('revealAll'); break;
      case 'rescore': if (confirm('このゲームの COIN を現在の正解設定で再計算しますか？')) await act('rescore', { gameId: gid }); break;
      case 'resetGame': if (confirm('このゲームの回答と獲得COINをすべて取り消して、最初からやり直しますか？')) await act('resetGame', { gameId: gid }); break;
      case 'line': await act('lineSet', { index: Math.max(0, L.lineIndex + Number(b.dataset.d)) }); break;
      case 'rank': await act('rankSet', { n: L.rankReveal + 1 }); break;
      case 'rankAll': await act('rankSet', { n: 999 }); break;
      case 'rankReset': await act('rankSet', { n: 0 }); break;
      case 'video': await act('video', { cmd: b.dataset.cmd }); break;
      case 'toggleAnswers': showAnswers = !showAnswers; $('#lv-game')._h = null; renderLive(); break;
      case 'notify': {
        const text = $('#nt-text').value.trim();
        if (!text) return Z.toast('本文を入力してください', 'error');
        const r = await act('notify', { to: $('#nt-to').value, characterId: $('#nt-ch').value, text, onScreen: $('#nt-screen').checked });
        if (r.ok) { $('#nt-text').value = ''; Z.toast('送信しました', 'ok'); }
        break;
      }
      case 'adjust': {
        const [kind, target] = $('#cj-target').value.split(':');
        const amount = Math.abs(Number($('#cj-amount').value) || 0) * Number(b.dataset.sign);
        const r = await act('adjust', { kind, target, amount, reason: $('#cj-reason').value.trim() || (amount > 0 ? 'ボーナス' : '減点') });
        if (r.ok) Z.toast(`${amount > 0 ? '+' : ''}${amount} COIN`, 'ok');
        break;
      }
      case 'sfx': await act('sfx', { name: b.dataset.name || '', file: b.dataset.file || '' }); break;
      case 'bgmPlay': await act('bgm', { file: $('#bgm-file').value, volume: Number($('#bgm-vol').value) }); break;
      case 'bgmStop': await act('bgm', { file: '' }); break;
      case 'replayEntries': await act('replayEntries'); break;
      case 'clearAllLogins':
        if (!confirm('全員のスマホをログアウトして、名前の一覧に戻します。\nテストでログインした分を消すためのボタンです（ポイントや名簿は消えません）。\n消したあと、ログインした人から順に参戦演出が出ます。\n\n※ 当日、参加者がログインし始めたあとは押さないでください。\nよろしいですか？')) break;
        await act('clearAllLogins');
        break;
      case 'cue': if ((await act('cue', { text: b.dataset.text })).ok) Z.toast('カンペを送りました', 'ok'); break;
      case 'cueSend': {
        const text = $('#cue-text').value.trim();
        if (!text) return Z.toast('カンペの文字を入力してください', 'error');
        if ((await act('cue', { text })).ok) { $('#cue-text').value = ''; Z.toast('カンペを送りました', 'ok'); }
        break;
      }
      case 'cueClear': await act('cue', { text: '' }); break;
      case 'schedNow': if (confirm('今のシーンが予定どおりに始まったとみなして、予定時刻をずらします（リハーサル用）。よろしいですか？')) await act('scheduleBase', { mode: 'now' }); break;
      case 'schedClear': await act('scheduleBase', { mode: 'clear' }); break;
      case 'rehearsalStart': {
        const speed = Number(($('#rh-speed') || {}).value) || 1;
        const bots = !!($('#rh-bots') || {}).checked;
        if (!confirm(`リハーサルを始めます（${speed > 1 ? speed + '倍速' : '等倍'}・ダミー参加者 ${bots ? 'ON' : 'OFF'}）。\n今の進行・回答・COIN は消えてロビーに戻ります（ログインはそのまま・自動バックアップあり）。\nよろしいですか？`)) break;
        if ((await act('rehearsal', { on: true, speed, bots })).ok) Z.toast('リハーサルを始めました。「本番スタート」を押すと進みます', 'ok');
        break;
      }
      case 'rehearsalEnd':
        if (!confirm('リハーサルを終了します。\nリハーサル中の回答・COIN を消してロビーに戻します（ログインはそのまま）。\n本番はロビーから「本番スタート」で始めます。よろしいですか？')) break;
        if ((await act('rehearsal', { on: false })).ok) Z.toast('リハーサルを終了しました。本番の準備ができています', 'ok');
        break;
      default:
    }
  });
  document.addEventListener('change', (e) => {
    const el = e.target;
    if (el.matches('[data-setleader]')) {
      act('setLeader', { teamId: el.dataset.setleader, pid: el.value }).then((r) => { if (r.ok) Z.toast('回答代表者を変更しました', 'ok'); });
      el.blur();
      return;
    }
    if (el.matches('[data-proxy]')) {
      const s = C.scenes[A.live.sceneIndex];
      const v = el.value;
      if (v === '') return;
      act('answer', { gameId: s.gameId, qId: el.dataset.q, subjectId: el.dataset.s, value: v === '__clear' ? null : Number(v) });
      el.blur();
    }
    if (el.id === 'bgm-vol') act('bgmVolume', { volume: Number(el.value) });
  });
  document.addEventListener('keydown', (e) => {
    if (tab !== 'live' || !A || isEditing() || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === 'ArrowRight') { e.preventDefault(); if (confirmStart()) act('next'); }
    if (e.key === 'p' || e.key === 'P') act(A.live.paused ? 'resume' : 'pause');
  });

  // 時計
  setInterval(() => {
    if (!A || tab !== 'live') return;
    const n = Z.now();
    const L = A.live;
    const x = timeStatus();
    const q = (k) => document.querySelector(`[data-clock=${k}]`);
    if (q('now')) q('now').querySelector('b').textContent = S.hms(n);
    const sc = q('scene');
    if (sc && x.cur) {
      const rem = x.cur.remaining / 1000;
      sc.querySelector('b').textContent = x.preShow ? `開演まで ${S.dur(Math.ceil(x.untilStart / 1000))}` : rem >= 0 ? `残り ${S.dur(Math.ceil(rem))}` : `超過 +${S.dur(Math.floor(-rem))}`;
      sc.classList.toggle('over', !x.preShow && rem < 0);
      sc.classList.toggle('warn', !x.preShow && rem >= 0 && rem <= 60 && x.rows[x.idx].dur > 0);
    }
    const dl = q('delay');
    if (dl) {
      const d = S.delayLabel(x.delay);
      dl.querySelector('b').textContent = d.text;
      dl.className = 'd-' + d.cls;
    }
    const en = q('end');
    if (en) {
      const d = S.delayLabel(x.endDelay);
      en.querySelector('b').textContent = `${S.hm(x.projectedEnd)}（予定 ${S.hm(x.plannedEnd)}）`;
      en.className = 'd-' + d.cls;
    }
    if (n - (renderLive._listAt || 0) > 2000) { renderLive._listAt = n; setSafe($('#lv-scenes'), scenesListHTML()); }
    const ec = document.querySelector('[data-clock=event] b');
    if (ec) ec.textContent = L.eventStartedAt ? fmtMS((n - L.eventStartedAt) / 1000) : '未開始';
    const sa = document.querySelector('[data-sceneauto] b');
    if (sa && L.sceneAuto) {
      const a = L.sceneAuto;
      sa.textContent = fmtMS(Math.max(0, (a.paused ? a.remaining : a.at - n) / 1000)) + (a.paused ? '（停止中）' : '');
    }
    const ap = document.querySelector('[data-autopilot]');
    if (ap && L.auto && L.auto.at) {
      const a = L.auto;
      ap.textContent = fmtMS(Math.max(0, (a.paused ? a.remaining : a.at - n) / 1000)) + (a.paused ? '（一時停止中）' : '');
    }
    const tm = document.querySelector('[data-timer] b');
    if (tm) {
      const ts = Z.timerState(L.timer);
      tm.textContent = ts ? (ts.countdown > 0 ? `開始まで ${Math.ceil(ts.countdown)}` : fmtMS(ts.remaining)) + (ts.paused ? '（停止中）' : '') : 'なし';
    }
  }, 250);

  // =========================================================
  // タイムライン
  // =========================================================
  function timelineHTML() {
    const P = S.plan(C.meta, C.scenes);
    const x = A ? timeStatus() : null;
    const base = x ? x.base : S.clockBase(C.meta);
    const rows = C.scenes.map((s, i) => {
      const r = P.rows[i];
      const isOpen = open.has(s.id);
      const m = A && A.sceneMedia[i];
      const media = [s.video ? `🎞 ${esc(s.video)} ${m && m.video === false ? '<span class="tag ng">未配置</span>' : '<span class="tag ok">OK</span>'}` : '', s.bgm && s.bgm !== 'none' ? `♪ ${esc(s.bgm)} ${m && m.bgm === false ? '<span class="tag ng">未配置</span>' : ''}` : s.bgm === 'none' ? '♪ 停止' : ''].filter(Boolean).join('<br>');
      const g = s.type === 'game' ? game(s.gameId) : null;
      const gapNote = r.fixed && r.gap > 0 ? `<div class="gap-warn muted">前との間 ${S.dur(r.gap)}</div>` : r.fixed && r.gap < 0 ? `<div class="gap-warn" style="color:var(--danger)">⚠ 前のシーンと ${S.dur(-r.gap)} 重複</div>` : '';
      // 実績（本番・リハーサルで実際に始まった時刻と長さ）
      let actual = '<span class="muted">-</span>';
      const log = A && A.live.sceneLog[s.id];
      if (log && log.startedAt) {
        const diff = Math.round((log.startedAt - (base + r.start * 1000)) / 1000);
        const len = log.endedAt ? Math.round((log.endedAt - log.startedAt) / 1000) : null;
        const dcls = diff >= 120 ? 'late' : diff <= -120 ? 'early' : '';
        actual = `<span class="tl-time">${Z.clock(log.startedAt)} <span class="${dcls}" style="font-size:11px">${diff >= 0 ? '+' : ''}${S.dur(diff)}</span><small>${len != null ? `${S.dur(len)}（予定比 ${len - r.dur >= 0 ? '+' : ''}${S.dur(len - r.dur)}）` : A.live.sceneIndex === i ? '進行中' : ''}</small></span>`;
      }
      const memo = [s.staff ? `<b>${esc(s.staff)}</b>` : '', s.note ? esc(s.note.length > 60 ? s.note.slice(0, 60) + '…' : s.note) : ''].filter(Boolean).join('<br>');
      return `<tr class="clickable ${A && A.live.sceneIndex === i ? 'cur' : ''}" data-toggle="${esc(s.id)}"><td class="mono">${i + 1}</td>
        <td class="tl-time">${r.fixed ? '📌' : ''}${S.hm(base + r.start * 1000)}<small>〜${S.hm(base + r.end * 1000)}</small>${gapNote}</td><td class="mono">${esc(s.code || '')}</td>
        <td><span class="tag ${s.type === 'game' ? 'gold' : 'blue'}">${esc(TYPE_LABEL[s.type] || s.type)}</span></td><td><b>${esc(s.title)}</b>${g ? `<br><span class="muted">${esc(g.code)} ${esc(g.title)}</span>` : ''}</td>
        <td class="mono">${fmtMS(s.duration || 0)}</td><td class="tl-note">${memo}</td><td>${actual}</td><td style="font-size:12px">${media}</td><td>${opBtns('scenes', i)}</td></tr>
        ${isOpen ? `<tr><td colspan="10" style="background:#0e1729;padding:14px">${sceneEditor(i)}</td></tr>` : ''}`;
    }).join('');
    const total = P.end;
    return `<h1>タイムライン（進行表） <small>行をクリックで編集・自動保存</small></h1>
      <div class="box"><div class="grid g6" style="align-items:end">${F('開催日', 'meta.eventDate', 'text', { ph: '2026-12-22', rerender: true })}${F('開始時刻', 'meta.startTime', 'text', { ph: '18:00', rerender: true })}
        <div class="f"><span>終了予定</span><b class="mono" style="font-size:18px;color:var(--text)">${S.hm(base + total * 1000)}</b></div>
        <div class="f"><span>合計</span><b class="mono" style="font-size:18px;color:var(--text)">${S.dur(total)}</b></div>
        <div class="span2 row" style="justify-content:flex-end"><button class="btn" data-runsheet="print">🖨 進行表を印刷</button><button class="btn" data-runsheet="csv">📄 CSV</button></div></div>
        <p class="muted" style="font-size:12px;margin:8px 0 0">予定時刻は「開始時刻＋前のシーンまでの尺」で自動計算。📌 の付いたシーンは「固定開始時刻」で始まる予定です。本番中は「実績」に実際の開始時刻と予定との差が入ります。</p></div>
      <div class="box"><div class="scroll" style="max-height:none"><table class="t"><tr><th>#</th><th>予定</th><th>ID</th><th>種類</th><th>タイトル</th><th>尺</th><th>担当・メモ</th><th>実績</th><th>映像・BGM</th><th></th></tr>${rows}</table></div>
      <div class="row" style="margin-top:12px"><span class="muted">シーンを追加：</span>${Object.entries(TYPE_LABEL).map(([k, l]) => `<button class="btn sm" data-op="add" data-path="scenes" data-tpl="scene_${k}">＋ ${l}</button>`).join('')}</div></div>
      <div class="box muted" style="font-size:12px;line-height:1.7">・動画は「映像・画像」タブでアップロードし、シーンの「動画ファイル」で選ぶと自動で再生されます。未配置の間は字幕カード（台詞）で進行できます。<br>
      ・BGM 欄：空欄＝前のBGMを継続 ／ none＝停止 ／ ファイル名＝そのBGMを再生（ループ）。動画再生中はBGMが自動で止まります。<br>
      ・「担当」「進行メモ」は司会・スタッフ用の進行タイマー（/cue）に表示されます。</div>`;
  }

  // 進行表の印刷・CSV
  function runSheetRows() {
    const P = S.plan(C.meta, C.scenes);
    const base = S.clockBase(C.meta);
    return C.scenes.map((s, i) => {
      const r = P.rows[i];
      const g = s.type === 'game' ? game(s.gameId) : null;
      return { no: i + 1, start: S.hm(base + r.start * 1000), end: S.hm(base + r.end * 1000), fixed: r.fixed, dur: S.dur(r.dur), code: s.code || '', type: TYPE_LABEL[s.type] || s.type,
        title: g ? ([g.code, g.title].includes(s.title) ? `${g.code} ${g.title}` : `${s.title}（${g.code} ${g.title}）`) : s.title, staff: s.staff || '', note: s.note || '', media: [s.video, s.bgm && s.bgm !== 'none' ? '♪' + s.bgm : ''].filter(Boolean).join(' / ') };
    });
  }
  document.addEventListener('click', (e) => {
    const b = e.target.closest('[data-runsheet]');
    if (!b) return;
    const rows = runSheetRows();
    if (b.dataset.runsheet === 'csv') {
      const cell = (v) => { const t = String(v == null ? '' : v); return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };
      const lines = [['#', '開始', '終了', '固定', '尺', 'ID', '種類', '内容', '担当', '進行メモ', '映像・BGM']].concat(rows.map((r) => [r.no, r.start, r.end, r.fixed ? '固定' : '', r.dur, r.code, r.type, r.title, r.staff, r.note, r.media]));
      const blob = new Blob(['\ufeff' + lines.map((l) => l.map(cell).join(',')).join('\n')], { type: 'text/csv' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `livant-runsheet-${C.meta.eventDate || 'event'}.csv`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 2000);
      return;
    }
    const w = window.open('', '_blank');
    w.document.write(`<!DOCTYPE html><html lang="ja"><head><meta charset="utf-8"><title>進行表 ${esc(C.meta.eventName || '')}</title><style>
      body{font-family:"Hiragino Kaku Gothic ProN","Noto Sans JP",sans-serif;margin:10mm;font-size:10pt;color:#111}
      h1{font-size:15pt;margin:0 0 2mm} .sub{color:#555;margin-bottom:4mm}
      table{width:100%;border-collapse:collapse} th,td{border:1px solid #999;padding:1.5mm 2mm;vertical-align:top;text-align:left}
      th{background:#eee;font-size:9pt} td.t{font-family:monospace;white-space:nowrap} td.n{white-space:pre-wrap;font-size:9pt} tr{break-inside:avoid}
      @media print{button{display:none}}</style></head><body><button onclick="print()" style="font-size:14px;padding:6px 14px;margin-bottom:8px">印刷する</button>
      <h1>${esc(C.meta.eventName || C.meta.title || '')} 進行表</h1><div class="sub">${esc(C.meta.eventDate || '')} ${esc(C.meta.startTime || '')} 開始 ／ 終了予定 ${rows.length ? rows[rows.length - 1].end : ''} ／ 印刷 ${new Date().toLocaleString('ja-JP')}</div>
      <table><tr><th>#</th><th>時刻</th><th>尺</th><th>ID</th><th>種類</th><th>内容</th><th>担当</th><th>進行メモ</th><th>映像・BGM</th></tr>
      ${rows.map((r) => `<tr><td>${r.no}</td><td class="t">${r.fixed ? '📌' : ''}${r.start}〜${r.end}</td><td class="t">${r.dur}</td><td>${esc(r.code)}</td><td>${esc(r.type)}</td><td>${esc(r.title)}</td><td>${esc(r.staff)}</td><td class="n">${esc(r.note)}</td><td style="font-size:8pt">${esc(r.media)}</td></tr>`).join('')}
      </table></body></html>`);
    w.document.close();
  });

  function sceneEditor(i) {
    const s = C.scenes[i];
    const p = `scenes.${i}`;
    const bgmHelp = '空欄＝継続 / none＝停止 / ファイル名＝再生';
    const common = `${F('ID（表示用コード）', p + '.code')}${F('タイトル', p + '.title')}${F('種類', p + '.type', 'select', { options: Object.entries(TYPE_LABEL), rerender: true })}${F('予定尺（秒）', p + '.duration', 'number', { help: fmtMS(s.duration || 0) })}
      ${F('固定開始時刻（任意）', p + '.fixedStart', 'text', { ph: '例 19:00', help: '空欄＝前のシーンの直後に開始' })}${F('担当', p + '.staff', 'text', { ph: '例 司会A・音響B' })}
      ${F('BGM', p + '.bgm', 'media', { kind: 'audio', help: bgmHelp, ph: 'none / ファイル名' })}
      ${F('背景画像（このシーンだけ）', p + '.bgImage', 'media', { kind: 'image', ph: '（任意）', help: '空欄＝ゲームの背景 → 全体の背景' })}
      ${F('背景動画（このシーンだけ）', p + '.bgVideo', 'media', { kind: 'video', ph: '（任意）', help: '音なしでくり返し。空欄＝ゲームの背景動画' })}
      ${s.type !== 'game' ? F('○秒後に自動で次へ', p + '.autoNextSec', 'number', { help: '0＝しない。例：曲に合わせて起動 → 35秒後に VO1 へ' }) : '<div></div>'}
      ${i > 0 ? F('この場面の前で自動進行を止める', p + '.manualStart', 'check', { help: '運営が「はじめる」を押すまで待つ（例：最終ランキング）' }) : '<div></div>'}
      ${F('進行メモ（司会・スタッフ向け。進行タイマーに表示）', p + '.note', 'textarea', { cls: 'span-all', rows: 2, ph: '例：動画終了後、司会が「それでは任務開始！」で次へ' })}`;
    let extra = '';
    switch (s.type) {
      case 'story':
        extra = `${F('演出', p + '.effect', 'select', { options: [['none', '通常'], ['boot', 'システム起動（自動タイプ）'], ['alert', '警報（赤く点滅）'], ['reveal', '真相公開（ゴールド）']] })}
          ${F('動画ファイル', p + '.video', 'media', { kind: 'video', help: '例：V01.mp4（未配置なら字幕カードで代替）' })}
          ${F('話者キャラ', p + '.characterId', 'select', { options: charOptions() })}
          ${F('動画終了後に自動で次へ', p + '.autoNext', 'check')}
          ${F('字幕・台詞（1行ずつ「次へ」で送る）', p + '.lines', 'lines', { cls: 'span-all', rows: 4 })}
          ${F('このシーンで公開する証拠', p + '.unlockEvidence', 'ids', { options: evOptions(), cls: 'span-all' })}`;
        break;
      case 'game':
        extra = `${F('ゲーム', p + '.gameId', 'select', { options: C.games.map((g) => [g.id, `${g.code} ${g.title}`]) })}<div class="span2 muted" style="font-size:12px">ルール・問題・制限時間は「ゲーム管理」で編集</div>`;
        break;
      case 'lobby': case 'vs':
        extra = `${F('案内キャラ', p + '.characterId', 'select', { options: charOptions() })}${F('案内セリフ', p + '.navigator', 'text', { cls: 'span3' })}`
          + (s.type === 'lobby' ? `${F('開始前の待機（QR を出さず「本番スタート」を待つ）', p + '.standby', 'check')}<div class="span3 muted" style="font-size:12px">OFF のロビー（ログイン待機）は、本番スタートのあと全員ログインしたら自動で次へ進みます（そろわなくても「尺」の秒数で次へ）</div>` : '')
          + (s.type === 'vs' ? `${F('QR を出す（まだログインしていない人がいるときだけ）', p + '.joinQr', 'check')}` : '');
        break;
      case 'evidence':
        extra = F('表示する証拠（空＝全部）', p + '.evidenceIds', 'ids', { options: evOptions(), cls: 'span-all' });
        break;
      case 'ranking':
        extra = `${F('ランキング種別', p + '.rankingType', 'select', { options: [['individual', '個人（大人）'], ['junior', 'ジュニア（子供）'], ['team', 'チーム']] })}
          ${F('表示人数（0＝全員）', p + '.topN', 'number')}${F('見出しラベル', p + '.label')}
          ${F('1人（1チーム）ずつ公開', p + '.stepReveal', 'check')}${F('公開の順番', p + '.revealOrder', 'select', { options: [['top', '1位から（上から順番に）'], ['bottom', '最下位から']] })}${F('ポイントを伏せる', p + '.hideValues', 'check')}`;
        break;
      case 'awards':
        extra = F('特別賞（1行に1つ・表示のみ）', p + '.specialAwards', 'lines', { cls: 'span-all', rows: 3 });
        break;
      case 'ending':
        extra = `${F('最後のメッセージ', p + '.message', 'text', { cls: 'span2' })}
          ${F('エンドロールの長さ（秒）', p + '.rollSec', 'number', { help: '0＝曲の長さに合わせる（最後の12秒はメッセージで止まる）' })}
          ${F('曲をくり返す', p + '.bgmLoop', 'check', { help: 'OFF＝曲は1回だけ' })}
          ${F('エンドロールの最後に入れる文（1行ずつ。# で始まる行は見出し）', p + '.credits', 'lines', { cls: 'span-all', rows: 4, ph: '# SPECIAL THANKS' })}
          ${F('先に流す動画（任意）', p + '.video', 'media', { kind: 'video', help: '空欄＝黒い画面のエンドロールだけ' })}
          <div class="span-all muted" style="font-size:12px">エンドロールには、最終結果（BEST UNIT・WANTED 1〜3位・ジュニア）、ミッション、キャラ、チームごとの全員の名前が自動で入ります。</div>`;
        break;
      case 'break':
        extra = `${F('会場画面のメッセージ', p + '.message', 'text', { cls: 'span2', ph: 'まもなく再開します' })}${F('案内キャラ', p + '.characterId', 'select', { options: charOptions() })}
          ${F('再開までのカウントダウンを表示', p + '.showClock', 'check')}`;
        break;
      default:
    }
    return `<div class="grid g4">${common}${extra}</div>`;
  }

  // =========================================================
  // ゲーム管理
  // =========================================================
  function gamesHTML() {
    selGame = Math.min(selGame, C.games.length - 1);
    const list = C.games.map((g, i) => `<button class="game-tab ${i === selGame ? 'on' : ''}" data-selgame="${i}"><small>${esc(g.code)} ・ ${g.scope === 'team' ? 'チーム' : '個人'} ・ ${esc({ host: '1問ずつ', sheet: 'まとめて', rush: 'スピード', hunt: '謎解き' }[g.mode] || '')}</small>${esc(g.title)}<small>${g.questions.length}問</small></button>`).join('');
    return `<h1>ゲーム管理 <small>問題・選択肢・正解・配点・制限時間・画像をここで変更（自動保存）</small></h1>
      <div class="games-layout"><div>${list}
        <div class="box" style="margin-top:10px"><div class="muted" style="font-size:12px;margin-bottom:6px">ゲームを追加</div>
          <button class="btn sm" data-op="add" data-path="games" data-tpl="game_host">＋ 1問ずつ</button>
          <button class="btn sm" data-op="add" data-path="games" data-tpl="game_sheet">＋ まとめて回答</button>
          <button class="btn sm" data-op="add" data-path="games" data-tpl="game_rush">＋ スピード回答</button></div></div>
      <div>${C.games[selGame] ? gameEditor(selGame) : '<div class="box">ゲームがありません</div>'}</div></div>`;
  }
  document.addEventListener('click', (e) => {
    const b = e.target.closest('[data-selgame]');
    if (!b) return;
    selGame = Number(b.dataset.selgame);
    renderTab();
  });

  function gameEditor(gi) {
    const g = C.games[gi];
    const p = `games.${gi}`;
    const used = C.scenes.filter((s) => s.gameId === g.id).map((s) => s.title);
    const monOpts = C.monsters.map((m) => [m.id, m.name]);
    return `<div class="box gold"><div class="row" style="margin-bottom:10px"><h2 class="grow" style="margin:0">${esc(g.code)} ${esc(g.title)}</h2>
        <span class="muted" style="font-size:12px">${used.length ? '使用シーン：' + used.map(esc).join('、') : '<span style="color:var(--danger)">タイムライン未使用</span>'}</span>
        <button class="btn sm red" data-op="del" data-path="games" data-i="${gi}">ゲームを削除</button></div>
      <div class="grid g4">${F('コード', p + '.code')}${F('タイトル', p + '.title')}${F('サブタイトル', p + '.subtitle', 'text', { cls: 'span2' })}
        ${F('進行方式', p + '.mode', 'select', { options: Object.entries(MODE_LABEL), rerender: true })}
        ${F('個人戦／チーム戦', p + '.scope', 'select', { options: [['individual', '個人戦'], ['team', 'チーム戦']], rerender: true })}
        ${g.scope === 'team' ? F('チーム獲得COINの扱い', p + '.teamAward', 'select', { options: [['members', 'メンバー全員に同額付与'], ['team', 'チームスコアとして別管理']] }) : '<div></div>'}
        ${g.mode !== 'host' ? F('制限時間（秒）', p + '.timeLimit', 'number') : F('1問の制限時間（秒・既定）', p + '.questionTime', 'number', { help: '0＝タイマーなし（手動で締切）' })}
        ${F('1問の既定配点（COIN）', p + '.pointsPerCorrect', 'number', { help: '問題ごとの配点が0のとき使用' })}
        ${g.mode === 'rush' ? `${F('不正解時のロック（ミリ秒）', p + '.wrongLockMs', 'number', { step: 500 })}${F('ゴールまでの正解数（演出用）', p + '.goal', 'number')}${F('出題順をシャッフル', p + '.shuffle', 'check')}` : `${F('開始時に抽選する問題数（0＝全問）', p + '.draw', 'number')}${F('出題順をシャッフル', p + '.shuffle', 'check')}`}
        ${F('ルール説明中の動画', p + '.introVideo', 'media', { kind: 'video', ph: '（任意）' })}
        ${F('スタート時のBGM（1回だけ）', p + '.startBgm', 'media', { kind: 'audio', ph: '（任意）', help: 'スタートしたときに1回だけ流し、終わったら右の「ゲーム中のBGM」に切り替わります' })}
        ${g.mode !== 'host' ? F('スタートまでの秒数', p + '.startLead', 'number', { step: 0.1, help: '「スタート」を押してから回答が始まるまで（空欄＝3秒）。MISSION 02 はスタート時のBGMの「3・2・1・スタート！」に合わせて 20.4秒。この間は問題を出さず、制限時間も減りません' }) : ''}
        ${(() => {
          // ゲーム中のBGM（くり返し）＝タイムラインでこのゲームを使う場面の BGM（同じ設定をここからも変えられる）
          const si = C.scenes.findIndex((x) => x.type === 'game' && x.gameId === g.id);
          return si >= 0 ? F('ゲーム中のBGM（くり返し）', `scenes.${si}.bgm`, 'media', { kind: 'audio', ph: '（任意）', help: 'スタートしてから結果発表まで流れます（ルール説明の間は流れません）。タイムラインの場面のBGMと同じ設定です' })
            : '<div class="muted" style="font-size:12px">ゲーム中のBGM：タイムラインにこのゲームの場面を入れると設定できます</div>';
        })()}
        ${g.scope === 'team' ? F('チーム戦の操作', p + '.teamDraft', 'select', { options: [['leader', '代表者のスマホだけ'], ['all', 'みんなで選べる・丸を付けられる（提出は代表者）']] }) : ''}
        ${g.mode === 'sheet' ? F('順位ボーナス（COIN・カンマ区切り）', p + '.rankBonus', 'text', { dtype: 'nums', help: '例：30,20,10 → 1位+30・2位+20・3位+10。順位＝見つけた数（正解数）が多い順、同じなら先に提出した順。空欄＝なし' }) : ''}
        ${g.mode === 'host' ? F('正解発表を見せる秒数', p + '.revealSec', 'number', { help: '自動進行で正解発表（解説）を見せる時間。空欄＝全体の設定（8秒）' }) : ''}
        ${g.mode === 'host' ? F('正解発表の前のドラムロール（秒）', p + '.drumrollSec', 'number', { help: 'この秒数だけ「正解は…」を出してから答えを出す。0＝なし' }) : ''}
        ${g.mode === 'host' ? F('早押しボーナス（COIN）', p + '.fastBonus', 'number', { help: '1問ごとに、いちばん早く正解したチーム（人）に足す COIN。0＝なし' }) : ''}
        ${(g.questions || []).some((q) => q.type === 'tap') ? F('間違い探しの判定の広さ', p + '.tapTolerance', 'number', { step: 0.1, help: '正解の円の何倍まで当たりにするか（1＝データどおり・既定 1.6）' }) + F('その場で判定（当たり ○・はずれ ×）', p + '.tapInstant', 'check', { help: 'ON：タップしたらすぐ当たり（○ をチームで共有）かはずれ（×）。全部見つけたら自動で終わり（提出なし）。順位は 見つけた数 → 早さ。OFF：丸を付けて代表者が提出（答え合わせは最後）' })
          + F(g.tapInstant ? 'はずれのあとの待ち時間（秒）' : '丸を付けたあとの待ち時間（秒）', p + '.tapCooldownSec', 'number', { step: 1, help: g.tapInstant ? 'はずれ（×）を押したら、チーム全員がこの秒数のあいだタップできない（あてずっぽう防止・0＝待ちなし・既定 10）' : 'だれかが丸を1つ付けたら、チーム全員がこの秒数のあいだ次の丸を付けられない（あてずっぽう防止・0＝待ちなし・既定 15）。消すのはいつでもできる' }) : ''}
      </div>
      <h3>ルール説明（会場画面・スマホに表示）</h3><div class="grid g4">${F('ルール（1行に1項目）', p + '.rules', 'lines', { cls: 'span-all', rows: 4 })}
        ${F('案内キャラ', p + '.navigator.characterId', 'select', { options: charOptions() })}${F('案内セリフ', p + '.navigator.text', 'text', { cls: 'span3' })}</div>
      <h3>ストーリー連動</h3><div class="grid g2">${F('結果発表で公開する証拠', p + '.unlockEvidence', 'ids', { options: evOptions() })}
        ${F('容疑者として表示するキャラ', p + '.suspects', 'ids', { options: C.characters.map((c) => [c.id, c.name]) })}${F('回答中に証拠ファイルを表示', p + '.showEvidence', 'check')}${F('答えを次の映像まで伏せる', p + '.secretAnswer', 'check', { help: '正解発表をとばし、会場画面とスマホに正解を出さない。COIN は次の場面に進んだときに入る（犯人の特定など）' })}</div>
      <h3>演出（このゲームだけ）</h3><div class="grid g4">${F('背景画像', p + '.bgImage', 'media', { kind: 'image', ph: '（任意）', help: '空欄＝全体の背景（設定タブ）' })}
        ${F('会場画面の背景動画', p + '.bgVideo', 'media', { kind: 'video', ph: '（任意）例 bg_toy.mp4', help: '音なしでくり返し流し、上にタイマーを重ねます' })}
        ${F('背景動画を流すとき', p + '.bgVideoWhen', 'select', { options: [['play', 'ゲーム中（説明・結果発表は除く）'], ['all', 'このゲームの間ずっと']] })}
        ${F('スマホの背景動画', p + '.phoneBgVideo', 'media', { kind: 'video', ph: '（任意）例 bg_kart_phone.mp4', help: '説明〜回答中、参加者のスマホの背景に音なしで流します。全員が読み込むので、数MBの短い動画にしてください' })}
        ${F('背景動画の明るさ', p + '.bgVideoOpacity', 'number', { step: 0.05, help: '0.1〜1（既定 0.75）。文字が読みにくければ下げる' })}
        ${F('会場画面は指示とタイマーだけ', p + '.screenClockOnly', 'check', { help: '盤面・問題・答え合わせはスマホだけに出す（会場画面には映さない）' })}
        <div class="span-all muted" style="font-size:12px">ゲーム中のBGMは「タイムライン」でこのゲームのシーンに設定します。効果音は下の表で、このゲームの間だけ差し替えられます（空欄＝全体の設定 → 内蔵の音）。</div></div>
      <details style="margin-top:6px"><summary class="muted" style="cursor:pointer">効果音の差し替え（このゲームだけ）${Object.values(g.sounds || {}).filter(Boolean).length ? ` ・ ${Object.values(g.sounds).filter(Boolean).length}件` : ''}</summary>${soundTable(p + '.sounds', (C.design && C.design.sounds) || {}, '空欄＝全体の設定')}</details>
      ${g.mode === 'host' ? `<h3>記憶タイム（図鑑表示）</h3><div class="row"><label class="chk"><input type="checkbox" data-gameflag="memory" data-gi="${gi}" ${g.memory ? 'checked' : ''}> 第1問の前に図鑑を表示する</label></div>
        ${g.memory && g.memory.sets ? `<div class="grid g4" style="margin-top:8px">${F('記憶時間（秒）', p + '.memory.duration', 'number')}${F('解説時間（秒）', p + '.memory.reviewTime', 'number')}${F('スマホにも盤面を表示', p + '.memory.onPhones', 'check')}${F('1問の制限時間（秒）', p + '.questionTime', 'number')}</div>
          <div class="muted" style="font-size:12px;margin:8px 0">盤面セット：「本番」にチェックした盤面を上から順に出題します（予備と入れ替えるときはチェックを付け替え）。各盤面の設問は下の問題一覧で「盤面」を指定。記憶・答え合わせの秒数が空欄のセットは、上の秒数を使います。「画像」を外すと名前だけで出します。</div>
          <table class="t"><tr><th>盤面</th><th>本番</th><th>名前</th><th>見出し・記憶/答え合わせ（秒）・画像</th><th>設問</th></tr>${g.memory.sets.map((st, si) => `<tr><td class="mono">${esc(st.id)}</td><td><input type="checkbox" data-setuse="${gi}" data-si="${si}" ${st.spare ? '' : 'checked'}></td>
            <td style="font-size:11px">${(st.grid || []).map((r) => r.map(esc).join('・')).join('<br>')}</td>
            <td style="min-width:220px">${st.spare ? '<span class="muted">（予備）</span>' : `<input data-bind="games.${gi}.memory.sets.${si}.label" value="${esc(st.label || '')}" placeholder="見出し（例 ウォーミングアップ）" style="width:100%">
              <div class="row" style="gap:6px;margin-top:4px"><input type="number" data-bind="games.${gi}.memory.sets.${si}.duration" data-type="nullnum" value="${esc(st.duration ?? '')}" placeholder="記憶" style="width:70px">
              <input type="number" data-bind="games.${gi}.memory.sets.${si}.reviewTime" data-type="nullnum" value="${esc(st.reviewTime ?? '')}" placeholder="答え合わせ" style="width:70px">
              <label class="chk"><input type="checkbox" data-bind="games.${gi}.memory.sets.${si}.images" data-type="bool" ${st.images === false ? '' : 'checked'}> 画像</label></div>`}</td>
            <td class="mono">${g.questions.filter((q) => q.set === st.id).map((q) => (q.type === 'grid' ? '盤面うめ' : '')).filter(Boolean).join('') || g.questions.filter((q) => q.set === st.id).length + '問'}</td></tr>`).join('')}</table>
          ${memImageEditor(g, gi)}`
        : g.memory ? `<div class="grid g4" style="margin-top:8px">${F('記憶時間（秒）', p + '.memory.duration', 'number')}${F('スマホにも図鑑を表示', p + '.memory.onPhones', 'check')}${F('表示するモンスター', p + '.memory.monsterIds', 'ids', { options: monOpts, cls: 'span-all' })}</div>` : ''}
        <h3>相棒の進化</h3><div class="row"><label class="chk"><input type="checkbox" data-gameflag="evolution" data-gi="${gi}" ${g.evolution ? 'checked' : ''}> このゲームの正解数で相棒モンスターを進化させる</label></div>
        ${g.evolution ? `<div class="grid g4" style="margin-top:8px">${[0, 1, 2].map((k) => F(`進化${k + 1}段階目`, `${p}.evolution.chain.${k}`, 'select', { options: [['', '（なし）'], ...monOpts] })).join('')}${F('進化に必要な正解数（カンマ区切り）', p + '.evolution.thresholds', 'text', { help: '例：0,4,8', dtype: 'nums' })}</div>` : ''}` : ''}
      </div>
      <div class="box"><div class="row" style="margin-bottom:10px"><h2 class="grow" style="margin:0">問題（${g.questions.length}問${g.questions.some((q) => q.spare) || (g.memory && g.memory.sets) ? ` ・ 本番 ${activeCount(g)}問` : ''}）${g.mode === 'rush' ? '<span class="muted" style="font-size:12px"> ・ スピード回答は全問がプールになります</span>' : ''}</h2>
        <button class="btn sm" data-op="add" data-path="${p}.questions" data-tpl="q_choice">＋ 4択</button><button class="btn sm" data-op="add" data-path="${p}.questions" data-tpl="q_choice10">＋ 10択</button>
        <button class="btn sm" data-op="add" data-path="${p}.questions" data-tpl="q_tap">＋ 画像タップ</button><button class="btn sm" data-op="add" data-path="${p}.questions" data-tpl="q_text">＋ 文字入力</button>
        <button class="btn sm blue" data-import="${gi}">一括インポート</button></div>
        <div class="ed-list">${g.questions.map((q, qi) => questionItem(gi, qi)).join('')}</div></div>`;
  }

  // MISSION 04：名前ごとの画像（本番の盤面に出る名前＋設問の選択肢）
  const normName = (x) => String(x == null ? '' : x).normalize('NFKC').toLowerCase().replace(/\s+/g, '');
  function memNames(g) {
    const names = [];
    const add = (n) => { const k = String(n || '').trim(); if (k && !names.includes(k)) names.push(k); };
    for (const st of g.memory.sets.filter((x) => !x.spare && x.images !== false)) {
      (st.grid || []).forEach((r) => r.forEach(add));
      g.questions.filter((q) => q.set === st.id && !q.spare).forEach((q) => (q.options || []).forEach((o) => add(o.text)));
    }
    return names;
  }
  function memImageFor(g, name) {
    const set = (g.memory.images || {})[name];
    if (set) return { file: set, auto: false, ok: MEDIA.some((m) => m.file === set) || /^(https?:)?\//.test(set) };
    const m = MEDIA.find((x) => x.kind === 'image' && normName(x.file.replace(/\.[^.]+$/, '')) === normName(name));
    return m ? { file: m.file, auto: true, ok: true } : null;
  }
  let memImgOpen = false;
  document.addEventListener('toggle', (e) => { if (e.target.classList && e.target.classList.contains('memimg')) memImgOpen = e.target.open; }, true);
  function memImageEditor(g, gi) {
    const names = memNames(g);
    const rows = names.map((n) => ({ n, im: memImageFor(g, n) }));
    const linked = rows.filter((r) => r.im && r.im.ok).length;
    return `<details class="memimg" style="margin-top:10px"${memImgOpen || !linked ? ' open' : ''}><summary style="cursor:pointer"><b>名前ごとの画像</b> <span class="muted">${linked} / ${names.length} 件つながっています</span></summary>
      <div class="muted" style="font-size:12px;margin:8px 0">画像のファイル名を名前と同じにすると（例：<b>ピカチュウ.png</b>）自動でつながります。「映像・画像」タブでまとめてアップロードできます（zip も可）。ファイル名が違うときだけ、右の欄で画像を選んでください。画像がない名前は文字だけで表示されます。</div>
      <table class="t"><tr><th style="width:64px">画像</th><th>名前</th><th>画像ファイル（空欄＝同じ名前のファイルを自動で使う）</th></tr>${rows.map(({ n, im }) => `<tr>
        <td>${im && im.ok ? `<img src="${esc(mediaSrc(im.file))}" alt="" style="height:44px;max-width:60px;object-fit:contain">` : '<span class="muted">—</span>'}</td>
        <td><b>${esc(n)}</b></td>
        <td><input data-memimg="${gi}" data-name="${esc(n)}" value="${esc((g.memory.images || {})[n] || '')}" list="dl-image" placeholder="${im && im.auto ? '自動：' + esc(im.file) : '未設定（文字だけ）'}" style="width:260px">
          ${im && im.auto ? '<span class="tag ok">自動</span>' : im && im.ok ? '<span class="tag ok">OK</span>' : im ? '<span class="tag ng">ファイルがありません</span>' : ''}</td></tr>`).join('')}</table></details>`;
  }
  document.addEventListener('change', (e) => {
    const el = e.target;
    if (!el.dataset.memimg) return;
    const g = C.games[Number(el.dataset.memimg)];
    if (!g || !g.memory) return;
    const imgs = { ...(g.memory.images || {}) };
    const v = el.value.trim();
    if (v) imgs[el.dataset.name] = v; else delete imgs[el.dataset.name];
    g.memory.images = imgs;
    saveKey('games');
    renderTab();
  });

  // 盤面セットの本番／予備
  document.addEventListener('change', (e) => {
    const el = e.target;
    if (!el.dataset.setuse) return;
    const g = C.games[Number(el.dataset.setuse)];
    const st = g.memory && g.memory.sets && g.memory.sets[Number(el.dataset.si)];
    if (!st) return;
    st.spare = !el.checked;
    saveKey('games');
    renderTab();
  });
  // 記憶タイム・進化の ON/OFF
  document.addEventListener('change', (e) => {
    const el = e.target;
    if (!el.dataset.gameflag) return;
    const g = C.games[Number(el.dataset.gi)];
    if (el.dataset.gameflag === 'memory') {
      if (!el.checked && g.memory && g.memory.sets && !confirm('盤面セット（' + g.memory.sets.length + '面）の設定も消えます。よろしいですか？')) { el.checked = true; return; }
      g.memory = el.checked ? { duration: 30, monsterIds: C.monsters.map((m) => m.id), onPhones: false } : null;
    }
    if (el.dataset.gameflag === 'evolution') g.evolution = el.checked ? { chain: C.monsters.slice(0, 3).map((m) => m.id), thresholds: [0, 4, 8] } : null;
    saveKey('games');
    renderTab();
  });
  function questionItem(gi, qi) {
    const g = C.games[gi];
    const q = g.questions[qi];
    const p = `games.${gi}.questions.${qi}`;
    const isOpen = open.has(q.id);
    let ansPreview = '';
    if (q.type === 'choice') ansPreview = `正解 ${Z.letter(Number(q.answer))}：${esc((q.options[q.answer] || {}).text || '?')}`;
    if (q.type === 'tap') ansPreview = `${(q.spots || []).length}か所`;
    if (q.type === 'text') ansPreview = `正解：${esc(q.answer || '')}`;
    if (q.type === 'grid') ansPreview = `正解＝盤面${esc(q.set || '')}`;
    return `<div class="ed-item"><div class="ed-head" data-toggle="${esc(q.id)}"><span class="n">Q${qi + 1}</span><span class="tag">${esc({ choice: q.options.length + '択', tap: 'タップ', text: '入力', grid: '盤面うめ' }[q.type] || q.type)}</span>
      ${q.division ? `<span class="tag">${esc(divLabel(q.division))}</span>` : ''}${q.set ? `<span class="tag">盤面${esc(q.set)}</span>` : ''}${q.spare ? '<span class="tag gold">予備</span>' : ''}<span class="tt">${esc(q.prompt)}</span><span class="muted" style="font-size:12px">${ansPreview}${q.points ? ` ・ ${q.points}COIN` : ''}</span>${opBtns(`games.${gi}.questions`, qi)}</div>
      ${isOpen ? `<div class="ed-body">${questionEditor(gi, qi)}</div>` : ''}</div>`;
  }

  function questionEditor(gi, qi) {
    const g = C.games[gi];
    const q = g.questions[qi];
    const p = `games.${gi}.questions.${qi}`;
    let body = `<div class="grid g4">${F('形式', p + '.type', 'select', { options: Object.entries(QTYPE_LABEL), rerender: true })}
      ${F('配点（COIN）', p + '.points', 'number', { help: q.type === 'tap' ? '1か所あたり' : q.type === 'grid' ? '1マスあたり' : '0＝ゲームの既定配点' })}
      ${g.mode === 'host' ? F('制限時間（秒）', p + '.time', 'number', { help: '0＝ゲームの既定' }) : '<div></div>'}
      ${C.monsters.length ? F('正解で捕獲するモンスター', p + '.capture', 'select', { options: [['', '（なし）'], ...C.monsters.map((m) => [m.id, m.name])] }) : '<div></div>'}
      ${divisional(g) ? F('事業部', p + '.division', 'select', { options: DIV_OPTS, help: '空欄＝全員に出題' }) : ''}
      ${g.memory && g.memory.sets ? F('盤面（セット）', p + '.set', 'select', { options: g.memory.sets.map((st) => [st.id, '盤面' + st.id]) }) : ''}
      ${F('予備（本番では出題しない）', p + '.spare', 'check')}
      ${F('問題文', p + '.prompt', 'textarea', { cls: 'span-all', rows: 2 })}`;
    if (q.type === 'choice') {
      body += `${F('選択肢（1行に1つ・4択でも10択でも可）', p + '.options', 'options', { cls: 'span2', rows: Math.max(4, q.options.length) })}
        <div class="span2 grid">${F('正解', p + '.answer', 'select', { num: true, options: q.options.map((o, i) => [i, `${Z.letter(i)}：${o.text}`]) })}
        ${F('問題画像（任意）', p + '.image', 'media', { kind: 'image' })}${F('解説（正解発表時に表示）', p + '.explanation', 'textarea', { rows: 2 })}</div>
        ${F('手がかり（会場画面とスマホに表示・任意）', p + '.clue', 'textarea', { cls: 'span2', rows: 4, help: 'FINAL MISSION のステージなど。改行もそのまま出ます' })}
        ${F('正解発表のときの AIハヤト のひとこと（任意）', p + '.aside', 'text', { cls: 'span2', help: '会場画面とスマホの解説の下に出ます' })}
        ${(g.suspects || []).length ? F('正解発表で「シロ」にする容疑者', p + '.clears', 'ids', { cls: 'span2', options: (g.suspects || []).map((id) => [id, (C.characters.find((c) => c.id === id) || {}).name || id]) }) : ''}`;
    } else if (q.type === 'grid') {
      body += `<div class="span-all muted" style="font-size:13px">盤面うめ：この問題の「盤面（セット）」の名前の並びが正解です。スマホではマスをタップして、盤面の名前の一覧（あいうえお順）から選びます。「制限時間」がマスを埋める時間、「配点」は1マスあたりです。</div>`;
    } else if (q.type === 'text') {
      body += `${F('正解（複数可：カンマ・改行区切り）', p + '.answer', 'textarea', { cls: 'span2', rows: 2, help: 'ひらがな/カタカナ・全角半角・空白の違いは自動で吸収' })}${F('解説', p + '.explanation', 'textarea', { cls: 'span2', rows: 2 })}`;
    } else if (q.type === 'tap') {
      body += `${F('画像「前」', p + '.image', 'media', { kind: 'image' })}${F('画像「後」（タップする方）', p + '.image2', 'media', { kind: 'image' })}
        ${F('画像の縦横比（高さ÷幅）', p + '.aspect', 'number', { step: 0.01, help: '800×600 なら 0.75' })}${F('タップできる最大数', p + '.maxTaps', 'number')}
        ${F('解説', p + '.explanation', 'textarea', { cls: 'span-all', rows: 2 })}
        <div class="span-all"><div class="muted" style="font-size:12px;margin:6px 0">「後」の画像をクリックすると正解ポイントを追加できます（半径は％で調整）</div>
          <div class="row" style="align-items:flex-start"><div class="spot-editor" data-spotq="${p}">${q.image2 || q.image ? `<img src="${esc(mediaSrc(q.image2 || q.image))}" alt="">` : '<div style="padding:40px" class="muted">画像を設定してください</div>'}
            ${(q.spots || []).map((s, si) => `<span class="sp" style="left:${s.x}%;top:${s.y}%;width:${s.r * 2}%;height:${(s.r * 2) / (q.aspect || 0.75)}%"><b>${si + 1}</b></span>`).join('')}</div>
            <div class="grow"><table class="t"><tr><th>#</th><th>X%</th><th>Y%</th><th>半径%</th><th>ラベル（正解発表で表示）</th><th></th></tr>
              ${(q.spots || []).map((s, si) => `<tr><td>${si + 1}</td><td><input type="number" step="0.5" data-bind="${p}.spots.${si}.x" data-type="number" value="${s.x}" data-rerender="1"></td><td><input type="number" step="0.5" data-bind="${p}.spots.${si}.y" data-type="number" value="${s.y}" data-rerender="1"></td>
                <td><input type="number" step="0.5" data-bind="${p}.spots.${si}.r" data-type="number" value="${s.r}" data-rerender="1"></td><td><input data-bind="${p}.spots.${si}.label" value="${esc(s.label || '')}"></td><td><button class="btn xs red" data-op="del" data-path="${p}.spots" data-i="${si}">✕</button></td></tr>`).join('')}</table></div></div></div>`;
    }
    body += '</div>';
    if (g.mode === 'host' && q.type === 'choice') {
      const kc = q.kidCard || {};
      body += `<h3>子供カード（子供エージェントにだけ表示）</h3><div class="grid g4">
        <label class="f"><span>カードの文字</span><input data-kid="${p}" data-k="text" value="${esc(kc.text || '')}" placeholder="空欄＝子供カードなし"></label>
        <label class="f"><span>ヒント</span><input data-kid="${p}" data-k="hint" value="${esc(kc.hint || '')}"></label>
        <label class="f"><span>カード画像</span><input data-kid="${p}" data-k="image" value="${esc(kc.image || '')}" list="dl-image"></label></div>`;
    }
    return body;
  }
  const mediaSrc = (f) => (/^(https?:)?\//.test(f) ? f : '/media/' + encodeURIComponent(f));

  document.addEventListener('input', (e) => {
    const el = e.target;
    if (!el.dataset.kid) return;
    const q = getP(C, el.dataset.kid);
    q.kidCard = q.kidCard || { text: '', hint: '', image: '' };
    q.kidCard[el.dataset.k] = el.value;
    if (!q.kidCard.text && !q.kidCard.image) q.kidCard = null;
    saveKey('games');
  });

  // 間違い探しの正解ポイント追加
  document.addEventListener('click', (e) => {
    const ed = e.target.closest('[data-spotq]');
    if (!ed || !ed.querySelector('img')) return;
    const r = ed.getBoundingClientRect();
    const q = getP(C, ed.dataset.spotq);
    q.spots = q.spots || [];
    q.spots.push({ x: Math.round(((e.clientX - r.left) / r.width) * 1000) / 10, y: Math.round(((e.clientY - r.top) / r.height) * 1000) / 10, r: 6, label: '' });
    saveKey('games');
    renderTab();
  });

  // 問題の一括インポート
  document.addEventListener('click', (e) => {
    const b = e.target.closest('[data-import]');
    if (!b) return;
    const gi = Number(b.dataset.import);
    modal(`<h2>問題の一括インポート（${esc(C.games[gi].title)}）</h2>
      <p class="muted" style="font-size:12px;line-height:1.7">スプレッドシートからコピーして貼り付け（タブ区切り）またはカンマ区切り。<br>
      列：<b>問題文, 選択肢A, 選択肢B, 選択肢C, 選択肢D, …, 正解, 配点(任意)</b><br>
      正解は A/B/C… または 1/2/3… または 正解の選択肢の文字そのもの。配点を入れる場合は「配点:10」のように最後の列に書いてください。</p>
      <textarea id="imp-text" rows="10" style="width:100%" placeholder="パンはパンでも食べられないパンは？	フライパン	メロンパン	あんパン	食パン	A"></textarea>
      <div class="row" style="margin-top:10px"><label class="chk"><input type="radio" name="imp-mode" value="append" checked> 末尾に追加</label><label class="chk"><input type="radio" name="imp-mode" value="replace"> すべて置き換え</label>
        <span class="grow"></span><button class="btn" data-close>キャンセル</button><button class="btn primary" id="imp-go">取り込む</button></div>`);
    $('#imp-go').onclick = () => {
      const rows = $('#imp-text').value.split(/\r?\n/).map((l) => (l.includes('\t') ? l.split('\t') : l.split(',')).map((x) => x.trim())).filter((r) => r.filter(Boolean).length >= 3);
      const qs = [];
      for (const r of rows) {
        let cells = r.filter((x, i) => x !== '' || i === 0);
        let points = 0;
        if (/^配点[:：]?\d+$/.test(cells[cells.length - 1])) points = Number(cells.pop().replace(/\D/g, ''));
        const [prompt, ...rest] = cells;
        const ans = rest.pop();
        const options = rest.map((text) => ({ text }));
        let answer = 0;
        if (/^[A-Za-z]$/.test(ans)) answer = ans.toUpperCase().charCodeAt(0) - 65;
        else if (/^\d+$/.test(ans)) answer = Number(ans) - 1;
        else { const k = rest.indexOf(ans); answer = k >= 0 ? k : 0; }
        if (!prompt || options.length < 2) continue;
        qs.push({ id: rid('q'), type: 'choice', prompt, options, answer: Math.max(0, Math.min(options.length - 1, answer)), points, time: 0, image: '', explanation: '', kidCard: null });
      }
      if (!qs.length) return Z.toast('読み取れる行がありませんでした', 'error');
      const mode = document.querySelector('input[name=imp-mode]:checked').value;
      const g = C.games[gi];
      g.questions = mode === 'replace' ? qs : g.questions.concat(qs);
      saveKey('games');
      closeModal();
      renderTab();
      Z.toast(`${qs.length}問を取り込みました`, 'ok');
    };
  });

  // =========================================================
  // 参加者・チーム
  // =========================================================
  function peopleHTML() {
    const L = A ? A.live : { logins: {} };
    const teamOpts = [['', '（未所属）'], ...C.teams.map((t) => [t.id, t.name])];
    const teams = C.teams.map((t, i) => `<tr><td><input data-bind="teams.${i}.name" value="${esc(t.name)}"></td><td><input data-bind="teams.${i}.logo" value="${esc(t.logo || '')}" list="dl-image" placeholder="紋章の画像（任意）" style="width:150px"></td><td><input data-bind="teams.${i}.unit" value="${esc(t.unit || '')}" placeholder="LION など"></td>
      <td><select data-bind="teams.${i}.division">${DIV_OPTS.map(([v, l]) => `<option value="${v}" ${(t.division || '') === v ? 'selected' : ''}>${l}</option>`).join('')}</select></td>
      <td><input type="color" data-bind="teams.${i}.color" value="${esc(t.color || '#888888')}"></td>
      <td><select data-bind="teams.${i}.leaderId"><option value="">（なし）</option>${C.participants.filter((p) => p.teamId === t.id && p.role !== 'child' && p.competing !== false).map((p) => `<option value="${esc(p.id)}" ${t.leaderId === p.id ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></td>
      <td class="mono">${C.participants.filter((p) => p.teamId === t.id).length}人</td><td>${opBtns('teams', i, { dup: false })}</td></tr>`).join('');
    const people = C.participants.map((p, i) => {
      const lg = L.logins[p.id];
      const on = A && A.online[p.id];
      return `<tr><td><input data-bind="participants.${i}.agentId" value="${esc(p.agentId || '')}" style="width:80px"></td><td><input data-bind="participants.${i}.name" value="${esc(p.name)}"></td>
        <td><select data-bind="participants.${i}.teamId">${teamOpts.map(([v, l]) => `<option value="${esc(v)}" ${p.teamId === v ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></td>
        <td><select data-bind="participants.${i}.role"><option value="adult" ${p.role !== 'child' ? 'selected' : ''}>大人</option><option value="child" ${p.role === 'child' ? 'selected' : ''}>子供</option></select></td>
        <td style="text-align:center"><input type="checkbox" data-bind="participants.${i}.competing" data-type="bool" ${p.competing !== false ? 'checked' : ''}></td>
        <td>${p.role === 'child'
          ? `<select data-bind="participants.${i}.parentId" title="この大人が参戦したときに、いっしょに会場画面に出ます" style="width:120px"><option value="">（ひとりで）</option>${C.participants.filter((x) => x.teamId === p.teamId && x.role !== 'child').map((x) => `<option value="${esc(x.id)}" ${p.parentId === x.id ? 'selected' : ''}>${esc(x.name)}と参戦</option>`).join('')}</select>`
          : `<input data-bind="participants.${i}.title" value="${esc(p.title || '')}" placeholder="役職など" style="width:90px">`}</td>
        <td><input data-bind="participants.${i}.avatar" value="${esc(p.avatar || '')}" style="width:52px" placeholder="🦁"></td>
        <td><input data-bind="participants.${i}.photo" value="${esc(p.photo || '')}" list="dl-image" placeholder="写真（任意）" style="width:110px"></td>
        <td style="white-space:nowrap"><span class="dot ${on ? 'on' : ''}"></span> ${lg ? `${Z.clock(lg.firstAt)}${lg.avatar ? ' ' + esc(lg.avatar) : ''}` : '<span class="muted">未</span>'}</td>
        <td style="white-space:nowrap"><button class="btn xs" data-pa="entryFx" data-pid="${esc(p.id)}" title="会場画面にこの人の参戦演出を流す（ログイン記録は変わりません）">▶ 参戦</button> <button class="btn xs" data-qr="${esc(p.id)}">QR</button> <button class="btn xs" data-pa="clearLogin" data-pid="${esc(p.id)}" title="参戦演出をやり直せるようにログイン記録を消す">ログイン記録消去</button>
          <button class="btn xs" data-pa="regenToken" data-pid="${esc(p.id)}" title="QRを無効化して再発行">QR再発行</button> <button class="btn xs red" data-op="del" data-path="participants" data-i="${i}">✕</button></td></tr>`;
    }).join('');
    return `<h1>参加者・チーム <small>名簿はスプレッドシートから貼り付けで一括登録できます</small></h1>
      <div class="box"><h2>チーム（部隊）</h2><table class="t"><tr><th>チーム名</th><th>紋章（ロゴ）</th><th>部隊コード</th><th>事業部</th><th>色</th><th>回答代表者</th><th>人数</th><th></th></tr>${teams}</table>
        <div class="row" style="margin-top:8px"><button class="btn sm" data-op="add" data-path="teams" data-tpl="team">＋ チーム追加</button>
        <span class="muted" style="font-size:12px">チーム戦の操作：${C.meta.teamSubmit === 'leader' ? '回答代表者のスマホだけ（代表者なしのチームは全員）' : 'チームの誰でも'}（設定タブで変更）</span></div></div>
      <div class="box"><div class="row" style="margin-bottom:8px"><h2 class="grow" style="margin:0">参加者（${C.participants.length}人）</h2>
        <button class="btn sm" data-op="add" data-path="participants" data-tpl="participant">＋ 参加者追加</button><button class="btn sm blue" data-roster>📋 名簿インポート</button><label class="btn sm blue" title="名前と写真が入った名簿ファイル（.json）、または本番データ一式（.zip）を読み込みます">🖼 名簿ファイル（写真つき .json / 一式 .zip）<input type="file" id="rosterPackIn" accept="application/json,.json,.zip,application/zip" hidden></label><button class="btn sm primary" data-print>🪪 パスポート（QR）を印刷</button></div>
        <div class="scroll" style="max-height:none"><table class="t"><tr><th>ID</th><th>名前</th><th>チーム</th><th>区分</th><th>競技対象</th><th>役職</th><th>アバター</th><th>写真</th><th>ログイン</th><th></th></tr>${people}</table></div>
        <p class="muted" style="font-size:12px">・「競技対象」を外すとランキング・チーム平均の対象外（乳児など）。子供はジュニアランキングで別枠表彰。<br>・参加用URL：<span class="mono">${esc(INFO.joinUrl || '')}</span>（会場画面のQRと同じ）。パスポートのQRは本人専用のログインURLです。${INFO.tunnel ? '<br><b style="color:#ffd84a">⚠ インターネット公開中は起動のたびにURLが変わります。パスポートは印刷せず、会場画面のQRから参加してもらってください。</b>' : ''}</p></div>`;
  }

  document.addEventListener('click', async (e) => {
    const q = e.target.closest('[data-qr]');
    if (q) {
      const p = person(q.dataset.qr);
      const url = `${INFO.base}/play?t=${p.token}`;
      modal(`<div style="text-align:center"><h2>${esc(p.name)} 専用ログインQR</h2><img src="/api/qr.svg?text=${encodeURIComponent(url)}" style="width:320px;background:#fff;padding:10px;border-radius:10px"><p class="mono" style="font-size:11px;word-break:break-all">${esc(url)}</p><button class="btn" data-close>閉じる</button></div>`);
      return;
    }
    const pa = e.target.closest('[data-pa]');
    if (pa) {
      if (pa.dataset.pa === 'regenToken' && !confirm('このQRを無効化して再発行しますか？（印刷済みパスポートのQRは使えなくなります）')) return;
      await act(pa.dataset.pa, { pid: pa.dataset.pid });
      Z.toast('完了しました', 'ok');
      return;
    }
    if (e.target.closest('[data-roster]')) {
      modal(`<h2>名簿インポート</h2><p class="muted" style="font-size:12px;line-height:1.7">Googleスプレッドシートのセル範囲をコピーしてそのまま貼り付けてください。<br>
        <b>行形式</b>：チーム, 氏名, 役割（「子供」を含むと子供扱い・「司会」は役職に反映）, 競技参加（「ー」は対象外）＝「チーム構成」シートの形式<br>
        <b>列形式</b>：1行目がチーム名、その下に氏名＝「企画まとめ（本番）」シートのチーム欄の形式<br>
        <b>事業部</b>（行形式のみ・任意）：5列目に CR／Alliance（アライアンス）／HR を書くと、そのチームの事業部になります（①②の問題が事業部別に出ます）</p>
        <textarea id="ro-text" rows="12" style="width:100%"></textarea>
        <div class="row" style="margin-top:10px"><select id="ro-layout"><option value="rows">行形式</option><option value="columns">列形式</option></select>
          <select id="ro-mode"><option value="replace">参加者とチームを置き換え</option><option value="append">追加</option></select><span class="grow"></span>
          <button class="btn" data-close>キャンセル</button><button class="btn primary" id="ro-go">取り込む</button></div>`);
      $('#ro-go').onclick = async () => {
        if ($('#ro-mode').value === 'replace' && !confirm('現在の参加者を置き換えます。よろしいですか？')) return;
        const r = await act('importRoster', { text: $('#ro-text').value, layout: $('#ro-layout').value, mode: $('#ro-mode').value });
        if (r.ok) { closeModal(); Z.toast(`${r.count}人を登録しました`, 'ok'); }
      };
      return;
    }
    if (e.target.closest('[data-print]')) printPassports();
  });

  function printPassports() {
    const w = window.open('', '_blank');
    const cards = C.participants.map((p) => {
      const t = team(p.teamId) || {};
      const url = `${INFO.base}/play?t=${p.token}`;
      return `<div class="pp"><div class="hd">LIVANT AGENT PASSPORT</div><div class="bd"><div><div class="nm">${esc(p.name)}</div><div class="mt">ID ${esc(p.agentId || '')}<br>${esc(t.unit || '')} ／ ${esc(t.name || '')}${p.role === 'child' ? '<br>JUNIOR AGENT' : ''}</div><div class="hint">QRを読み取ってログイン</div></div>
        <img src="/api/qr.svg?text=${encodeURIComponent(url)}"></div><div class="ft" style="background:${esc(t.color || '#c9a45c')}"></div></div>`;
    }).join('');
    w.document.write(`<!DOCTYPE html><html lang="ja"><head><meta charset="utf-8"><title>LIVANT パスポート</title><style>
      body{font-family:"Hiragino Kaku Gothic ProN","Noto Sans JP",sans-serif;margin:10mm;}
      .wrap{display:grid;grid-template-columns:1fr 1fr;gap:6mm;}
      .pp{border:1.5px solid #0a1322;border-radius:4mm;overflow:hidden;break-inside:avoid;}
      .hd{background:#0a1322;color:#c9a45c;font-weight:900;letter-spacing:.25em;font-size:10pt;padding:2.5mm 4mm;}
      .bd{display:flex;justify-content:space-between;align-items:center;padding:3mm 4mm;gap:4mm;}
      .nm{font-size:18pt;font-weight:900;} .mt{font-family:monospace;font-size:9pt;color:#444;margin-top:1mm;line-height:1.5;} .hint{font-size:8pt;color:#888;margin-top:2mm;}
      img{width:32mm;height:32mm;} .ft{height:2mm;} @media print{button{display:none}}
      </style></head><body><button onclick="print()" style="font-size:16px;padding:8px 16px;margin-bottom:10px">印刷する</button><div class="wrap">${cards}</div></body></html>`);
    w.document.close();
  }

  // =========================================================
  // COIN・配点
  // =========================================================
  function coinHTML() {
    if (!A) return '<p>読み込み中…</p>';
    const sc = A.scores;
    const rankTable = (list, kind) => `<table class="t"><tr><th>順位</th><th>${kind === 'team' ? 'チーム' : '名前'}</th><th>${kind === 'team' ? 'スコア' : 'COIN'}</th>${kind === 'team' ? '<th>内訳</th>' : '<th>WANTED</th>'}</tr>
      ${list.map((r) => kind === 'team'
        ? `<tr><td class="mono">${r.rank}</td><td>${esc((team(r.tid) || {}).name || r.tid)}</td><td class="mono"><b>${r.score}</b></td><td class="muted" style="font-size:11px">個人計 ${r.sum} ÷ ${r.members}人${r.teamOnly ? ` ＋ チーム ${r.teamOnly}` : ''}</td></tr>`
        : `<tr><td class="mono">${r.rank}</td><td>${esc((person(r.pid) || {}).name || r.pid)}</td><td class="mono"><b>${r.coins}</b></td><td class="muted">${esc(Z.fmtBounty(r.coins, C.meta.wantedRate, C.meta.wantedUnit))}</td></tr>`).join('')}</table>`;
    const ledger = A.live.ledger.slice().reverse().slice(0, 300).map((e) => {
      const name = e.kind === 't' ? `【チーム】${(team(e.target) || {}).name || e.target}` : (person(e.target) || {}).name || e.target;
      return `<tr class="${e.undone ? 'done' : ''}"><td class="mono">${new Date(e.at).toLocaleTimeString('ja-JP')}</td><td>${esc(name)}</td><td class="mono" style="color:${e.amount < 0 ? 'var(--danger)' : 'var(--gold)'}">${e.amount > 0 ? '+' : ''}${e.amount}</td>
        <td>${esc(e.reason)}</td><td>${e.by === 'admin' ? '<span class="tag gold">手動</span>' : '<span class="tag">自動</span>'}</td>
        <td>${e.undone ? `<button class="btn xs" data-lg="${esc(e.id)}" data-u="0">復活</button>` : `<button class="btn xs red" data-lg="${esc(e.id)}" data-u="1">取消</button>`}</td></tr>`;
    }).join('');
    const games = C.games.map((g) => {
      const st = A.live.gamesStatus[g.id];
      return `<tr><td>${esc(g.code)} ${esc(g.title)}</td><td>${g.scope === 'team' ? 'チーム' : '個人'}</td><td>${st ? (st.finishedAt ? '<span class="tag ok">終了</span>' : '<span class="tag blue">進行中</span>') : '<span class="tag">未実施</span>'}</td>
        <td><button class="btn xs" data-gr="rescore" data-g="${esc(g.id)}">再採点</button> <button class="btn xs red" data-gr="resetGame" data-g="${esc(g.id)}">やり直し</button></td></tr>`;
    }).join('');
    return `<h1>COIN・配点管理 <small>COINはキー付き台帳で管理（同じ問題の二重加算なし）</small></h1>
      <div class="grid g3"><div class="box"><h2>個人ランキング（大人）</h2><div class="scroll">${rankTable(sc.individual)}</div></div>
        <div class="box"><h2>ジュニア（子供）</h2><div class="scroll">${rankTable(sc.junior)}</div></div>
        <div class="box"><h2>チームランキング</h2>${rankTable(sc.teams, 'team')}
          <div class="grid" style="margin-top:12px">${F('チーム順位の計算', 'meta.teamScoreMode', 'select', { options: [['average', 'メンバー個人COINの平均（人数差を吸収）'], ['sum', 'メンバー個人COINの合計']] })}
          ${F('子供もチーム平均に含める', 'meta.includeChildrenInTeam', 'check', { help: 'OFF＝チームの点は大人の平均' })}${F('子供も個人戦に参加', 'meta.childrenIndividual', 'check', { help: 'OFF＝子供はチーム戦のポイントだけ' })}${F('子供もスマホを使う', 'meta.childrenPhones', 'check', { help: 'OFF＝子供はログインしない（スマホの名前一覧に出さない・ログイン人数に数えない）' })}
          ${F('WANTED換算（1 COIN あたり）', 'meta.wantedRate', 'number', { help: '1＝ポイントそのまま（例：236 COIN）' })}${F('WANTED単位', 'meta.wantedUnit')}</div></div></div>
      <div class="grid g2">${coinBox('手動調整')}
        <div class="box"><h2>ゲーム別</h2><table class="t"><tr><th>ゲーム</th><th>形式</th><th>状態</th><th></th></tr>${games}</table>
          <div class="row" style="margin-top:10px"><a class="btn" href="/api/export/results.csv?key=${encodeURIComponent(pw)}">📄 結果CSVをダウンロード</a><a class="btn" href="/api/export/backup.json?key=${encodeURIComponent(pw)}">💾 全データバックアップ</a></div></div></div>
      <div class="box"><h2>COIN 履歴（最新300件）</h2><div class="scroll"><table class="t"><tr><th>時刻</th><th>対象</th><th>増減</th><th>理由</th><th>種別</th><th></th></tr>${ledger || '<tr><td colspan="6" class="muted">まだありません</td></tr>'}</table></div></div>`;
  }
  document.addEventListener('click', async (e) => {
    const lg = e.target.closest('[data-lg]');
    if (lg) { await act('ledgerToggle', { id: lg.dataset.lg, undone: lg.dataset.u === '1' }); return; }
    const gr = e.target.closest('[data-gr]');
    if (gr) {
      const msg = gr.dataset.gr === 'rescore' ? 'このゲームのCOINを現在の正解設定で再計算しますか？' : 'このゲームの回答とCOINをすべて取り消しますか？';
      if (confirm(msg)) await act(gr.dataset.gr, { gameId: gr.dataset.g });
    }
  });

  // =========================================================
  // 任務・通知
  // =========================================================
  function missionsHTML() {
    const done = A ? A.live.missionsDone : {};
    const ms = C.missions.map((m, i) => {
      const isOpen = open.has(m.id);
      const targets = m.assignees && m.assignees.length ? m.assignees.map((id) => (person(id) || {}).name).join('、') : '全員';
      return `<div class="ed-item"><div class="ed-head" data-toggle="${esc(m.id)}"><span class="tt">${esc(m.title)}</span><span class="tag gold">+${m.coin} COIN</span><span class="muted" style="font-size:12px">対象：${esc(targets)}</span>${opBtns('missions', i)}</div>
        ${isOpen ? `<div class="ed-body"><div class="grid g4">${F('タイトル', `missions.${i}.title`, 'text', { cls: 'span2' })}${F('COIN', `missions.${i}.coin`, 'number')}<div></div>
          ${F('内容（本人のスマホに表示）', `missions.${i}.description`, 'textarea', { cls: 'span-all', rows: 2 })}
          ${F('対象者（未選択＝全員）', `missions.${i}.assignees`, 'ids', { options: C.participants.map((p) => [p.id, p.name]), cls: 'span-all' })}</div></div>` : ''}</div>`;
    }).join('');
    const grid = `<table class="t"><tr><th>参加者</th>${C.missions.map((m) => `<th>${esc(m.title)}</th>`).join('')}</tr>
      ${C.participants.map((p) => `<tr><td>${esc(p.name)}</td>${C.missions.map((m) => {
        const target = !m.assignees || !m.assignees.length || m.assignees.includes(p.id);
        if (!target) return '<td class="muted">-</td>';
        const d = done[m.id] && done[m.id][p.id];
        return `<td><button class="btn xs ${d ? 'green' : ''}" data-mission="${esc(m.id)}" data-pid="${esc(p.id)}" data-done="${d ? 0 : 1}">${d ? '✓ 達成' : '未達成'}</button></td>`;
      }).join('')}</tr>`).join('')}</table>`;
    const notes = A ? A.live.notifications.slice().reverse().map((n) => `<tr><td class="mono">${Z.clock(n.at)}</td><td>${esc(n.to === 'all' ? '全員' : n.to.startsWith('team:') ? (team(n.to.slice(5)) || {}).name : (person(n.to.slice(2)) || {}).name || n.to)}</td><td>${esc(n.text)}</td><td>${n.onScreen ? '<span class="tag gold">会場</span>' : ''}</td></tr>`).join('') : '';
    return `<h1>任務・通知 <small>個人ミッション（秘密任務）と参加者への通知</small></h1>
      <div class="box"><div class="row" style="margin-bottom:10px"><h2 class="grow" style="margin:0">個人ミッション</h2><button class="btn sm" data-op="add" data-path="missions" data-tpl="mission">＋ ミッション追加</button></div><div class="ed-list">${ms || '<p class="muted">なし</p>'}</div></div>
      <div class="box"><h2>達成チェック（クリックで COIN 付与／取消）</h2><div class="scroll">${C.missions.length ? grid : '<p class="muted">ミッションがありません</p>'}</div></div>
      <div class="grid g2"><div>${notifyBox()}</div>
        <div class="box"><h2>送信履歴</h2><div class="scroll"><table class="t">${notes}</table></div></div></div>`;
  }
  document.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-mission]');
    if (b) await act('mission', { missionId: b.dataset.mission, pid: b.dataset.pid, done: b.dataset.done === '1' });
  });

  // =========================================================
  // キャラ・証拠・モンスター
  // =========================================================
  function storyHTML() {
    const unlocked = A ? A.live.evidenceUnlocked : [];
    const chars = C.characters.map((c, i) => `<tr><td style="font-size:22px;text-align:center">${c.image ? `<img src="${esc(mediaSrc(c.image))}" style="width:36px;height:36px;border-radius:50%;object-fit:cover">` : esc(c.emoji || '')}</td>
      <td><input data-bind="characters.${i}.id" value="${esc(c.id)}" style="width:90px"></td><td><input data-bind="characters.${i}.name" value="${esc(c.name)}"></td><td><input data-bind="characters.${i}.role" value="${esc(c.role || '')}"></td>
      <td><input data-bind="characters.${i}.emoji" value="${esc(c.emoji || '')}" style="width:50px"></td><td><input type="color" data-bind="characters.${i}.color" value="${esc(c.color || '#ffffff')}"></td>
      <td><input data-bind="characters.${i}.image" value="${esc(c.image || '')}" list="dl-image" placeholder="画像（任意）"></td><td><input data-bind="characters.${i}.description" value="${esc(c.description || '')}"></td><td>${opBtns('characters', i)}</td></tr>`).join('');
    const ev = C.evidence.map((x, i) => `<tr><td><input data-bind="evidence.${i}.id" value="${esc(x.id)}" style="width:64px"></td><td><input data-bind="evidence.${i}.title" value="${esc(x.title)}"></td>
      <td><textarea data-bind="evidence.${i}.detail" rows="2">${esc(x.detail || '')}</textarea></td><td><input data-bind="evidence.${i}.source" value="${esc(x.source || '')}"></td>
      <td><textarea data-bind="evidence.${i}.conclusion" rows="2">${esc(x.conclusion || '')}</textarea></td><td><input data-bind="evidence.${i}.image" value="${esc(x.image || '')}" list="dl-image" style="width:110px"></td>
      <td><button class="btn xs ${unlocked.includes(x.id) ? 'green' : ''}" data-ev="${esc(x.id)}">${unlocked.includes(x.id) ? '公開中' : '未公開'}</button></td><td>${opBtns('evidence', i)}</td></tr>`).join('');
    const mons = C.monsters.map((m, i) => `<tr><td style="width:56px;height:56px">${Z.monsterSVG({ ...m, imageUrl: m.image ? mediaSrc(m.image) : '' })}</td>
      <td><input data-bind="monsters.${i}.id" value="${esc(m.id)}" style="width:90px"></td><td><input data-bind="monsters.${i}.name" value="${esc(m.name)}"></td><td><input data-bind="monsters.${i}.type" value="${esc(m.type || '')}" style="width:70px"></td>
      <td><input type="color" data-bind="monsters.${i}.color" value="${esc(m.color || '#cccccc')}"></td><td><input data-bind="monsters.${i}.colorName" value="${esc(m.colorName || '')}" style="width:70px"></td>
      <td><input type="number" data-bind="monsters.${i}.stage" data-type="number" value="${m.stage || 0}" style="width:50px"></td><td><input data-bind="monsters.${i}.ability" value="${esc(m.ability || '')}"></td>
      <td><input data-bind="monsters.${i}.image" value="${esc(m.image || '')}" list="dl-image" placeholder="画像（任意）" style="width:110px"></td><td>${opBtns('monsters', i)}</td></tr>`).join('');
    return `<h1>キャラクター・証拠・モンスター</h1>
      <div class="box"><div class="row" style="margin-bottom:8px"><h2 class="grow" style="margin:0">キャラクター（案内AI・容疑者）</h2><button class="btn sm" data-op="add" data-path="characters" data-tpl="character">＋ 追加</button></div>
        <table class="t"><tr><th></th><th>ID</th><th>名前</th><th>役割</th><th>絵文字</th><th>色</th><th>画像</th><th>説明</th><th></th></tr>${chars}</table></div>
      <div class="box"><div class="row" style="margin-bottom:8px"><h2 class="grow" style="margin:0">証拠ファイル（伏線）</h2><button class="btn sm" data-op="add" data-path="evidence" data-tpl="evidence">＋ 追加</button></div>
        <table class="t"><tr><th>ID</th><th>タイトル</th><th>内容</th><th>登場場所</th><th>最終推理で分かること</th><th>画像</th><th>本番</th><th></th></tr>${ev}</table></div>
      <div class="box"><div class="row" style="margin-bottom:8px"><h2 class="grow" style="margin:0">モンスター（画像未設定は自動イラスト）</h2><button class="btn sm" data-op="add" data-path="monsters" data-tpl="monster">＋ 追加</button></div>
        <table class="t"><tr><th></th><th>ID</th><th>名前</th><th>タイプ</th><th>色</th><th>色の名前</th><th>進化段階</th><th>能力</th><th>画像</th><th></th></tr>${mons}</table>
        <p class="muted" style="font-size:12px">進化段階：0＝進化なし、1〜3＝進化系統（ゲーム管理の「相棒の進化」で系統を指定）</p></div>`;
  }

  // =========================================================
  // 映像・画像・音声（メディアライブラリ）
  // =========================================================
  const KIND_EXT = { video: ['.mp4', '.webm', '.mov', '.m4v'], audio: ['.mp3', '.wav', '.m4a', '.ogg', '.aac'], image: ['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg'] };
  const KIND_LABEL = { video: '動画', audio: '音声', image: '画像' };
  const KIND_ACCEPT = { video: 'video/*,.mp4,.webm,.mov,.m4v', audio: 'audio/*,.mp3,.wav,.m4a,.ogg,.aac', image: 'image/*,.png,.jpg,.jpeg,.gif,.webp,.svg' };
  const extOf = (f) => { const m = /\.[^.]+$/.exec(String(f || '')); return m ? m[0].toLowerCase() : ''; };
  const kindOfFile = (f) => Object.keys(KIND_EXT).find((k) => KIND_EXT[k].includes(extOf(f))) || '';
  const safeFileName = (n) => String(n || '').split(/[\\/]/).pop().replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').trim().replace(/^\.+/, '');
  const fmtSize = (b) => (b == null ? '-' : b >= 1024 ** 3 ? (b / 1024 ** 3).toFixed(2) + ' GB' : b >= 1024 ** 2 ? (b / 1024 ** 2).toFixed(1) + ' MB' : Math.max(1, Math.round(b / 1024)) + ' KB');
  let STORAGE = null;
  let mediaFilter = 'all';
  let picker = null; // { input, kind }

  // 企画データの中でどこに使われているか（ファイル名 → 使用箇所）
  function usageMap() {
    const map = new Map();
    const add = (f, label) => { if (!f || typeof f !== 'string' || f === 'none') return; if (!map.has(f)) map.set(f, []); const a = map.get(f); if (!a.includes(label)) a.push(label); };
    C.scenes.forEach((s, i) => { add(s.video, `進行${i + 1}「${s.title}」動画`); add(s.bgm, `進行${i + 1}「${s.title}」BGM`); });
    C.games.forEach((g) => {
      add(g.introVideo, `${g.title} ルール説明動画`);
      add(g.startBgm, `${g.title} スタート時のBGM`);
      add(g.bgm, `${g.title} BGM`);
      (g.questions || []).forEach((q, qi) => {
        add(q.image, `${g.title} Q${qi + 1} 画像`);
        add(q.image2, `${g.title} Q${qi + 1} 画像（後）`);
        (q.options || []).forEach((o, oi) => add(o.image, `${g.title} Q${qi + 1} 選択肢${Z.letter(oi)}`));
        if (q.kidCard) add(q.kidCard.image, `${g.title} Q${qi + 1} 子供カード`);
      });
    });
    C.characters.forEach((c) => add(c.image, `キャラ「${c.name}」`));
    C.evidence.forEach((e) => add(e.image, `証拠 ${e.id}`));
    C.monsters.forEach((m) => add(m.image, `モンスター「${m.name}」`));
    C.participants.forEach((p) => add(p.photo, `参加者「${p.name}」`));
    add(C.design.bgImage, '背景画像');
    C.games.forEach((g) => add(g.bgVideo, `${g.title} 背景動画`));
    C.games.forEach((g) => add(g.phoneBgVideo, `${g.title} スマホの背景動画`));
    C.scenes.forEach((s) => add(s.bgVideo, `${s.title} 背景動画`));
    (C.sfx || []).forEach((x) => add(x.file, `効果音「${x.name}」`));
    return map;
  }
  // 企画データ内のファイル名を置き換えて保存（拡張子違いで差し替えたときなど）
  function replaceRefsLocal(from, to) {
    const keys = new Set();
    const walk = (o, top) => {
      if (!o || typeof o !== 'object') return;
      for (const k of Object.keys(o)) {
        if (typeof o[k] === 'string') { if (o[k] === from) { o[k] = to; keys.add(top || k); } } else walk(o[k], top || k);
      }
    };
    walk(C, '');
    keys.forEach((k) => saveKey(k));
    return keys.size;
  }

  // ---- 分割アップロード（8MBずつ。通信が切れても続きから再開） ----
  const CHUNK = 8 * 1024 * 1024;
  const UPLOADS = [];
  let upQueue = Promise.resolve();
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const upId = (name, file) => {
    const src = `${name}|${file.size}|${file.lastModified}`;
    let h = 2166136261;
    for (let i = 0; i < src.length; i++) { h ^= src.charCodeAt(i); h = Math.imul(h, 16777619); }
    return 'u' + (h >>> 0).toString(36) + '_' + file.size.toString(36);
  };
  function uploadsHTML() {
    return UPLOADS.map((u) => `<div class="upl ${u.state === 'error' ? 'err' : ''}"><div class="row"><span class="mono grow" style="font-size:12px">${esc(u.name)}</span>
      <span class="muted" style="font-size:11px">${u.state === 'error' ? esc(u.error) : u.state === 'done' ? '完了' : `${fmtSize(u.sent)} / ${fmtSize(u.size)}${u.note ? ' ・ ' + esc(u.note) : ''}`}</span>
      ${u.state === 'error' ? `<button class="btn xs" data-upretry="${esc(u.key)}">続きから再開</button><button class="btn xs" data-updismiss="${esc(u.key)}">✕</button>` : ''}</div>
      <div class="prog"><i style="width:${u.size ? (u.sent / u.size) * 100 : 0}%"></i></div></div>`).join('');
  }
  function renderUploads() {
    document.querySelectorAll('[data-uploads]').forEach((el) => { el.innerHTML = uploadsHTML(); });
  }
  async function uploadOne(u) {
    const H = { 'x-admin-password': pw };
    const status = async () => { try { return (await (await fetch(`/api/upload/status?id=${u.id}`, { headers: H })).json()).size || 0; } catch (e) { return null; } };
    u.state = 'uploading'; u.error = ''; u.note = '';
    let off = (await status()) || 0;
    if (off > u.file.size) off = 0;
    u.sent = off;
    renderUploads();
    let tries = 0;
    for (;;) {
      const end = Math.min(u.file.size, off + CHUNK);
      let res = null;
      let body = {};
      try {
        res = await fetch(`/api/upload/chunk?id=${u.id}&name=${encodeURIComponent(u.name)}&offset=${off}&total=${u.file.size}`, { method: 'PUT', headers: { ...H, 'Content-Type': 'application/octet-stream' }, body: u.file.slice(off, end) });
        body = await res.json().catch(() => ({}));
      } catch (e) { res = null; }
      if (res && res.ok) {
        tries = 0; off = body.size; u.sent = off; u.note = '';
        renderUploads();
        if (body.done) { if (body.bundle) u.bundle = body.bundle; break; }
        continue;
      }
      if (res && res.status === 409 && typeof body.size === 'number') { off = body.size; u.sent = off; if (body.error === 'busy') await sleep(1000); continue; }
      if (res && [400, 401, 413, 507].includes(res.status)) throw new Error(body.error || `HTTP ${res.status}`);
      tries += 1;
      if (tries > 6) throw new Error('通信が不安定です（続きから再開できます）');
      u.note = `通信エラー・再試行 ${tries}/6`;
      renderUploads();
      await sleep(Math.min(15000, 1000 * 2 ** tries));
      const sz = await status();
      if (sz != null) off = sz;
    }
    u.state = 'done'; u.sent = u.size;
    renderUploads();
    setTimeout(() => { const i = UPLOADS.indexOf(u); if (i >= 0) UPLOADS.splice(i, 1); renderUploads(); }, 2500);
    return u.name;
  }
  function enqueueUpload(file, name) {
    const u = { key: rid('up'), id: upId(name, file), file, name, size: file.size, sent: 0, state: 'waiting', error: '' };
    UPLOADS.push(u);
    renderUploads();
    const p = upQueue.then(() => uploadOne(u));
    upQueue = p.catch((e) => { u.state = 'error'; u.error = e.message; renderUploads(); Z.toast(`${u.name}：${e.message}`, 'error'); });
    const done = p.then((n) => {
      if (u.bundle) bundleDone(u.bundle);
      else Z.toast(`${n} を保存しました`, 'ok');
      return n;
    });
    done.catch(() => {}); // エラーは upQueue 側でトースト表示済み
    return done;
  }
  document.addEventListener('click', (e) => {
    const r = e.target.closest('[data-upretry]');
    if (r) {
      const u = UPLOADS.find((x) => x.key === r.dataset.upretry);
      if (u) { u.state = 'waiting'; const p = upQueue.then(() => uploadOne(u)); upQueue = p.catch((er) => { u.state = 'error'; u.error = er.message; renderUploads(); }); renderUploads(); }
      return;
    }
    const d = e.target.closest('[data-updismiss]');
    if (d) { const i = UPLOADS.findIndex((x) => x.key === d.dataset.updismiss); if (i >= 0) UPLOADS.splice(i, 1); renderUploads(); }
  });

  // 本番データ一式（.zip）：名簿ファイル（写真つき）・BGM・画像・動画をまとめて読み込む
  function bundleOK(file) {
    return confirm(`「${file.name}」を本番データ一式として読み込みます。\n\n・中の BGM・画像・動画を保存します（同じ名前のファイルは置き換え）\n・名簿ファイルが入っていれば、参加者をその名簿（名前・チーム・写真・代表者）に置き換えます\n　（同じチーム・同じ名前の人は QR やログインをそのまま引き継ぎます）\n\nよろしいですか？`);
  }
  function bundleDone(b) {
    const kinds = { audio: 0, image: 0, video: 0 };
    (b.files || []).forEach((f) => { kinds[f.kind] = (kinds[f.kind] || 0) + 1; });
    const parts = [];
    if (b.roster) parts.push(`参加者 ${b.roster.count}人（写真 ${b.roster.photos}枚・代表者 ${b.roster.leaders}チーム）`);
    if (kinds.audio) parts.push(`BGM・音声 ${kinds.audio}`);
    if (kinds.image) parts.push(`画像 ${kinds.image}`);
    if (kinds.video) parts.push(`動画 ${kinds.video}`);
    Z.toast(`本番データを読み込みました：${parts.join('・') || 'なし'}`, 'ok');
    lastBundle = { at: Date.now(), ...b };
    renderTab();
  }
  let lastBundle = null;

  // ファイルを受け取って保存名を決め、アップロード（同名は置き換え確認、forceName で指定名に保存）
  function handleFiles(files, { kind = '', forceName = '' } = {}) {
    const jobs = [];
    for (const file of Array.from(files || [])) {
      if (extOf(file.name) === '.zip' && !forceName) {
        if (!file.size) { Z.toast(`${file.name}：空のファイルです`, 'error'); continue; }
        if (bundleOK(file)) jobs.push(enqueueUpload(file, safeFileName(file.name) || 'bundle.zip'));
        continue;
      }
      const k = kindOfFile(file.name);
      if (!k) { Z.toast(`${file.name}：対応していない形式です`, 'error'); continue; }
      if (kind && k !== kind) { Z.toast(`${file.name}：${KIND_LABEL[kind]}ファイルを選んでください`, 'error'); continue; }
      if (!file.size) { Z.toast(`${file.name}：空のファイルです`, 'error'); continue; }
      let name = safeFileName(file.name);
      if (forceName) {
        const base = forceName.replace(/\.[^.]+$/, '');
        if (extOf(forceName) === extOf(file.name)) name = forceName;
        else {
          name = base + extOf(file.name);
          if (!confirm(`指定のファイル名は「${forceName}」ですが、選んだファイルは ${extOf(file.name)} です。\n「${name}」として保存し、タイムラインなどの指定も「${name}」に変更しますか？`)) continue;
          replaceRefsLocal(forceName, name);
        }
      }
      if (MEDIA.some((m) => m.file === name) && !forceName) {
        if (!confirm(`同じ名前のファイル「${name}」があります。\nOK＝置き換える（使用箇所はそのまま新しいファイルに）\nキャンセル＝別名で保存`)) {
          const b = name.replace(/\.[^.]+$/, '');
          let n = 2;
          while (MEDIA.some((m) => m.file === `${b}-${n}${extOf(name)}`)) n += 1;
          name = `${b}-${n}${extOf(name)}`;
        }
      }
      jobs.push(enqueueUpload(file, name));
    }
    return jobs;
  }

  function storageHTML() {
    const st = STORAGE;
    if (!st) return '';
    const diskUsed = st.total && st.free != null ? st.total - st.free : null;
    const pct = diskUsed != null ? Math.round((diskUsed / st.total) * 100) : null;
    return `<div class="row" style="font-size:12px;gap:16px"><span>📦 保存済み <b>${st.count}</b> ファイル ・ <b>${fmtSize(st.used)}</b></span>
      ${st.free != null ? `<span>空き容量 <b style="color:${st.free < 2 * 1024 ** 3 ? 'var(--danger)' : 'var(--text)'}">${fmtSize(st.free)}</b>${pct != null ? `（ディスク使用 ${pct}%）` : ''}</span>` : ''}
      <span class="muted mono" title="サーバー上の保存先">${esc(st.dir)}</span></div>
      ${pct != null ? `<div class="prog" style="margin-top:6px"><i style="width:${pct}%;background:${pct > 90 ? 'var(--danger)' : 'var(--accent)'}"></i></div>` : ''}`;
  }

  function mediaCard(m, usage, { pick = false } = {}) {
    const src = mediaSrc(m.file);
    const thumb = m.kind === 'image' ? `<img src="${esc(src)}" alt="" loading="lazy">`
      : m.kind === 'video' ? `<video src="${esc(src)}#t=0.5" preload="metadata" muted playsinline></video><span class="mplay">▶</span>`
        : '<span class="maudio">♪</span>';
    const used = usage.get(m.file) || [];
    return `<div class="mcard ${pick ? 'pick' : ''}" ${pick ? `data-pickfile="${esc(m.file)}"` : ''} title="${esc(m.file)}">
      <div class="mthumb">${thumb}</div>
      <div class="mname">${esc(m.file)}</div>
      <div class="msub"><span class="tag">${KIND_LABEL[m.kind] || m.kind}</span> ${fmtSize(m.size)}${used.length ? ` ・ <span class="gold" title="${esc(used.join('\n'))}">使用 ${used.length}</span>` : ' ・ <span class="muted">未使用</span>'}</div>
      ${pick ? '' : `<div class="row" style="gap:4px;margin-top:6px"><a class="btn xs" href="${esc(src)}" target="_blank">開く</a><button class="btn xs" data-mrename="${esc(m.file)}">名前変更</button><button class="btn xs red" data-delmedia="${esc(m.file)}">削除</button></div>`}
    </div>`;
  }

  // タイムライン・ゲーム・キャラなどで指定中のファイル（未配置のチェックに使う）
  function requiredFiles() {
    const required = [];
    C.scenes.forEach((s) => { if (s.video) required.push({ file: s.video, where: s.title, kind: 'video' }); if (s.bgm && s.bgm !== 'none') required.push({ file: s.bgm, where: s.title, kind: 'audio' }); });
    C.games.forEach((g) => { if (g.introVideo) required.push({ file: g.introVideo, where: g.title + '（ルール説明）', kind: 'video' }); });
    C.games.forEach((g) => { if (g.startBgm && g.startBgm !== 'none') required.push({ file: g.startBgm, where: g.title + '（スタート時のBGM）', kind: 'audio' }); });
    C.characters.forEach((c) => { if (c.image) required.push({ file: c.image, where: `キャラ「${c.name}」の画像`, kind: 'image' }); });
    const soundLabel = (k) => (SOUND_KEYS.find((x) => x[0] === k) || [k, k])[1];
    if (C.design.bgImage) required.push({ file: C.design.bgImage, where: '背景（全体）', kind: 'image' });
    C.scenes.forEach((s) => { if (s.bgImage) required.push({ file: s.bgImage, where: s.title + '（背景）', kind: 'image' }); });
    C.games.forEach((g) => { if (g.bgImage) required.push({ file: g.bgImage, where: g.title + '（背景）', kind: 'image' }); });
    C.games.forEach((g) => { if (g.bgVideo) required.push({ file: g.bgVideo, where: g.title + '（背景動画）', kind: 'video' }); });
    C.games.forEach((g) => { if (g.phoneBgVideo) required.push({ file: g.phoneBgVideo, where: g.title + '（スマホの背景動画）', kind: 'video' }); });
    C.scenes.forEach((s) => { if (s.bgVideo) required.push({ file: s.bgVideo, where: s.title + '（背景動画）', kind: 'video' }); });
    Object.entries(C.design.sounds || {}).forEach(([k, f]) => { if (f) required.push({ file: f, where: '効果音：' + soundLabel(k), kind: 'audio' }); });
    C.games.forEach((g) => Object.entries(g.sounds || {}).forEach(([k, f]) => { if (f) required.push({ file: f, where: `${g.title} 効果音：${soundLabel(k)}`, kind: 'audio' }); }));
    return required.filter((r) => !/^(https?:)?\//.test(r.file));
  }
  function mediaHTML() {
    const usage = usageMap();
    const required = requiredFiles();
    const have = new Set(MEDIA.map((m) => m.file));
    const missing = required.filter((r) => !have.has(r.file)).length;
    const req = required.map((r) => `<tr><td>${KIND_LABEL[r.kind]}</td><td class="mono">${esc(r.file)}</td><td>${esc(r.where)}</td>
      <td>${have.has(r.file) ? '<span class="tag ok">配置済み</span>' : `<span class="tag ng">未配置</span> <label class="btn xs blue">この名前で保存<input type="file" hidden accept="${KIND_ACCEPT[r.kind]}" data-upfor="${esc(r.file)}"></label>`}</td></tr>`).join('');
    const list = MEDIA.filter((m) => mediaFilter === 'all' || m.kind === mediaFilter);
    const counts = { all: MEDIA.length, video: 0, image: 0, audio: 0 };
    MEDIA.forEach((m) => { counts[m.kind] = (counts[m.kind] || 0) + 1; });
    const sfx = (C.sfx || []).map((x, i) => `<tr><td><input data-bind="sfx.${i}.name" value="${esc(x.name)}"></td><td><input data-bind="sfx.${i}.file" value="${esc(x.file)}" list="dl-audio"></td><td>${opBtns('sfx', i, { dup: false })}</td></tr>`).join('');
    return `<h1>映像・画像・音声 <small>ストーリー動画・ゲーム画像・BGM をサーバーに保管（同じ名前で保存すると差し替え）</small></h1>
      <div class="box"><div class="media-drop" id="drop">ここに動画・画像・音声ファイルをドラッグ＆ドロップ<br><small>（またはクリックして選択 ・ 動画 mp4 / webm / mov、画像 png / jpg / webp / svg、音声 mp3 / wav / m4a）<br>📦 本番データ一式（.zip）もここに入れると、中の名簿・写真・BGM・画像をまとめて読み込みます<br>大きな動画も 8MB ずつ送信し、途中で切れても続きから再開します</small><input type="file" id="fileIn" multiple hidden></div>
        <div data-uploads style="margin-top:8px">${uploadsHTML()}</div><div style="margin-top:10px" id="storageInfo">${storageHTML()}</div></div>
      <div class="box"><div class="row" style="margin-bottom:10px"><h2 class="grow" style="margin:0">ライブラリ</h2>
        ${['all', 'video', 'image', 'audio'].map((k) => `<button class="btn sm ${mediaFilter === k ? 'on' : ''}" data-mfilter="${k}">${k === 'all' ? 'すべて' : KIND_LABEL[k]}（${counts[k] || 0}）</button>`).join('')}</div>
        <div class="mgrid">${list.map((m) => mediaCard(m, usage)).join('') || '<p class="muted">まだファイルがありません。上の枠にドラッグ＆ドロップしてください。</p>'}</div></div>
      <div class="grid g2"><div class="box"><h2>必要なファイル（タイムライン・ゲームで指定中）${missing ? ` <span class="tag ng">未配置 ${missing}</span>` : ' <span class="tag ok">すべて配置済み</span>'}</h2>
          <div class="scroll"><table class="t"><tr><th>種類</th><th>ファイル名</th><th>使用場所</th><th>状態</th></tr>${req}</table></div>
          <p class="muted" style="font-size:12px">「この名前で保存」を押すと、選んだファイルを指定のファイル名で保存します（元のファイル名は何でもOK）。</p></div>
        <div class="box"><h2>効果音ライブラリ（本番進行タブの効果音パッドに追加）</h2><table class="t"><tr><th>ボタン名</th><th>ファイル</th><th></th></tr>${sfx}</table><button class="btn sm" style="margin-top:8px" data-op="add" data-path="sfx" data-tpl="sfx">＋ 追加</button>
          <p class="muted" style="font-size:12px">音源がなくても、スタート・正解・ファンファーレなどの基本効果音は内蔵シンセで鳴ります。</p></div></div>`;
  }
  document.addEventListener('click', async (e) => {
    if (e.target.closest('#drop')) { $('#fileIn').click(); return; }
    const f = e.target.closest('[data-mfilter]');
    if (f) { mediaFilter = f.dataset.mfilter; renderTab(); return; }
    const d = e.target.closest('[data-delmedia]');
    if (d) {
      const used = usageMap().get(d.dataset.delmedia) || [];
      if (!confirm(`${d.dataset.delmedia} を削除しますか？${used.length ? `\n\n⚠ 次の場所で使われています：\n・${used.join('\n・')}` : ''}`)) return;
      await fetch('/api/media?name=' + encodeURIComponent(d.dataset.delmedia), { method: 'DELETE', headers: { 'x-admin-password': pw } });
      Z.toast('削除しました', 'ok');
      return;
    }
    const rn = e.target.closest('[data-mrename]');
    if (rn) {
      const from = rn.dataset.mrename;
      const input = prompt(`新しいファイル名（拡張子 ${extOf(from)} はそのまま）`, from.replace(/\.[^.]+$/, ''));
      if (input == null) return;
      const to = safeFileName(input.replace(/\.[^.]+$/, '') + extOf(from));
      if (!to || to === from) return;
      for (const k of Object.keys(saveTimers)) { clearTimeout(saveTimers[k]); await act('saveContent', { key: k, value: C[k] }, { quiet: true }); delete saveTimers[k]; }
      const res = await fetch('/api/media/rename', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-admin-password': pw }, body: JSON.stringify({ from, to }) });
      const body = await res.json().catch(() => ({}));
      if (res.ok) Z.toast(`「${to}」に変更しました${body.refs ? `（使用箇所 ${body.refs} か所も更新）` : ''}`, 'ok');
      else Z.toast(body.error || '変更できませんでした', 'error');
    }
  });
  document.addEventListener('change', (e) => {
    const el = e.target;
    if (el.id === 'fileIn') { handleFiles(el.files); el.value = ''; }
    if (el.dataset && el.dataset.upfor) { handleFiles(el.files, { forceName: el.dataset.upfor }); el.value = ''; }
  });
  document.addEventListener('dragover', (e) => { const d = e.target.closest('#drop,#pk-drop'); if (d) { e.preventDefault(); d.classList.add('over'); } });
  document.addEventListener('dragleave', (e) => { const d = e.target.closest('#drop,#pk-drop'); if (d) d.classList.remove('over'); });
  document.addEventListener('drop', (e) => {
    const d = e.target.closest('#drop,#pk-drop');
    if (!d) return;
    e.preventDefault();
    d.classList.remove('over');
    if (d.id === 'drop') handleFiles(e.dataTransfer.files);
    else pickerUpload(e.dataTransfer.files);
  });

  // ---- 画像・動画・音声の入力欄に「選ぶ」ボタンを付ける（ライブラリから選択・その場でアップロード） ----
  function enhanceMediaInputs(root = $('#panel')) {
    root.querySelectorAll('input[list^="dl-"]:not([data-mf])').forEach((input) => {
      input.dataset.mf = '1';
      const kind = input.getAttribute('list').slice(3);
      const wrap = document.createElement('span');
      wrap.className = 'media-field';
      input.parentNode.insertBefore(wrap, input);
      wrap.appendChild(input);
      if (kind === 'image') {
        const th = document.createElement('span');
        th.className = 'mf-thumb';
        const upd = () => { const v = input.value.trim(); th.style.backgroundImage = v && kindOfFile(v) === 'image' ? `url("${mediaSrc(v)}")` : ''; th.classList.toggle('empty', !v); };
        upd();
        input.addEventListener('input', upd);
        wrap.insertBefore(th, input);
      }
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'btn xs';
      b.textContent = '選ぶ';
      b.title = `${KIND_LABEL[kind] || ''}をライブラリから選ぶ・アップロード`;
      b.addEventListener('click', (ev) => { ev.preventDefault(); ev.stopPropagation(); openPicker(input, kind); });
      wrap.appendChild(b);
    });
  }

  function pickerHTML() {
    const { kind, input } = picker;
    const q = (picker.q || '').toLowerCase();
    const usage = usageMap();
    const list = MEDIA.filter((m) => m.kind === kind && (!q || m.file.toLowerCase().includes(q)));
    return `<div class="row" style="margin-bottom:10px"><h2 class="grow" style="margin:0">${KIND_LABEL[kind] || ''}を選ぶ <small class="muted" style="font-weight:400;font-size:12px">現在：${esc(input.value || '（なし）')}</small></h2>
        <input id="pk-q" placeholder="ファイル名で検索" value="${esc(picker.q || '')}" style="width:180px"><button class="btn" data-close>閉じる</button></div>
      <div class="media-drop" id="pk-drop" style="padding:14px">ここにドラッグ＆ドロップ、または <label class="btn sm primary">⬆ アップロードして使う<input type="file" hidden accept="${KIND_ACCEPT[kind] || ''}" id="pk-file"></label>
        <button class="btn sm" data-pickfile="">${/^scenes\.\d+\.bgm$/.test(input.dataset.bind || '') ? '空欄（前のBGMを継続）' : '使わない（空欄にする）'}</button>
        ${/^scenes\.\d+\.bgm$/.test(input.dataset.bind || '') ? '<button class="btn sm" data-pickfile="none">BGMを止める（none）</button>' : ''}</div>
      <div data-uploads style="margin:8px 0">${uploadsHTML()}</div>
      <div class="mgrid" id="pk-grid">${list.map((m) => mediaCard(m, usage, { pick: true })).join('') || `<p class="muted">${KIND_LABEL[kind] || ''}ファイルがまだありません。上からアップロードしてください。</p>`}</div>`;
  }
  function openPicker(input, kind) {
    picker = { input, kind, q: '' };
    modal(pickerHTML());
    $('#modal .mbox').classList.add('wide');
  }
  function refreshPicker() {
    if (!picker || $('#modal').classList.contains('hidden')) { picker = null; return; }
    const box = $('#modal .mbox');
    const focusQ = document.activeElement && document.activeElement.id === 'pk-q';
    box.innerHTML = pickerHTML();
    if (focusQ) { const qi = $('#pk-q'); qi.focus(); qi.setSelectionRange(qi.value.length, qi.value.length); }
  }
  function choosePicked(file) {
    if (!picker) return;
    const { input } = picker;
    input.value = file;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
    picker = null;
    closeModal();
    if (!input.dataset.rerender) setTimeout(() => { if (!isEditing()) renderTab(); }, 600);
  }
  async function pickerUpload(files) {
    if (!picker) return;
    const p = picker;
    const jobs = handleFiles(files, { kind: p.kind });
    if (!jobs.length) return;
    try {
      const name = await jobs[0];
      if (picker === p) choosePicked(name);
    } catch (e) { /* エラーはトースト済み */ }
  }
  document.addEventListener('click', (e) => {
    const pf = e.target.closest('[data-pickfile]');
    if (pf && picker) choosePicked(pf.dataset.pickfile);
  });
  document.addEventListener('input', (e) => { if (e.target.id === 'pk-q' && picker) { picker.q = e.target.value; refreshPicker(); } });
  document.addEventListener('change', (e) => { if (e.target.id === 'pk-file') { pickerUpload(e.target.files); e.target.value = ''; } });

  // =========================================================
  // 設定・デザイン
  // =========================================================
  function settingsHTML() {
    return `<h1>設定・デザイン</h1>
      <div class="grid g2"><div class="box"><h2>イベント</h2><div class="grid g2">${F('イベント名', 'meta.eventName')}<div></div>${F('開催日', 'meta.eventDate', 'text', { ph: '2026-12-22', help: '時間管理（押し・巻き）の基準' })}${F('開始時刻', 'meta.startTime', 'text', { ph: '18:00', help: '最初のシーンの開始予定' })}
          ${F('チーム回答の確定', 'meta.teamSubmit', 'select', { options: [['any', 'チームの誰でも確定できる'], ['leader', '回答代表者のスマホだけで操作（参加者タブで設定）']] })}
          ${F('参加用URL（公開サーバー利用時）', 'meta.publicUrl', 'text', { ph: '空欄＝自動', help: '空欄なら自動（このPCのLANアドレス、またはクラウドの公開URL）。独自ドメインを使う場合に入力（QRに反映）。npm run online で起動中はインターネット公開のURLが優先されます' })}
          ${F('WANTED換算（1 COIN あたり）', 'meta.wantedRate', 'number', { help: '1＝ポイントそのまま（例：236 COIN）' })}${F('WANTED単位', 'meta.wantedUnit')}</div></div>
        <div class="box"><h2>参加用QR</h2><div class="row" style="align-items:flex-start"><img src="/api/qr.svg?text=${encodeURIComponent(INFO.joinUrl || '')}" style="width:150px;background:#fff;padding:6px;border-radius:8px">
          <div class="grow" style="font-size:12px;line-height:1.8"><b class="mono">${esc(INFO.joinUrl || '')}</b><br><span class="muted">このPCのアドレス：</span><br>${(INFO.lan || []).map((u) => `<span class="mono">${esc(u)}</span>`).join('<br>') || '<span class="muted">LAN未接続</span>'}
          <br>${INFO.tunnel === 'starting' ? '<b>🌐 インターネット公開を準備中…</b>' : INFO.tunnel ? '<b style="color:#3ddc84">🌐 インターネット公開中</b>：モバイル回線のまま参加できます（URLは起動のたびに変わります）' : '<span class="muted">参加者のスマホが同じWi-Fiに接続している必要があります。モバイル回線で参加させるには <span class="mono">npm run online</span> で起動します。</span>'}</div></div></div></div>
      <div class="box"><h2>スタッフ用（司会・黒子）</h2><div class="row" style="align-items:flex-start;gap:16px">
          <img src="/api/qr.svg?text=${encodeURIComponent(INFO.cueUrl || '')}" style="width:120px;background:#fff;padding:6px;border-radius:8px">
          <div class="grow" style="font-size:13px;line-height:1.9">⏱ 進行タイマー：<a class="mono" href="/cue" target="_blank" style="color:var(--accent)">${esc(INFO.cueUrl || '/cue')}</a><br>
          🤫 子供カード：<a class="mono" href="/kids" target="_blank" style="color:var(--accent)">${esc((INFO.base || '') + '/kids')}</a><br>
          スタッフ用パスワード：<b class="mono gold" style="font-size:16px">${esc(INFO.staffPassword || '')}</b>
          <div class="muted" style="font-size:12px">司会・スタッフにはこのパスワードを伝えてください（運営画面には入れません）。固定したい場合は環境変数 STAFF_PASSWORD。</div></div></div></div>
      <div class="box"><h2>自動進行</h2><p class="muted" style="font-size:12px;margin-top:0">ON なら、運営が「次へ」を押さなくても最後まで進みます（最初の「ログイン待機」だけ「次へ」でスタート）。動画は終わったら次へ、ゲームはタイマー → 締切 → 正解発表 → 結果発表 → 次の場面へ。ゲームに手順の秒数（説明 45秒 など）があればその秒数を使います。</p>
        <div class="grid g6">${F('自動進行', 'meta.autoPilot', 'check')}${F('ルール説明（秒）', 'meta.auto.introSec', 'number', { help: 'ゲームに手順の秒数がないとき' })}${F('締切 → 次まで（秒）', 'meta.auto.gapSec', 'number')}
        ${F('正解発表を見せる（秒）', 'meta.auto.revealSec', 'number', { help: '1問ごと' })}${F('結果発表（秒）', 'meta.auto.resultSec', 'number', { help: 'ゲームに手順の秒数がないとき' })}${F('ランキング1人ごと（秒）', 'meta.auto.rankStepSec', 'number')}</div></div>
      <div class="box"><h2>盛り上げ演出</h2><div class="grid g4">${F('応援スタンプ（スマホ → 会場画面）', 'meta.cheers', 'check', { help: 'ロビー・ランキング・表彰・エンディング、ゲームの説明と結果発表の間に、スマホの 🔥👏 が会場画面に飛ぶ' })}
        ${F('紙吹雪', 'meta.confetti', 'check', { help: 'ランキングで1位が出たとき・表彰式・エンディング' })}</div></div>
      <div class="box"><h2>デザイン</h2><div class="grid g6">${F('背景', 'design.bg', 'color')}${F('パネル', 'design.panel', 'color')}${F('ゴールド', 'design.gold', 'color')}${F('アクセント', 'design.accent', 'color')}${F('警告', 'design.danger', 'color')}${F('文字', 'design.text', 'color')}
        ${F('ロゴ文字', 'design.logoText')}${F('タグライン', 'design.tagline', 'text', { cls: 'span3' })}${F('フォント', 'design.font', 'select', { options: [['system', 'ゴシック'], ['rounded', '丸ゴシック'], ['mincho', '明朝']] })}${F('背景画像（全体）', 'design.bgImage', 'media', { kind: 'image', ph: '（任意）', help: 'ゲーム・シーンごとの背景はそれぞれの編集画面で' })}</div></div>
      <div class="box"><h2>効果音（全体）</h2><p class="muted" style="font-size:12px">会場画面で自動で鳴る音を、好きな音声ファイルに差し替えます。空欄の音は内蔵の電子音が鳴ります。ゲームごとの差し替えは「ゲーム管理」で。</p>${soundTable('design.sounds', {}, '空欄＝内蔵の音')}</div>
      <div class="grid g2"><div class="box"><h2>バックアップ</h2><div class="row"><a class="btn" href="/api/export/backup.json?key=${encodeURIComponent(pw)}">💾 全データをダウンロード</a>
          <label class="btn">📂 バックアップから復元<input type="file" id="restoreIn" accept="application/json" hidden></label></div>
          <p class="muted" style="font-size:12px">復元すると企画データ（ゲーム・タイムライン・参加者など）が置き換わります。本番の進行状態は保持されます。</p></div>
        <div class="box" style="border-color:rgba(255,77,94,.4)"><h2 style="color:var(--danger)">リセット</h2>
          <div class="row"><button class="btn red" data-reset="live">本番データをリセット（リハーサル後に使用）</button></div>
          <p class="muted" style="font-size:12px">回答・COIN・ログイン記録・証拠公開状況を消去して最初のシーンに戻します（企画データは残ります・自動バックアップあり）。</p>
          <div class="row" style="margin-top:10px"><button class="btn red" data-reset="content">企画データを初期状態に戻す</button></div></div></div>
      <div class="box muted" style="font-size:12px">運営パスワードはサーバー側の data/secret.json（または環境変数 ADMIN_PASSWORD）で管理しています。</div>`;
  }
  document.addEventListener('click', async (e) => {
    const r = e.target.closest('[data-reset]');
    if (!r) return;
    const word = prompt(r.dataset.reset === 'live' ? '本番データをリセットします。確認のため RESET と入力してください' : '企画データを初期状態に戻します。確認のため INIT と入力してください');
    if (word !== (r.dataset.reset === 'live' ? 'RESET' : 'INIT')) return;
    const res = await act(r.dataset.reset === 'live' ? 'resetLive' : 'resetContent');
    if (res.ok) { if (r.dataset.reset === 'content') C = null; Z.toast('リセットしました', 'ok'); }
  });
  // 名簿ファイル（写真つき）：名前・チーム・写真をまとめて登録（公開の GitHub に名前や写真を置かないため）
  document.addEventListener('change', async (e) => {
    if (e.target.id !== 'rosterPackIn' && !(e.target.dataset && 'bundle' in e.target.dataset)) return;
    const f = e.target.files[0];
    e.target.value = '';
    if (!f) return;
    if (extOf(f.name) === '.zip') { handleFiles([f]); return; }
    let pack;
    try { pack = JSON.parse(await f.text()); } catch (err) { Z.toast('名簿ファイルを読み取れませんでした', 'error'); return; }
    const n = Array.isArray(pack.participants) ? pack.participants.length : 0;
    if (!n) { Z.toast('名簿ファイルに参加者がいません', 'error'); return; }
    if (!confirm(`参加者を、このファイルの ${n}人（名前・チーム・写真）に置き換えます。よろしいですか？\n（同じチーム・同じ名前の人は QR やログインをそのまま引き継ぎます）`)) return;
    const res = await fetch('/api/import/roster-pack', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-admin-password': pw }, body: JSON.stringify(pack) });
    const r = await res.json().catch(() => ({}));
    if (res.ok && r.ok) Z.toast(`${r.count}人を登録しました（写真 ${r.photos}枚）`, 'ok');
    else Z.toast('読み込みに失敗しました：' + (r.error || res.status), 'error');
  });

  document.addEventListener('change', async (e) => {
    if (e.target.id !== 'restoreIn') return;
    const f = e.target.files[0];
    if (!f || !confirm('企画データをこのバックアップで置き換えますか？')) return;
    const res = await fetch('/api/import/backup', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-admin-password': pw }, body: await f.text() });
    if (res.ok) { C = null; Z.toast('復元しました', 'ok'); } else Z.toast('復元に失敗しました：' + (await res.text()), 'error');
  });

  // =========================================================
  // モーダル
  // =========================================================
  function modal(html) { const m = $('#modal'); m.innerHTML = `<div class="mbox">${html}</div>`; m.classList.remove('hidden'); }
  function closeModal() { picker = null; $('#modal').classList.add('hidden'); $('#modal').innerHTML = ''; }
  document.addEventListener('click', (e) => { if (e.target.id === 'modal' || e.target.closest('[data-close]')) closeModal(); });

  if (pw) start(); else login();
})();
