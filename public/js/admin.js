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

  const TYPE_LABEL = { lobby: 'ログイン待機', story: 'ストーリー', vs: 'VS演出', game: 'ゲーム', evidence: '証拠ファイル', ranking: 'ランキング', awards: '表彰', ending: 'エンディング' };
  const MODE_LABEL = { host: '1問ずつ（運営が進行）', sheet: 'まとめて回答（全問表示・提出）', rush: 'スピード回答（個人が連続回答）' };
  const QTYPE_LABEL = { choice: '選択式（4択・10択など）', tap: '画像タップ（間違い探し）', text: '文字入力' };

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
  const startMinutes = () => { const [h, m] = String(C.meta.startTime || '18:00').split(':').map(Number); return (h || 0) * 60 + (m || 0); };
  const clockAt = (secFromStart) => { const t = startMinutes() * 60 + secFromStart; const h = Math.floor(t / 3600) % 24; const m = Math.floor((t % 3600) / 60); return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`; };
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
      INFO = d.info || {};
      updateDatalists();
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
      case 'media': input = `<input data-bind="${path}" value="${esc(v || '')}" list="dl-${o.kind || 'video'}" placeholder="${esc(o.ph || 'ファイル名（映像・BGMタブでアップロード）')}">`; break;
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
    scene_ending: () => ({ id: rid('s'), type: 'ending', code: 'S-11', title: 'エンディング', duration: 180, video: '', bgm: '', message: 'THANK YOU' }),
    q_choice: () => ({ id: rid('q'), type: 'choice', prompt: '新しい問題', options: [{ text: '選択肢A' }, { text: '選択肢B' }, { text: '選択肢C' }, { text: '選択肢D' }], answer: 0, points: 0, time: 0, image: '', explanation: '', kidCard: null }),
    q_choice10: () => ({ id: rid('q'), type: 'choice', prompt: '新しい問題（10択）', options: Array.from({ length: 10 }, (_, i) => ({ text: '選択肢' + (i + 1) })), answer: 0, points: 0, time: 0, image: '', explanation: '', kidCard: { text: '', hint: 'ジェスチャーで伝えよう！', image: '' } }),
    q_tap: () => ({ id: rid('q'), type: 'tap', prompt: '違うところをタップ！', image: '', image2: '', aspect: 0.75, spots: [], maxTaps: 8, points: 10, time: 0, explanation: '', options: [], answer: null }),
    q_text: () => ({ id: rid('q'), type: 'text', prompt: '答えを入力', answer: '', options: [], points: 10, time: 0, image: '', explanation: '' }),
    game_host: () => ({ id: rid('g'), code: 'MISSION', title: '新しいゲーム', subtitle: '', theme: '', mode: 'host', scope: 'individual', teamAward: 'members', timeLimit: 0, questionTime: 30, pointsPerCorrect: 10, draw: 0, shuffle: false, wrongLockMs: 0, goal: 0, introVideo: '', bgm: '', navigator: { characterId: '', text: '' }, rules: [], unlockEvidence: [], memory: null, evolution: null, suspects: [], showEvidence: false, questions: [] }),
    game_sheet: () => ({ ...TEMPLATES.game_host(), mode: 'sheet', scope: 'team', timeLimit: 300, questionTime: 0 }),
    game_rush: () => ({ ...TEMPLATES.game_host(), mode: 'rush', timeLimit: 180, questionTime: 0, pointsPerCorrect: 5, shuffle: true, wrongLockMs: 2000, goal: 15 }),
    team: () => ({ id: rid('t'), name: '新しいチーム', unit: '', color: '#5fd08a', leaderId: '' }),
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
        <div id="lv-tools">${toolsHTML()}</div>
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
  }

  function scenesListHTML() {
    const L = A.live;
    let acc = 0;
    return `<div class="muted" style="font-size:11px;padding:4px 8px">TIMELINE（クリックでジャンプ）</div>` + C.scenes.map((s, i) => {
      const at = acc;
      acc += Number(s.duration) || 0;
      const log = L.sceneLog[s.id];
      const done = log && log.endedAt && i !== L.sceneIndex;
      const m = A.sceneMedia[i] || {};
      const warn = m.video === false ? ' <span title="動画未配置（字幕カードで代替）">🎞️⚠</span>' : '';
      return `<div class="scene-item ${i === L.sceneIndex ? 'cur' : ''} ${done ? 'done' : ''}" data-goto="${i}">
        <span class="i">${i + 1}</span><span class="tt">${esc(s.title)}${warn}</span><span class="tm">${clockAt(at)}</span></div>`;
    }).join('');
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
      <div class="clocks"><span data-clock="scene" data-planned="${Number(s.duration) || 0}">シーン経過 <b>-</b> / 予定 ${fmtMS(s.duration || 0)}</span>
        <span data-clock="event">イベント経過 <b>-</b></span><span data-timer>タイマー <b>-</b></span></div>
      <button class="big-next" data-live="next" ${na ? '' : 'disabled'}>▶ ${esc(na ? na.label : '最後のシーンです')}</button>`);
    const grp = (label, html) => `<div class="ctrl-group"><span class="lbl">${label}</span>${html}</div>`;
    parts.push(grp('進行', `<button class="btn" data-live="prev">◀ 前のシーン</button>
      ${L.paused ? '<button class="btn green" data-live="resume">▶ 再開</button>' : '<button class="btn" data-live="pause">⏸ 一時停止</button>'}
      <span class="muted" style="font-size:11px">ショートカット：→ 次へ ／ P 一時停止</span>`));
    if (L.timer) {
      parts.push(grp('タイマー', `<button class="btn" data-live="extend" data-sec="10">+10秒</button><button class="btn" data-live="extend" data-sec="30">+30秒</button>
        <button class="btn" data-live="extend" data-sec="60">+1分</button><button class="btn" data-live="extend" data-sec="-10">-10秒</button><button class="btn red" data-live="stopTimer">タイマー停止</button>`));
    }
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
      parts.push(grp('動画', `${ok ? '' : `<span class="tag ng" title="映像・BGMタブでアップロードすると自動で再生されます">${esc(vfile)} 未配置</span>`}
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
    const subjects = g.scope === 'team' ? C.teams.map((t) => t.id) : C.participants.filter((p) => p.competing !== false).map((p) => p.id);
    const maskCls = showAnswers ? '' : 'mask';
    const head = `<div class="row" style="margin-bottom:8px"><h2 class="grow" style="margin:0">回答状況 <span class="muted" style="font-size:12px">${esc(MODE_LABEL[g.mode])} ・ ${g.scope === 'team' ? 'チーム戦' : '個人戦'}</span></h2>
      <button class="btn sm ${showAnswers ? 'on' : ''}" data-live="toggleAnswers">${showAnswers ? '🙈 正解を隠す' : '👁 正解を表示'}</button></div>`;
    const ansLabel = (q, v) => {
      if (v === undefined || v === null) return '—';
      if (q.type === 'choice') return `${Z.letter(v)}. ${(q.options[v] || {}).text || ''}`;
      if (q.type === 'tap') return `マーク ${v.length}`;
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
              const label = q.type === 'choice' && val != null ? Z.letter(val) : q.type === 'tap' && val ? `${(res && res.hits) ? res.hits.length + '/' : ''}${val.length}` : (val || '—');
              return `<td><span class="${a ? '' : 'muted'}">${esc(label)}</span> ${mark}${q.type === 'choice' ? `<br>${proxySelect(q, sid, a ? a.value : null)}` : ''}</td>`;
            }).join('')}</tr>`;
        }).join('')}</table></div>`;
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
    return `<div class="row" style="justify-content:space-between"><span>👥 オンライン <b>${online}</b> / 登録済み ${joined} / ${C.participants.length}</span>
        <span class="muted mono" style="font-size:11px">${esc((INFO.joinUrl || '').replace(/^https?:\/\//, ''))}</span></div>
      <div class="chips" style="margin:8px 0">${C.participants.map((p) => `<span class="chip" title="${esc(p.name)}"><span class="dot ${A.online[p.id] ? 'on' : ''}"></span> ${esc(p.name)}</span>`).join('')}</div>
      <div class="muted" style="font-size:12px">♪ BGM：${bgm.file ? esc(bgm.file) : '停止中'}</div>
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
      case 'next': b.disabled = true; await act('next'); break;
      case 'prev': if (confirm('前のシーンに戻りますか？')) await act('prev'); break;
      case 'pause': await act('pause'); break;
      case 'resume': await act('resume'); break;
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
      default:
    }
  });
  document.addEventListener('change', (e) => {
    const el = e.target;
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
    if (e.key === 'ArrowRight') { e.preventDefault(); act('next'); }
    if (e.key === 'p' || e.key === 'P') act(A.live.paused ? 'resume' : 'pause');
  });

  // 時計
  setInterval(() => {
    if (!A || tab !== 'live') return;
    const n = Z.now();
    const L = A.live;
    const sc = document.querySelector('[data-clock=scene]');
    if (sc) {
      const el = (n - L.sceneStartedAt) / 1000;
      sc.querySelector('b').textContent = fmtMS(el);
      sc.classList.toggle('over', Number(sc.dataset.planned) > 0 && el > Number(sc.dataset.planned));
    }
    const ec = document.querySelector('[data-clock=event] b');
    if (ec) ec.textContent = L.eventStartedAt ? fmtMS((n - L.eventStartedAt) / 1000) : '未開始';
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
    let acc = 0;
    const total = C.scenes.reduce((s, x) => s + (Number(x.duration) || 0), 0);
    const rows = C.scenes.map((s, i) => {
      const at = acc;
      acc += Number(s.duration) || 0;
      const isOpen = open.has(s.id);
      const m = A && A.sceneMedia[i];
      const media = [s.video ? `🎞 ${esc(s.video)} ${m && m.video === false ? '<span class="tag ng">未配置</span>' : '<span class="tag ok">OK</span>'}` : '', s.bgm && s.bgm !== 'none' ? `♪ ${esc(s.bgm)} ${m && m.bgm === false ? '<span class="tag ng">未配置</span>' : ''}` : s.bgm === 'none' ? '♪ 停止' : ''].filter(Boolean).join('<br>');
      const g = s.type === 'game' ? game(s.gameId) : null;
      return `<tr class="clickable ${A && A.live.sceneIndex === i ? 'cur' : ''}" data-toggle="${esc(s.id)}"><td class="mono">${i + 1}</td><td class="mono">${clockAt(at)}</td><td class="mono">${esc(s.code || '')}</td>
        <td><span class="tag ${s.type === 'game' ? 'gold' : 'blue'}">${esc(TYPE_LABEL[s.type] || s.type)}</span></td><td><b>${esc(s.title)}</b>${g ? `<br><span class="muted">${esc(g.code)} ${esc(g.title)}</span>` : ''}</td>
        <td class="mono">${fmtMS(s.duration || 0)}</td><td style="font-size:12px">${media}</td><td>${opBtns('scenes', i)}</td></tr>
        ${isOpen ? `<tr><td colspan="8" style="background:#0e1729;padding:14px">${sceneEditor(i)}</td></tr>` : ''}`;
    }).join('');
    return `<h1>タイムライン <small>行をクリックで編集・自動保存 ／ 開始 ${esc(C.meta.startTime || '18:00')} ・ 合計 ${fmtMS(total)}（${total > 3600 ? '<span style="color:var(--danger)">60分超過</span>' : '60分以内'}）</small></h1>
      <div class="box"><table class="t"><tr><th>#</th><th>予定</th><th>ID</th><th>種類</th><th>タイトル</th><th>尺</th><th>映像・BGM</th><th></th></tr>${rows}</table>
      <div class="row" style="margin-top:12px"><span class="muted">シーンを追加：</span>${Object.entries(TYPE_LABEL).map(([k, l]) => `<button class="btn sm" data-op="add" data-path="scenes" data-tpl="scene_${k}">＋ ${l}</button>`).join('')}</div></div>
      <div class="box muted" style="font-size:12px;line-height:1.7">・動画は「映像・BGM」タブでアップロードし、シーンの「動画ファイル」に同じファイル名を入れると自動で再生されます。未配置の間は字幕カード（台詞）で進行できます。<br>
      ・BGM 欄：空欄＝前のBGMを継続 ／ none＝停止 ／ ファイル名＝そのBGMを再生（ループ）。動画再生中はBGMが自動で止まります。</div>`;
  }

  function sceneEditor(i) {
    const s = C.scenes[i];
    const p = `scenes.${i}`;
    const bgmHelp = '空欄＝継続 / none＝停止 / ファイル名＝再生';
    const common = `${F('ID（表示用コード）', p + '.code')}${F('タイトル', p + '.title')}${F('種類', p + '.type', 'select', { options: Object.entries(TYPE_LABEL), rerender: true })}${F('予定尺（秒）', p + '.duration', 'number')}
      ${F('BGM', p + '.bgm', 'media', { kind: 'audio', help: bgmHelp, ph: 'none / ファイル名' })}`;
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
        extra = `${F('案内キャラ', p + '.characterId', 'select', { options: charOptions() })}${F('案内セリフ', p + '.navigator', 'text', { cls: 'span3' })}`;
        break;
      case 'evidence':
        extra = F('表示する証拠（空＝全部）', p + '.evidenceIds', 'ids', { options: evOptions(), cls: 'span-all' });
        break;
      case 'ranking':
        extra = `${F('ランキング種別', p + '.rankingType', 'select', { options: [['individual', '個人（大人）'], ['junior', 'ジュニア（子供）'], ['team', 'チーム']] })}
          ${F('表示人数（0＝全員）', p + '.topN', 'number')}${F('見出しラベル', p + '.label')}
          ${F('下位から1人ずつ公開', p + '.stepReveal', 'check')}${F('金額を伏せる', p + '.hideValues', 'check')}`;
        break;
      case 'awards':
        extra = F('特別賞（1行に1つ・表示のみ）', p + '.specialAwards', 'lines', { cls: 'span-all', rows: 3 });
        break;
      case 'ending':
        extra = `${F('動画ファイル', p + '.video', 'media', { kind: 'video' })}${F('最後のメッセージ', p + '.message', 'text', { cls: 'span2' })}`;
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
    const list = C.games.map((g, i) => `<button class="game-tab ${i === selGame ? 'on' : ''}" data-selgame="${i}"><small>${esc(g.code)} ・ ${g.scope === 'team' ? 'チーム' : '個人'} ・ ${esc({ host: '1問ずつ', sheet: 'まとめて', rush: 'スピード' }[g.mode] || '')}</small>${esc(g.title)}<small>${g.questions.length}問</small></button>`).join('');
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
      </div>
      <h3>ルール説明（会場画面・スマホに表示）</h3><div class="grid g4">${F('ルール（1行に1項目）', p + '.rules', 'lines', { cls: 'span-all', rows: 4 })}
        ${F('案内キャラ', p + '.navigator.characterId', 'select', { options: charOptions() })}${F('案内セリフ', p + '.navigator.text', 'text', { cls: 'span3' })}</div>
      <h3>ストーリー連動</h3><div class="grid g2">${F('結果発表で公開する証拠', p + '.unlockEvidence', 'ids', { options: evOptions() })}
        ${F('容疑者として表示するキャラ', p + '.suspects', 'ids', { options: C.characters.map((c) => [c.id, c.name]) })}${F('回答中に証拠ファイルを表示', p + '.showEvidence', 'check')}</div>
      ${g.mode === 'host' ? `<h3>記憶タイム（図鑑表示）</h3><div class="row"><label class="chk"><input type="checkbox" data-gameflag="memory" data-gi="${gi}" ${g.memory ? 'checked' : ''}> 第1問の前に図鑑を表示する</label></div>
        ${g.memory ? `<div class="grid g4" style="margin-top:8px">${F('記憶時間（秒）', p + '.memory.duration', 'number')}${F('スマホにも図鑑を表示', p + '.memory.onPhones', 'check')}${F('表示するモンスター', p + '.memory.monsterIds', 'ids', { options: monOpts, cls: 'span-all' })}</div>` : ''}
        <h3>相棒の進化</h3><div class="row"><label class="chk"><input type="checkbox" data-gameflag="evolution" data-gi="${gi}" ${g.evolution ? 'checked' : ''}> このゲームの正解数で相棒モンスターを進化させる</label></div>
        ${g.evolution ? `<div class="grid g4" style="margin-top:8px">${[0, 1, 2].map((k) => F(`進化${k + 1}段階目`, `${p}.evolution.chain.${k}`, 'select', { options: [['', '（なし）'], ...monOpts] })).join('')}${F('進化に必要な正解数（カンマ区切り）', p + '.evolution.thresholds', 'text', { help: '例：0,4,8', dtype: 'nums' })}</div>` : ''}` : ''}
      </div>
      <div class="box"><div class="row" style="margin-bottom:10px"><h2 class="grow" style="margin:0">問題（${g.questions.length}問）${g.mode === 'rush' ? '<span class="muted" style="font-size:12px"> ・ スピード回答は全問がプールになります</span>' : ''}</h2>
        <button class="btn sm" data-op="add" data-path="${p}.questions" data-tpl="q_choice">＋ 4択</button><button class="btn sm" data-op="add" data-path="${p}.questions" data-tpl="q_choice10">＋ 10択</button>
        <button class="btn sm" data-op="add" data-path="${p}.questions" data-tpl="q_tap">＋ 画像タップ</button><button class="btn sm" data-op="add" data-path="${p}.questions" data-tpl="q_text">＋ 文字入力</button>
        <button class="btn sm blue" data-import="${gi}">一括インポート</button></div>
        <div class="ed-list">${g.questions.map((q, qi) => questionItem(gi, qi)).join('')}</div></div>`;
  }

  // 記憶タイム・進化の ON/OFF
  document.addEventListener('change', (e) => {
    const el = e.target;
    if (!el.dataset.gameflag) return;
    const g = C.games[Number(el.dataset.gi)];
    if (el.dataset.gameflag === 'memory') g.memory = el.checked ? { duration: 30, monsterIds: C.monsters.map((m) => m.id), onPhones: false } : null;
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
    return `<div class="ed-item"><div class="ed-head" data-toggle="${esc(q.id)}"><span class="n">Q${qi + 1}</span><span class="tag">${esc({ choice: q.options.length + '択', tap: 'タップ', text: '入力' }[q.type] || q.type)}</span>
      <span class="tt">${esc(q.prompt)}</span><span class="muted" style="font-size:12px">${ansPreview}${q.points ? ` ・ ${q.points}COIN` : ''}</span>${opBtns(`games.${gi}.questions`, qi)}</div>
      ${isOpen ? `<div class="ed-body">${questionEditor(gi, qi)}</div>` : ''}</div>`;
  }

  function questionEditor(gi, qi) {
    const g = C.games[gi];
    const q = g.questions[qi];
    const p = `games.${gi}.questions.${qi}`;
    let body = `<div class="grid g4">${F('形式', p + '.type', 'select', { options: Object.entries(QTYPE_LABEL), rerender: true })}
      ${F('配点（COIN）', p + '.points', 'number', { help: q.type === 'tap' ? '1か所あたり' : '0＝ゲームの既定配点' })}
      ${g.mode === 'host' ? F('制限時間（秒）', p + '.time', 'number', { help: '0＝ゲームの既定' }) : '<div></div>'}
      ${C.monsters.length ? F('正解で捕獲するモンスター', p + '.capture', 'select', { options: [['', '（なし）'], ...C.monsters.map((m) => [m.id, m.name])] }) : '<div></div>'}
      ${F('問題文', p + '.prompt', 'textarea', { cls: 'span-all', rows: 2 })}`;
    if (q.type === 'choice') {
      body += `${F('選択肢（1行に1つ・4択でも10択でも可）', p + '.options', 'options', { cls: 'span2', rows: Math.max(4, q.options.length) })}
        <div class="span2 grid">${F('正解', p + '.answer', 'select', { num: true, options: q.options.map((o, i) => [i, `${Z.letter(i)}：${o.text}`]) })}
        ${F('問題画像（任意）', p + '.image', 'media', { kind: 'image' })}${F('解説（正解発表時に表示）', p + '.explanation', 'textarea', { rows: 2 })}</div>`;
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
    const teams = C.teams.map((t, i) => `<tr><td><input data-bind="teams.${i}.name" value="${esc(t.name)}"></td><td><input data-bind="teams.${i}.unit" value="${esc(t.unit || '')}" placeholder="LION など"></td>
      <td><input type="color" data-bind="teams.${i}.color" value="${esc(t.color || '#888888')}"></td>
      <td><select data-bind="teams.${i}.leaderId"><option value="">（なし）</option>${C.participants.filter((p) => p.teamId === t.id).map((p) => `<option value="${esc(p.id)}" ${t.leaderId === p.id ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></td>
      <td class="mono">${C.participants.filter((p) => p.teamId === t.id).length}人</td><td>${opBtns('teams', i, { dup: false })}</td></tr>`).join('');
    const people = C.participants.map((p, i) => {
      const lg = L.logins[p.id];
      const on = A && A.online[p.id];
      return `<tr><td><input data-bind="participants.${i}.agentId" value="${esc(p.agentId || '')}" style="width:80px"></td><td><input data-bind="participants.${i}.name" value="${esc(p.name)}"></td>
        <td><select data-bind="participants.${i}.teamId">${teamOpts.map(([v, l]) => `<option value="${esc(v)}" ${p.teamId === v ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></td>
        <td><select data-bind="participants.${i}.role"><option value="adult" ${p.role !== 'child' ? 'selected' : ''}>大人</option><option value="child" ${p.role === 'child' ? 'selected' : ''}>子供</option></select></td>
        <td style="text-align:center"><input type="checkbox" data-bind="participants.${i}.competing" data-type="bool" ${p.competing !== false ? 'checked' : ''}></td>
        <td><input data-bind="participants.${i}.title" value="${esc(p.title || '')}" placeholder="役職など" style="width:90px"></td>
        <td><input data-bind="participants.${i}.avatar" value="${esc(p.avatar || '')}" style="width:52px" placeholder="🦁"></td>
        <td><input data-bind="participants.${i}.photo" value="${esc(p.photo || '')}" list="dl-image" placeholder="写真（任意）" style="width:110px"></td>
        <td style="white-space:nowrap"><span class="dot ${on ? 'on' : ''}"></span> ${lg ? `${Z.clock(lg.firstAt)}${lg.avatar ? ' ' + esc(lg.avatar) : ''}` : '<span class="muted">未</span>'}</td>
        <td style="white-space:nowrap"><button class="btn xs" data-qr="${esc(p.id)}">QR</button> <button class="btn xs" data-pa="clearLogin" data-pid="${esc(p.id)}" title="参戦演出をやり直せるようにログイン記録を消す">ログイン記録消去</button>
          <button class="btn xs" data-pa="regenToken" data-pid="${esc(p.id)}" title="QRを無効化して再発行">QR再発行</button> <button class="btn xs red" data-op="del" data-path="participants" data-i="${i}">✕</button></td></tr>`;
    }).join('');
    return `<h1>参加者・チーム <small>名簿はスプレッドシートから貼り付けで一括登録できます</small></h1>
      <div class="box"><h2>チーム（部隊）</h2><table class="t"><tr><th>チーム名</th><th>部隊コード</th><th>色</th><th>回答代表者</th><th>人数</th><th></th></tr>${teams}</table>
        <div class="row" style="margin-top:8px"><button class="btn sm" data-op="add" data-path="teams" data-tpl="team">＋ チーム追加</button>
        <span class="muted" style="font-size:12px">回答の確定：${C.meta.teamSubmit === 'leader' ? '代表者のみ' : 'チームの誰でも'}（設定タブで変更）</span></div></div>
      <div class="box"><div class="row" style="margin-bottom:8px"><h2 class="grow" style="margin:0">参加者（${C.participants.length}人）</h2>
        <button class="btn sm" data-op="add" data-path="participants" data-tpl="participant">＋ 参加者追加</button><button class="btn sm blue" data-roster>📋 名簿インポート</button><button class="btn sm primary" data-print>🪪 パスポート（QR）を印刷</button></div>
        <div class="scroll" style="max-height:none"><table class="t"><tr><th>ID</th><th>名前</th><th>チーム</th><th>区分</th><th>競技対象</th><th>役職</th><th>アバター</th><th>写真</th><th>ログイン</th><th></th></tr>${people}</table></div>
        <p class="muted" style="font-size:12px">・「競技対象」を外すとランキング・チーム平均の対象外（乳児など）。子供はジュニアランキングで別枠表彰。<br>・参加用URL：<span class="mono">${esc(INFO.joinUrl || '')}</span>（会場画面のQRと同じ）。パスポートのQRは本人専用のログインURLです。</p></div>`;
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
        <b>列形式</b>：1行目がチーム名、その下に氏名＝「企画まとめ（本番）」シートのチーム欄の形式</p>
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
          ${F('子供もチーム平均に含める', 'meta.includeChildrenInTeam', 'check')}
          ${F('WANTED換算（1 COIN あたり）', 'meta.wantedRate', 'number')}${F('WANTED単位', 'meta.wantedUnit')}</div></div></div>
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
  // 映像・BGM
  // =========================================================
  function mediaHTML() {
    const used = (f) => C.scenes.filter((s) => s.video === f || s.bgm === f).map((s) => s.title).concat(C.games.filter((g) => g.introVideo === f).map((g) => g.title));
    const required = [];
    C.scenes.forEach((s) => { if (s.video) required.push({ file: s.video, where: s.title, kind: '動画' }); if (s.bgm && s.bgm !== 'none') required.push({ file: s.bgm, where: s.title, kind: 'BGM' }); });
    C.games.forEach((g) => { if (g.introVideo) required.push({ file: g.introVideo, where: g.title + '（ルール説明）', kind: '動画' }); });
    const have = new Set(MEDIA.map((m) => m.file));
    const req = required.map((r) => `<tr><td>${r.kind}</td><td class="mono">${esc(r.file)}</td><td>${esc(r.where)}</td><td>${have.has(r.file) ? (MEDIA.find((m) => m.file === r.file).builtin ? '<span class="tag ok">標準BGM</span>' : '<span class="tag ok">配置済み</span>') : '<span class="tag ng">未配置</span>'}</td></tr>`).join('');
    const rows = MEDIA.map((m) => `<tr><td><span class="tag">${m.kind}</span></td><td class="mono">${esc(m.file)}</td><td class="mono">${(m.size / 1024 / 1024).toFixed(1)} MB</td>
      <td>${m.kind === 'audio' ? `<audio controls preload="none" src="${mediaSrc(m.file)}" style="height:30px"></audio>` : m.kind === 'image' ? `<img src="${mediaSrc(m.file)}" style="height:40px">` : `<a href="${mediaSrc(m.file)}" target="_blank" style="color:var(--accent)">開く</a>`}</td>
      <td style="font-size:12px">${used(m.file).map(esc).join('、')}</td><td>${m.builtin ? '<span class="tag" title="同じ名前でアップロードすると差し替わります">標準</span>' : `<button class="btn xs red" data-delmedia="${esc(m.file)}">削除</button>`}</td></tr>`).join('');
    const sfx = (C.sfx || []).map((x, i) => `<tr><td><input data-bind="sfx.${i}.name" value="${esc(x.name)}"></td><td><input data-bind="sfx.${i}.file" value="${esc(x.file)}" list="dl-audio"></td><td>${opBtns('sfx', i, { dup: false })}</td></tr>`).join('');
    return `<h1>映像・BGM・画像 <small>動画は後から追加OK：同じファイル名でアップロードすると自動で差し替わります</small></h1>
      <div class="box"><div class="media-drop" id="drop">ここに動画・音声・画像ファイルをドラッグ＆ドロップ<br><small>（またはクリックして選択 ・ mp4 / mp3 / wav / m4a / png / jpg / svg など）</small><input type="file" id="fileIn" multiple hidden></div><div id="upq"></div></div>
      <div class="grid g2"><div class="box"><h2>必要なファイル（タイムライン・ゲームで指定中）</h2><div class="scroll"><table class="t"><tr><th>種類</th><th>ファイル名</th><th>使用場所</th><th>状態</th></tr>${req}</table></div></div>
        <div class="box"><h2>効果音ライブラリ（本番進行タブの効果音パッドに追加）</h2><table class="t"><tr><th>ボタン名</th><th>ファイル</th><th></th></tr>${sfx}</table><button class="btn sm" style="margin-top:8px" data-op="add" data-path="sfx" data-tpl="sfx">＋ 追加</button>
          <p class="muted" style="font-size:12px">音源がなくても、スタート・正解・ファンファーレなどの基本効果音は内蔵シンセで鳴ります。</p></div></div>
      <div class="box"><h2>ファイル一覧（${MEDIA.length}）<small class="muted">「標準」は同梱曲。同じ名前でアップロードすると差し替わります</small></h2><div class="scroll"><table class="t"><tr><th>種類</th><th>ファイル</th><th>サイズ</th><th>プレビュー</th><th>使用場所</th><th></th></tr>${rows}</table></div></div>`;
  }
  document.addEventListener('click', async (e) => {
    if (e.target.closest('#drop')) { $('#fileIn').click(); return; }
    const d = e.target.closest('[data-delmedia]');
    if (d && confirm(`${d.dataset.delmedia} を削除しますか？`)) {
      await fetch('/api/media?name=' + encodeURIComponent(d.dataset.delmedia), { method: 'DELETE', headers: { 'x-admin-password': pw } });
      Z.toast('削除しました', 'ok');
    }
  });
  document.addEventListener('change', (e) => { if (e.target.id === 'fileIn') uploadFiles(e.target.files); });
  document.addEventListener('dragover', (e) => { const d = e.target.closest('#drop'); if (d) { e.preventDefault(); d.classList.add('over'); } });
  document.addEventListener('dragleave', (e) => { const d = e.target.closest('#drop'); if (d) d.classList.remove('over'); });
  document.addEventListener('drop', (e) => { const d = e.target.closest('#drop'); if (d) { e.preventDefault(); d.classList.remove('over'); uploadFiles(e.dataTransfer.files); } });

  function uploadFiles(files) {
    for (const file of files) {
      const row = document.createElement('div');
      row.style.marginTop = '8px';
      row.innerHTML = `<div class="mono" style="font-size:12px">${esc(file.name)}</div><div class="prog"><i></i></div>`;
      const q = $('#upq');
      if (q) q.appendChild(row);
      const xhr = new XMLHttpRequest();
      xhr.open('POST', '/api/upload?name=' + encodeURIComponent(file.name));
      xhr.setRequestHeader('x-admin-password', pw);
      xhr.setRequestHeader('Content-Type', 'application/octet-stream');
      xhr.upload.onprogress = (ev) => { if (ev.lengthComputable) row.querySelector('i').style.width = (ev.loaded / ev.total) * 100 + '%'; };
      xhr.onload = () => {
        if (xhr.status === 200) { Z.toast(`${file.name} をアップロードしました`, 'ok'); row.remove(); } else { Z.toast(`${file.name}：${xhr.responseText}`, 'error'); }
      };
      xhr.onerror = () => Z.toast(`${file.name} の送信に失敗しました`, 'error');
      xhr.send(file);
    }
  }

  // =========================================================
  // 設定・デザイン
  // =========================================================
  function settingsHTML() {
    return `<h1>設定・デザイン</h1>
      <div class="grid g2"><div class="box"><h2>イベント</h2><div class="grid g2">${F('イベント名', 'meta.eventName')}${F('開始時刻（予定表示用）', 'meta.startTime', 'text', { ph: '18:00' })}
          ${F('チーム回答の確定', 'meta.teamSubmit', 'select', { options: [['any', 'チームの誰でも確定できる'], ['leader', '回答代表者のみ（参加者タブで設定）']] })}
          ${F('参加用URL（公開サーバー利用時）', 'meta.publicUrl', 'text', { ph: '空欄＝このPCのLANアドレス', help: 'クラウドやトンネルで公開する場合にURLを入力（QRに反映）' })}
          ${F('WANTED換算（1 COIN あたり）', 'meta.wantedRate', 'number')}${F('WANTED単位', 'meta.wantedUnit')}</div></div>
        <div class="box"><h2>参加用QR</h2><div class="row" style="align-items:flex-start"><img src="/api/qr.svg?text=${encodeURIComponent(INFO.joinUrl || '')}" style="width:150px;background:#fff;padding:6px;border-radius:8px">
          <div class="grow" style="font-size:12px;line-height:1.8"><b class="mono">${esc(INFO.joinUrl || '')}</b><br><span class="muted">このPCのアドレス：</span><br>${(INFO.lan || []).map((u) => `<span class="mono">${esc(u)}</span>`).join('<br>') || '<span class="muted">LAN未接続</span>'}
          <br><span class="muted">参加者のスマホが同じWi-Fiに接続している必要があります。</span></div></div></div></div>
      <div class="box"><h2>デザイン</h2><div class="grid g6">${F('背景', 'design.bg', 'color')}${F('パネル', 'design.panel', 'color')}${F('ゴールド', 'design.gold', 'color')}${F('アクセント', 'design.accent', 'color')}${F('警告', 'design.danger', 'color')}${F('文字', 'design.text', 'color')}
        ${F('ロゴ文字', 'design.logoText')}${F('タグライン', 'design.tagline', 'text', { cls: 'span3' })}${F('フォント', 'design.font', 'select', { options: [['system', 'ゴシック'], ['rounded', '丸ゴシック'], ['mincho', '明朝']] })}${F('背景画像', 'design.bgImage', 'media', { kind: 'image', ph: '（任意）' })}</div></div>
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
  function closeModal() { $('#modal').classList.add('hidden'); $('#modal').innerHTML = ''; }
  document.addEventListener('click', (e) => { if (e.target.id === 'modal' || e.target.closest('[data-close]')) closeModal(); });

  if (pw) start(); else login();
})();
