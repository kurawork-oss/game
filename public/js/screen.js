/* 会場画面（メインスクリーン） */
(function () {
  'use strict';
  const { esc, $ } = Z;
  const params = new URLSearchParams(location.search);
  const preview = params.has('preview');
  const socket = Z.connect({ role: 'screen' });

  let V = null;
  let lastKey = '';
  let lastFxId = null;
  let lastVideoCmd = null;
  let lastBgmCmd = null;
  let unlocked = preview;
  let videoVisible = false;
  let lastCount = null;
  let lastTickSec = null;
  const entryQueue = [];
  let entryBusy = false;
  let noticeTimer = null;
  let flashTimer = null;

  Z.fitStage($('#stage'));
  const video = $('#video');
  const bgm = $('#bgm');
  if (preview) {
    $('#unlock').remove();
    video.muted = true;
    bgm.muted = true;
  } else {
    $('#unlockBtn').onclick = () => {
      Z.audioUnlock();
      unlocked = true;
      $('#unlock').remove();
      lastBgmCmd = null;
      lastVideoCmd = null;
      if (V) handleMedia(true);
      if (document.documentElement.requestFullscreen) document.documentElement.requestFullscreen().catch(() => {});
    };
  }

  // ---------------------------------------------------------
  // 応援スタンプ（スマホから）と紙吹雪
  // ---------------------------------------------------------
  let lastPop = 0;
  socket.on('cheer', (c) => {
    const layer = $('#cheers');
    if (!layer || !c || layer.childElementCount >= 45 || document.hidden) return;
    const el = document.createElement('div');
    el.className = 'cheer';
    // 画面の左右の端（レーン）を上っていく。まん中のランキングや問題には重ならない
    const right = Math.random() < 0.5;
    el.style.left = `${right ? 93.4 + Math.random() * 2.6 : 4 + Math.random() * 2.6}%`;
    el.style.setProperty('--dx', `${Math.round((Math.random() - 0.5) * 50)}px`);
    el.style.setProperty('--dur', `${(3.2 + Math.random() * 1.3).toFixed(2)}s`);
    el.style.setProperty('--team', c.color || '#d6b46a');
    el.innerHTML = `<span class="ce">${esc(c.e)}</span><span class="cn">${esc(c.name)}</span>`;
    el.addEventListener('animationend', () => el.remove());
    layer.appendChild(el);
    const now = Date.now();
    if (unlocked && !preview && now - lastPop > 180) { lastPop = now; Z.playSfx('pop'); }
  });

  // 紙吹雪（canvas）。強さ＝粒の数。数秒で自然に消える
  let confettiParts = [];
  let confettiRun = false;
  const CONFETTI_COLORS = ['#d6b46a', '#f3dea4', '#8c6a34', '#ffffff', '#c8473c', '#5b7fc4', '#ead39b'];
  function confetti(n = 220, from = 'top') {
    if (V && V.meta && V.meta.confetti === false) return;
    const cv = $('#confetti');
    if (!cv) return;
    for (let i = 0; i < n; i++) {
      const side = from === 'sides' ? (i % 2 ? 1 : 0) : null;
      confettiParts.push({
        x: side === null ? Math.random() * 1920 : side ? 1940 : -20,
        y: side === null ? -20 - Math.random() * 300 : 700 + Math.random() * 200,
        vx: side === null ? (Math.random() - 0.5) * 6 : (side ? -1 : 1) * (8 + Math.random() * 10),
        vy: side === null ? 2 + Math.random() * 4 : -(14 + Math.random() * 10),
        w: 10 + Math.random() * 12, h: 6 + Math.random() * 8, r: Math.random() * Math.PI, vr: (Math.random() - 0.5) * 0.3,
        c: CONFETTI_COLORS[i % CONFETTI_COLORS.length], life: 0,
      });
    }
    if (confettiParts.length > 900) confettiParts = confettiParts.slice(-900);
    if (!confettiRun) { confettiRun = true; requestAnimationFrame(confettiStep); }
  }
  function confettiStep() {
    const cv = $('#confetti');
    const ctx = cv.getContext('2d');
    ctx.clearRect(0, 0, cv.width, cv.height);
    confettiParts = confettiParts.filter((p) => p.y < 1140 && p.life < 600);
    for (const p of confettiParts) {
      p.life += 1;
      p.vy = Math.min(p.vy + 0.18, 7);
      p.vx *= 0.99;
      p.x += p.vx + Math.sin((p.life + p.w) / 12) * 0.8;
      p.y += p.vy;
      p.r += p.vr;
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(p.r);
      ctx.fillStyle = p.c;
      ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h * Math.abs(Math.cos(p.life / 9)));
      ctx.restore();
    }
    if (confettiParts.length) requestAnimationFrame(confettiStep);
    else { confettiRun = false; ctx.clearRect(0, 0, cv.width, cv.height); }
  }
  // いつ紙吹雪を出すか：ランキングで1位が出た瞬間・表彰式（同じ場面で1回ずつ）
  const confettiDone = new Set();
  function confettiCheck() {
    const s = V.scene;
    if (!s || preview) return;
    const fire = (key, n, from) => { if (confettiDone.has(key)) return; confettiDone.add(key); confetti(n, from); };
    if (s.type === 'ranking') {
      const type = s.rankingType || 'individual';
      const list = type === 'team' ? V.scores.teams : type === 'junior' ? V.scores.junior : V.scores.individual;
      const n = Number(s.topN) > 0 ? Math.min(Number(s.topN), list.length) : list.length;
      const fromBottom = s.revealOrder === 'bottom';
      const firstShown = !s.stepReveal || (fromBottom ? V.rankReveal >= n : V.rankReveal >= 1);
      if (n && firstShown) fire(`${V.sceneIndex}:${s.id}:rank1`, type === 'team' ? 320 : 260, 'sides');
    } else if (s.type === 'awards') fire(`${V.sceneIndex}:${s.id}:awards`, 360, 'top');
    else if (s.type !== 'ending') confettiDone.clear(); // エンディングは黒い画面のエンドロールなので紙吹雪なし
  }

  socket.on('view', (v) => {
    const first = !V;
    V = v;
    Z.applyDesign(v.design);
    Z.SFX_FILES = v.sounds || {};
    if (first) lastFxId = v.fx ? v.fx.id : 0;
    render();
    handleFx();
    handleMedia(first);
  });

  // ---------------------------------------------------------
  // 参照
  // ---------------------------------------------------------
  const P = (id) => V.participants.find((p) => p.id === id);
  const T = (id) => V.teams.find((t) => t.id === id);
  const C = (id) => V.characters.find((c) => c.id === id);
  const M = (id) => V.monsters.find((m) => m.id === id);
  const subjName = (g, sid) => (g && g.scope === 'team' ? (T(sid) || {}).name : (P(sid) || {}).name) || sid;
  const subjColor = (g, sid) => {
    if (g && g.scope === 'team') return (T(sid) || {}).color || '#3fa7ff';
    const p = P(sid);
    return (p && (T(p.teamId) || {}).color) || '#3fa7ff';
  };
  const setHTML = (el, html) => { if (el && el._h !== html) { el.innerHTML = html; el._h = html; } };

  // ---------------------------------------------------------
  // メイン描画
  // ---------------------------------------------------------
  function render() {
    const s = V.scene;
    const g = V.game;
    $('#hudLogo').textContent = V.design.logoText || 'LIVANT';
    $('#hudCode').textContent = g ? g.code : (s ? s.code || '' : '');
    $('#hudTitle').textContent = s ? (g ? `${g.title}${g.subtitle ? ' ｜ ' + g.subtitle : ''}` : s.title) : '';
    $('#hud').classList.toggle('hidden', !s || s.type === 'lobby' || (s.type === 'story' && s.effect === 'boot'));
    $('#paused').classList.toggle('hidden', !V.paused);
    const rh = V.rehearsal ? `REHEARSAL リハーサル中${V.rehearsal.speed > 1 ? ` ・ ${V.rehearsal.speed}倍速` : ''}` : '';
    setHTML($('#rehearsalBadge'), esc(rh));
    $('#rehearsalBadge').classList.toggle('hidden', !rh);

    // 進み具合（ゲーム中に何度も変わる）は枠だけ描き直す
    const stripHunt = (h) => h && { ...h, board: undefined, accusers: undefined, puzzles: (h.puzzles || []).map((q) => ({ ...q, solvedBy: undefined })) };
    const strip = (x) => x && { ...x, progress: undefined, race: undefined, hunt: stripHunt(x.hunt) };
    const key = JSON.stringify({
      s, ph: V.phase, q: V.qIndex, r: g ? g.revealIndex : null, l: V.lineIndex, rr: V.rankReveal, g: strip(g),
      ev: V.evidence.map((e) => e.id), d: V.design.logoText,
      sc: s && ['ranking', 'awards', 'ending'].includes(s.type) ? V.scores : null,
      people: s && ['vs', 'ranking', 'awards', 'ending'].includes(s.type) ? V.participants.map((p) => [p.id, p.name, p.avatar, p.photo, p.teamId]) : null,
      vv: videoVisible,
    });
    const main = $('#main');
    // 捜査が終わったら（締切・集計・次の場面）右下のお知らせを消す（結果の文字にかぶらないように）
    if (!(g && g.mode === 'hunt' && V.phase === 'play')) { const hp = $('#huntPops'); if (hp) hp.remove(); }
    if (key !== lastKey) {
      lastKey = key;
      main.innerHTML = renderScene();
      main._raceBuilt = false;
    }
    updateSlots();
    renderNavigator();
    syncBgVideo();
    syncRoll();
    confettiCheck();
    renderJoinCorner();
    const miss = s && s.videoMissing && !preview ? `VIDEO ${s.video} 未配置` : '';
    setHTML($('#missingBadge'), esc(miss));
    $('#missingBadge').classList.toggle('hidden', !miss);
  }

  // 本番の途中でスマホがつながらなくなったとき（URL が変わった）の「ログインし直す人はこちら」QR（右の真ん中）
  let joinCornerUrl = '';
  function renderJoinCorner() {
    const el = $('#joinCorner');
    if (!el) return;
    const url = V.joinQr && V.joinUrl ? V.joinUrl : '';
    el.classList.toggle('hidden', !url);
    if (url === joinCornerUrl) return;
    joinCornerUrl = url;
    setHTML(el, url ? `<div class="lbl">つながらない人は<br>読み直してね</div><img src="/api/qr.svg?text=${encodeURIComponent(url)}" alt="QR"><div class="sub">名前を選ぶだけ（COIN はそのまま）</div>` : '');
  }

  // ミッション中の背景動画（音なし・くり返し）。ストーリー動画を流している間は止める
  let bgvUrl = '';
  let bgvOffTimer = null;
  function syncBgVideo() {
    const el = $('#bgVideo');
    if (!el) return;
    const b = V.bgVideo && !videoVisible ? V.bgVideo : null;
    const url = b ? b.url : '';
    $('#stage').classList.toggle('has-bgv', !!url);
    if (b) document.documentElement.style.setProperty('--bgv-op', String(b.opacity));
    if (url !== bgvUrl) {
      bgvUrl = url;
      clearTimeout(bgvOffTimer);
      if (url) {
        if (el.getAttribute('src') !== url) el.src = url;
        el.classList.remove('off');
        const pr = el.play(); if (pr && pr.catch) pr.catch(() => {});
      } else {
        el.classList.add('off');
        // フェードアウトしてから止める（次の場面の動画とかぶらないように）
        bgvOffTimer = setTimeout(() => { if (!bgvUrl) { el.pause(); el.removeAttribute('src'); el.load(); } }, 900);
      }
    } else if (url && el.paused) {
      const pr = el.play(); if (pr && pr.catch) pr.catch(() => {});
    }
  }

  function renderScene() {
    const s = V.scene;
    if (!s) return '<div class="center-col"><div class="big-title">LIVANT</div></div>';
    switch (s.type) {
      case 'lobby': return renderLobby();
      case 'story': return renderStory(s);
      case 'vs': return renderVS(s);
      case 'game': return V.game ? renderGame(V.game) : '<div class="center-col"><div class="sub-title">ゲームが未設定です</div></div>';
      case 'evidence': return renderEvidence(s);
      case 'ranking': return renderRanking(s);
      case 'awards': return renderAwards(s);
      case 'break': return renderBreak(s);
      case 'ending': return renderEnding(s);
      default: return `<div class="center-col"><div class="big-title">${esc(s.title)}</div></div>`;
    }
  }

  function updateSlots() {
    setHTML($('[data-slot=lobby]'), V.scene && V.scene.type === 'lobby' && !V.scene.standby ? lobbySlot() : '');
    setHTML($('[data-slot=progress]'), progressSlot());
    setHTML($('[data-slot=submits]'), submitsSlot());
    if ($('.track')) updateRace();
    setHTML($('[data-slot=leader]'), leaderSlot());
    document.querySelectorAll('[data-slot=huntcount]').forEach((el) => setHTML(el, huntCountSlot()));
    setHTML($('[data-slot=huntboard]'), huntBoardSlot());
    vsJoinUpdate();
  }

  // ---------------------------------------------------------
  // ロビー
  // ---------------------------------------------------------
  function renderLobby() {
    const url = V.joinUrl || location.origin + '/play';
    // 開始前の待機：ロゴだけ（QR は Vol.1 のあとのログイン待機で出す）
    if (V.scene && V.scene.standby) {
      return `<div class="standby anim-up">
        <div class="logo-big">${esc(V.design.logoText || 'LIVANT')}</div>
        <div class="tagline">${esc(V.design.tagline || '')}</div>
        <div class="standby-msg">MISSION BRIEFING<br><b>まもなく開始</b></div>
      </div>`;
    }
    return `<div class="lobby">
      <div class="lobby-left anim-up">
        <div class="logo-big">${esc(V.design.logoText || 'LIVANT')}</div>
        <div class="tagline">${esc(V.design.tagline || '')}</div>
        <div class="qr-card"><img src="/api/qr.svg?text=${encodeURIComponent(url)}" alt="QR">
          <div class="url">${esc(url.replace(/^https?:\/\//, ''))}</div>
          <div class="hint">スマホで読み取ってエージェント登録</div></div>
      </div>
      <div class="lobby-right" data-slot="lobby"></div>
    </div>`;
  }
  function lobbySlot() {
    // ログイン人数はスマホを使う人だけ数える（子供・乳児はスマホを使わない）
    const comp = V.participants.filter((p) => p.phone !== false);
    const joined = comp.filter((p) => p.joined).length;
    return `<div class="lobby-count">AGENTS ONLINE <b>${joined}</b> / ${comp.length}</div>
      <div class="lobby-teams">${V.teams.map((t) => `
        <div class="lobby-team panel" style="--team:${esc(t.color)}">
          <h3>${Z.emblem(t)}${esc(t.name)}<small>${esc(t.unit || '')}</small></h3>
          ${V.participants.filter((p) => p.teamId === t.id).map((p) => `<div class="agent-chip ${p.joined || (p.phone === false && p.parentId && (P(p.parentId) || {}).joined) ? 'joined' : ''} ${p.phone === false ? 'nophone' : ''}">${Z.avatar(p)}${esc(p.name)}<small>${p.phone === false ? (p.role === 'child' ? 'JUNIOR' : '') : esc(p.agentId || '')}</small></div>`).join('')}
        </div>`).join('')}</div>`;
  }

  // ---------------------------------------------------------
  // ストーリー
  // ---------------------------------------------------------
  function renderStory(s) {
    if (videoVisible) return '';
    const ch = C(s.characterId);
    const lines = s.lines || [];
    if (s.effect === 'boot') {
      const out = lines.map((l, i) => `<div style="animation-delay:${0.3 + i * 0.9}s">&gt; ${esc(l)}</div>`).join('');
      return `<div class="story"><div class="boot">${out}<div class="bar"><i></i></div></div>
        <div class="boot-logo">${esc(V.design.logoText || 'LIVANT')}</div></div>`;
    }
    const idx = Math.min(V.lineIndex, Math.max(0, lines.length - 1));
    const prev = lines.slice(Math.max(0, idx - 2), idx);
    return `<div class="story ${esc(s.effect || '')}">
      ${s.effect === 'alert' ? '<div class="alert-head">⚠ EMERGENCY ⚠</div>' : ''}
      ${ch ? `<div>${Z.character(ch)}<div class="story-name">${esc(ch.name)}</div></div>` : ''}
      ${prev.length ? `<div class="story-prev">${prev.map(esc).join('<br>')}</div>` : ''}
      <div class="story-line" key="${idx}">${esc(lines[idx] || s.title)}</div>
    </div>`;
  }

  // ---------------------------------------------------------
  // VS
  // ---------------------------------------------------------
  function renderVS(s) {
    const parts = [];
    const join = !!(s && s.joinQr);
    V.teams.forEach((t, i) => {
      if (i) parts.push('<div class="vs-x">VS</div>');
      const members = V.participants.filter((p) => p.teamId === t.id && p.competing);
      parts.push(`<div class="vs-team" style="--team:${esc(t.color)};animation-delay:${i * 0.25}s">
        ${Z.emblem(t, 'vs-emblem')}
        <div class="vs-unit">${esc(t.unit || '')}</div>
        <div class="vs-name">${esc(t.name)}</div>
        <div class="vs-members">${members.map((p) => `<div class="vs-member" data-pid="${esc(p.id)}">${Z.avatar(p)}<span>${esc(p.name)}</span></div>`).join('')}</div>
      </div>`);
    });
    // ログイン＆部隊紹介：まだの人のために QR を出し、ログインした人から明るくなる
    const url = V.joinUrl || location.origin + '/play';
    const qr = join ? `<div class="vs-join anim-up"><div class="lbl">ログインはこちら</div><img src="/api/qr.svg?text=${encodeURIComponent(url)}" alt="QR"><div class="cnt" data-slot="vsjoin"></div></div>` : '';
    return `<div class="vs${join ? ' has-join' : ''}">${parts.join('')}</div>${qr}`;
  }
  function vsJoinUpdate() {
    const on = V.scene && V.scene.type === 'vs' && V.scene.joinQr;
    if (!on) return;
    const comp = V.participants.filter((p) => p.phone !== false);
    const n = comp.filter((p) => p.joined).length;
    setHTML($('[data-slot=vsjoin]'), `LOGIN <b>${n}</b> / ${comp.length}`);
    // QR はまだログインしていない人がいるときだけ（全員そろったら消す）
    const all = comp.length > 0 && n >= comp.length;
    const box = $('.vs-join');
    if (box) box.classList.toggle('hidden', all);
    const vs = $('.vs');
    if (vs) vs.classList.toggle('has-join', !all);
    for (const el of document.querySelectorAll('.vs-member[data-pid]')) {
      const p = P(el.dataset.pid);
      // スマホを使わない子供は、いっしょに参戦する大人がログインしたら明るくなる
      const par = p && p.phone === false && p.parentId ? P(p.parentId) : null;
      const off = !!(p && (p.phone !== false ? !p.joined : par && !par.joined));
      el.classList.toggle('off', off);
      if (!off) el.classList.add('on');
    }
  }

  // ---------------------------------------------------------
  // ゲーム
  // ---------------------------------------------------------
  function renderGame(g) {
    if (g.phase === 'intro') {
      if (videoVisible) return '';
      return `<div class="g-intro">
        <div class="titles anim-up">
          <div class="code-label">${esc(g.code)}</div>
          <div class="big-title">${esc(g.title)}</div>
          <div class="sub-title">${esc(g.subtitle || '')}</div>
          <div class="badges"><span class="badge gold">${g.scope === 'team' ? 'チーム戦' : '個人戦'}</span>
            <span class="badge">${g.mode === 'rush' ? 'スピード回答' : g.mode === 'sheet' ? 'まとめて回答' : g.mode === 'hunt' ? `謎 ${Math.max(0, g.questionCount - 1)} ＋ 告発` : `全${g.questionCount}問`}</span>
            ${g.timeLimit ? `<span class="badge">制限時間 ${Z.fmtTime(g.timeLimit)}</span>` : ''}</div>
          ${stepsHTML(g)}
          ${refHTML(g)}
        </div>
        <div class="rules panel anim-up" style="animation-delay:.2s"><h3>MISSION RULES</h3>
          <ol>${(g.rules || []).map((r, i) => `<li style="animation-delay:${0.4 + i * 0.12}s">${esc(r)}</li>`).join('')}</ol></div>
      </div>`;
    }
    if (g.mode === 'hunt') return renderHunt(g);
    // 「会場画面は指示とタイマーだけ」のゲーム（盤面・問題・答え合わせはスマホだけ）
    if (g.screenClockOnly && !['intro', 'result'].includes(g.phase)) return renderClockOnly(g);
    if (g.phase === 'memory' && g.memory) return g.memory.grid ? renderBoard(g) : renderMemory(g);
    if (g.phase === 'review' && g.review) return renderReview(g);
    // 事業部ごとに別問題を同時進行：会場画面は時計と手順だけ（問題・答えは映さない）
    if (g.divisional && g.phase === 'reveal' && (g.solutions || []).length) return renderSolutions(g);
    if (g.divisional && ['play', 'closed', 'reveal'].includes(g.phase)) return renderClockOnly(g);
    if (g.mode === 'rush') return renderRush(g);
    if (g.mode === 'sheet') return renderSheet(g);
    return renderHost(g);
  }

  // 手順（説明→捜索→答え など）。今の手順を強調
  function stepIndex(g) {
    const st = g.steps || [];
    return st.findIndex((x) => (x.phases && x.phases.includes(g.phase))
      || (x.q !== undefined && g.qIndex === x.q && !['intro', 'result'].includes(g.phase))
      || (x.set !== undefined && g.sets && g.sets.index === x.set && !['intro', 'result'].includes(g.phase)));
  }
  function stepsHTML(g, big = false) {
    const st = g.steps || [];
    if (!st.length) return '';
    const cur = stepIndex(g);
    return `<div class="steps ${big ? 'big' : ''}">${st.map((x, i) => `<div class="step ${i === cur ? 'now' : i < cur ? 'done' : ''}"><span class="n">${i + 1}</span><span class="lb">${esc(x.label)}</span><span class="sec">${Z.fmtTime(x.sec || 0)}</span></div>`).join('<span class="arrow">▶</span>')}</div>`;
  }
  const refHTML = (g) => (g.ref ? `<div class="ref-code">REF ${esc(g.ref)}</div>` : '');

  function renderClockOnly(g) {
    const divs = (g.divisions || []).map((d) => (d === 'Alliance' ? 'アライアンス' : d)).join('・');
    const st = g.sets;
    const isGrid = g.question && g.question.type === 'grid';
    const msg = g.phase === 'memory' ? 'スマホの盤面を覚えよう'
      : g.phase === 'question' && isGrid ? 'スマホの盤面のマスを、覚えたポケモンでうめよう'
      : g.phase === 'question' ? `スマホで答えよう${st && st.qInSet ? `（${st.qInSet} / ${st.size} 問目）` : ''}`
      : g.phase === 'review' ? '答え合わせ ・ スマホで確かめよう'
      : g.phase === 'play' ? (g.mode === 'rush' ? 'スマホに出る問題に答えよう' : g.hasTap ? 'スマホで右の絵の違いをタップしよう' : 'スマホで答えよう')
      : g.phase === 'closed' ? (g.mode === 'host' && !g.divisional ? 'もうすぐ次の問題' : 'TIME UP ・ 集計中')
      : g.mode === 'host' && !g.divisional ? 'もうすぐ次の問題' : '答え合わせ';
    const head = g.divisional ? `${divs} 同時進行 ・ 問題は各自のスマホに表示` : st ? '盤面と問題は、各自のスマホに表示' : '問題は各自のスマホに表示';
    // 小さな枠：MISSION 01（その場で判定）は各チームの絵と見つけた ○、MISSION 04 は盤面・問題・答え合わせ
    const live = tapLiveHTML(g) || memLiveHTML(g);
    if (live) {
      return `<div class="clock-only has-live ${live.kind}">
        <div class="co-main">
          <div class="co-div">${esc(live.kind === 'tap' ? `${divs} 同時進行` : head)}${st ? `<span class="co-set">SET ${st.index + 1} / ${st.count}${st.label ? ` ${esc(st.label)}` : ''}</span>` : ''}</div>
          <div class="co-clock" data-bigclock>--:--</div>
          <div class="co-msg">${esc(msg)}</div>
          ${live.kind === 'mem' ? stepsHTML(g) : ''}
        </div>
        ${live.html}
      </div>`;
    }
    return `<div class="clock-only">
      <div class="co-div">${esc(head)}${st ? `<span class="co-set">SET ${st.index + 1} / ${st.count}${st.label ? ` ${esc(st.label)}` : ''}</span>` : ''}</div>
      <div class="co-clock" data-bigclock>--:--</div>
      <div class="co-msg">${esc(msg)}</div>
      ${g.scope === 'individual' ? '<div class="co-kid">お子さんは、おうちの人など誰かと一緒にやってね</div>' : ''}
      ${stepsHTML(g, true)}
      ${refHTML(g)}
    </div>`;
  }
  const mmss = (sec) => `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
  // MISSION 01（その場で判定）：チームごとの絵（小さく）に、見つけた ○ だけ。見つけた数と「全部見つけた！」
  function tapLiveHTML(g) {
    const rows = g.tapInstant && Array.isArray(g.tapLive) ? g.tapLive : [];
    if (!rows.length) return null;
    // 同じ絵のチームが2つ以上あるときは、場所を出さない（ほかのチームのヒントにならないように）
    const same = {};
    rows.forEach((r) => { same[r.image] = (same[r.image] || 0) + 1; });
    const n = Z.now();
    const frames = rows.map((r) => {
      const tm = T(r.tid) || {};
      const marks = same[r.image] > 1 ? '' : (r.found || []).map((m) => `<span class="live-o${n - (m.at || 0) < 1800 ? ' new' : ''}" style="left:${m.x}%;top:${m.y}%"></span>`).join('');
      const cnt = (r.found || []).length;
      return `<div class="live-team${r.done ? ' done' : ''}" style="--team:${esc(tm.color || '#fff')}">
        <div class="lt-head">${tm.logo ? Z.emblem(tm) : '<span class="dot"></span>'}<b>${esc(tm.name || '')}</b><span class="lt-div">${esc(r.division === 'Alliance' ? 'アライアンス' : r.division || '')}</span>
          <span class="lt-n"><b>${cnt}</b> / ${r.total}</span></div>
        <div class="lt-pic" style="--ar:${1 / (r.aspect || 0.75)}"><img src="${esc(r.image)}" alt="">${marks}
          ${r.done ? `<div class="lt-done">全部見つけた！${r.sec != null ? `<small>${mmss(r.sec)}</small>` : ''}</div>` : ''}</div>
      </div>`;
    }).join('');
    return { kind: 'tap', html: `<div class="co-live tap">${frames}</div>` };
  }
  // MISSION 04：記憶タイムは盤面（スマホと同じ）、問題の時間は今の問題、答え合わせは正解の一覧
  function memLiveHTML(g) {
    if (!g.sets) return null;
    const img = (name) => (g.images && g.images[name]) || '';
    if (g.phase === 'memory' && g.memory && (g.memory.grid || []).length) {
      const grid = g.memory.grid;
      const cols = Math.max(1, ...grid.map((r) => r.length));
      const cells = grid.flatMap((r) => r.map((name) => `<div class="cell${img(name) ? ' has-img' : ''}">${img(name) ? `<img src="${esc(img(name))}" alt="">` : ''}<span>${esc(name)}</span></div>`)).join('');
      return { kind: 'mem', html: `<div class="co-live mem"><div class="cl-head"><span class="badge red">記憶タイム</span>この盤面を覚えよう（スマホと同じ）</div>
        <div class="board mini r${grid.length}" style="grid-template-columns:repeat(${cols},1fr)">${cells}</div></div>` };
    }
    if (['question', 'closed'].includes(g.phase) && g.question) {
      const q = g.question;
      const prompt = esc(String(q.prompt || '').replace(/^Q\d+\s*/, ''));
      if (q.type === 'grid' || !(q.options || []).length) {
        return { kind: 'mem', html: `<div class="co-live mem q"><div class="cl-head"><span class="badge gold">問題</span>${g.sets.qInSet ? `${g.sets.qInSet} / ${g.sets.size}` : ''}</div><div class="cl-prompt">${prompt}</div><div class="cl-note">スマホの盤面で答えよう</div></div>` };
      }
      const opts = q.options.map((o, i) => `<div class="cl-opt${img(o.text) ? ' has-img' : ''}"><span class="L">${Z.letter(i)}</span>${img(o.text) ? `<img src="${esc(img(o.text))}" alt="">` : ''}<span class="t">${esc(o.text)}</span></div>`).join('');
      return { kind: 'mem', html: `<div class="co-live mem q"><div class="cl-head"><span class="badge gold">問題</span>${g.sets.qInSet ? `${g.sets.qInSet} / ${g.sets.size}` : ''}</div><div class="cl-prompt">${prompt}</div>
        <div class="cl-opts n${q.options.length}">${opts}</div></div>` };
    }
    if (g.phase === 'review' && Array.isArray(g.review) && g.review.length) {
      const rows = g.review.map((q, i) => {
        const a = (q.options || [])[q.answer];
        return `<div class="cl-rv"><span class="n">Q${i + 1}</span><span class="p">${esc(String(q.prompt || '').replace(/^Q\d+\s*/, ''))}</span><span class="a">${a ? `${Z.letter(Number(q.answer))}. ${esc(a.text)}` : ''}</span></div>`;
      }).join('');
      return { kind: 'mem', html: `<div class="co-live mem rv"><div class="cl-head"><span class="badge gold">答え合わせ</span>正解はこちら</div><div class="cl-rvs">${rows}</div></div>` };
    }
    return null;
  }

  // 間違い探しの答え：事業部ごとの右の絵に、正解の場所（番号）と各チームの丸（チームの色）。見つけた数とポイント
  function renderSolutions(g) {
    const sols = g.solutions || [];
    const pics = sols.map((q) => {
      const aspect = q.aspect || 0.75;
      const spots = (q.spots || []).map((sp, i) => `<div class="spot sol" style="left:${sp.x}%;top:${sp.y}%;width:${sp.r * 2}%;height:${(sp.r * 2) / aspect}%;animation-delay:${i * 0.2}s"><b>${i + 1}</b></div>`).join('');
      const marks = q.teams.map((t) => (t.marks || []).map((m) => `<span class="team-mark" style="left:${m.x}%;top:${m.y}%;--team:${esc((T(t.tid) || {}).color || '#fff')}"></span>`).join('')).join('');
      const rows = q.teams.map((t) => {
        const tm = T(t.tid) || {};
        return `<div class="sol-team" style="--team:${esc(tm.color || '#fff')}">${tm.logo ? Z.emblem(tm) : '<span class="dot"></span>'}<b>${esc(tm.name || '')}</b><span class="n">${(t.hits || []).length} / ${(q.spots || []).length} か所</span><span class="pt">+${t.score} COIN</span></div>`;
      }).join('');
      return `<div class="sol-col"><div class="sol-head">${esc(q.division === 'Alliance' ? 'アライアンス' : q.division || '')} の絵</div>
        <div class="sol-pic"><div class="tap-img sol-img" style="--ar:${1 / aspect}"><img src="${esc(q.image2 || q.image)}" alt="">${spots}${marks}</div></div>
        <div class="sol-teams">${rows}</div></div>`;
    }).join('');
    const tr = g.teamRank || [];
    const rankStrip = tr.length ? `<div class="team-rank">${tr.map((r) => { const tm = T(r.sid) || {}; return `<div class="tr-item r${r.rank}" style="--team:${esc(tm.color || '#fff')}"><span class="rk">${r.rank}位</span>${tm.logo ? Z.emblem(tm) : ''}<b>${esc(tm.name || '')}</b><span class="n">${r.found}か所 ・ ${r.instant ? (r.sec != null ? `${r.done ? '全部 ' : ''}${mmss(r.sec)}` : '—') : r.auto ? '時間切れ' : r.sec != null ? mmss(r.sec) : '提出'}</span>${r.bonus ? `<span class="pt">ボーナス +${r.bonus}</span>` : ''}</div>`; }).join('')}</div>` : '';
    return `<div class="sol-wrap"><div class="code-label">ANSWER ・ 違いは全${(sols[0] && sols[0].spots || []).length}か所（1か所 ${sols[0] && sols[0].points || 10} COIN）${tr.length ? ' ・ チーム順位' : ''}</div>${rankStrip}<div class="sol-row">${pics}</div></div>`;
  }

  // 記憶ゲームの盤面（5行×6列・名前のみ・折り返し禁止）
  function renderBoard(g) {
    const grid = g.memory.grid || [];
    const cols = Math.max(1, ...grid.map((r) => r.length));
    return `<div class="board-wrap">
      <div class="board-head"><span class="badge red">記憶タイム</span><span class="set-no">SET ${g.sets ? g.sets.index + 1 : 1} / ${g.sets ? g.sets.count : 1}</span><span class="muted">名前と場所を覚えろ！</span></div>
      <div class="board" style="grid-template-columns:repeat(${cols},1fr)">${grid.flatMap((r, ri) => r.map((name, ci) => `<div class="cell${g.images && g.images[name] ? ' has-img' : ''}" style="animation-delay:${(ri * cols + ci) * 0.02}s">${g.images && g.images[name] ? `<img src="${esc(g.images[name])}" alt="">` : ''}<span>${esc(name)}</span></div>`)).join('')}</div>
    </div>`;
  }

  // 記憶ゲームの答え合わせ（セットの10問をまとめて表示）
  function renderReview(g) {
    const rows = g.review.map((q, i) => {
      const st = q.stats || { counts: [], subjects: {} };
      const total = Object.keys(st.subjects || {}).length;
      const ok = Object.values(st.subjects || {}).filter((r) => r.correct).length;
      return `<div class="rv-row panel" style="animation-delay:${i * 0.06}s"><span class="q-num">Q${i + 1}</span><span class="rv-q">${esc(q.prompt)}</span>
        <span class="rv-a">${Z.letter(Number(q.answer))}. ${esc((q.options[q.answer] || {}).text || '')}</span><span class="rv-c">${ok}/${total}</span></div>`;
    }).join('');
    return `<div class="review"><div class="board-head"><span class="badge gold">答え合わせ</span><span class="set-no">SET ${g.sets.index + 1} / ${g.sets.count}</span></div><div class="rv-list">${rows}</div></div>`;
  }

  function renderMemory(g) {
    const mons = (g.memory.monsterIds || []).map(M).filter(Boolean);
    return `<div class="memory">
      <div class="dex">${mons.map((m, i) => `<div class="dex-card panel" style="animation-delay:${i * 0.05}s">
        <div class="pic">${Z.monsterSVG(m)}</div>
        <div class="nm">${esc(m.name)}</div>
        <div class="tp"><span>${esc(m.type)}</span><span style="color:${esc(m.color)}">● ${esc(m.colorName || '')}</span></div>
      </div>`).join('')}</div>
      <div class="memory-side"><div class="badge red">記憶タイム</div><div>名前・色・タイプを<br>覚えろ！</div></div>
    </div>`;
  }

  function optionsHTML(q, stats, reveal) {
    const many = q.options.length > 4;
    const total = stats ? stats.counts.reduce((a, b) => a + b, 0) : 0;
    return `<div class="options ${many ? 'many' : ''} ${reveal ? 'reveal-mode' : ''}">${q.options.map((o, i) => {
      const cnt = stats ? stats.counts[i] || 0 : 0;
      const correct = reveal && Number(q.answer) === i;
      return `<div class="opt ${correct ? 'correct' : ''}" style="animation:fadeUp .5s ${i * 0.06}s both">
        <span class="l">${Z.letter(i)}</span>${o.image ? `<img src="${esc(o.image)}" alt="">` : ''}<span>${esc(o.text)}</span>
        ${reveal ? `<span class="cnt">${cnt}</span><span class="bar" style="width:${total ? (cnt / total) * 100 : 0}%"></span>` : ''}
      </div>`;
    }).join('')}</div>`;
  }

  function tapPairHTML(q, stats, reveal) {
    const aspect = q.aspect || 0.75;
    const spots = reveal && q.spots ? q.spots.map((sp, i) => `<div class="spot" style="left:${sp.x}%;top:${sp.y}%;width:${sp.r * 2}%;height:${(sp.r * 2) / aspect}%;animation-delay:${i * 0.25}s"><span>${esc(sp.label || '')}</span></div>`).join('') : '';
    return `<div class="tap-pair" style="--ar:${1 / aspect}">
      <div class="tap-img"><img src="${esc(q.image)}" alt=""><span class="lbl">BEFORE</span></div>
      <div class="tap-img"><img src="${esc(q.image2 || q.image)}" alt=""><span class="lbl">AFTER</span>${spots}</div>
    </div>`;
  }

  function renderHost(g) {
    const q = g.question;
    if (!q) return '<div class="center-col"><div class="sub-title">問題がありません</div></div>';
    const reveal = (g.phase === 'reveal' || g.phase === 'result') && !g.secretAnswer;
    if (g.phase === 'result') return g.secretAnswer ? renderSecretDone(g) : renderResults(g);
    const stats = g.stats;
    let footer = '<div class="progress" data-slot="progress"></div>';
    if (reveal && stats) {
      const correct = Object.entries(stats.subjects).filter(([, r]) => r.correct).map(([sid]) => sid);
      footer = `<div class="correct-list"><span class="lbl">CORRECT</span>${correct.length ? correct.map((sid) => g.scope === 'team'
        ? `<span class="team-pill" style="--team:${esc(subjColor(g, sid))}">${esc(subjName(g, sid))}</span>`
        : `${Z.avatar(P(sid))}<span>${esc(subjName(g, sid))}</span>`).join('') : '<span class="muted">正解者なし</span>'}</div>`;
      // 早押しボーナス：いちばん早く正解したチーム（人）
      if (g.fast) {
        footer += `<div class="fast-chip anim-up"><span class="bolt">⚡</span>いちばん早く正解<span class="team-pill" style="--team:${esc(subjColor(g, g.fast.sid))}">${esc(subjName(g, g.fast.sid))}</span>
          ${g.fast.sec != null ? `<span class="sec">${g.fast.sec}秒</span>` : ''}<b>+${g.fast.bonus} COIN</b></div>`;
      }
    }
    // FINAL MISSION：手がかり（clue）と容疑者ボードのある問題は、左に手がかりと選択肢・右に容疑者
    if (q.clue || (g.suspects || []).length) return renderCase(g, q, reveal, footer, stats);
    return `<div class="q-wrap">
      <div class="q-head anim-up"><div class="q-num">${g.sets && g.sets.qInSet ? `<small class="muted">SET ${g.sets.index + 1}/${g.sets.count}</small> Q${g.sets.qInSet}<span class="muted">/${g.sets.size}</span>` : `Q${g.qIndex + 1}<span class="muted">/${g.questionCount}</span>`}</div><div class="q-prompt">${esc(q.prompt)}</div></div>
      ${q.hasKidCard && !reveal ? '<div><span class="kid-banner">👀 演者のジェスチャーをよく見て！</span></div>' : ''}
      <div class="q-body">
        ${q.type === 'tap' ? tapPairHTML(q, stats, reveal) : `${q.image ? `<div class="q-image" style="background-image:url('${esc(q.image)}')"></div>` : ''}${q.type === 'text' ? `<div class="center-col">${reveal ? `<div class="sub-title">${esc(q.answer)}</div>` : `<div class="big-title" style="font-size:150px;line-height:1">？</div><div class="sub-title">自分のスマホに答えを入力${g.secretAnswer ? '<br><span class="muted" style="font-size:.7em">決定できるのは1回だけ ・ 答えはこのあとの映像で</span>' : ''}</div>`}</div>` : optionsHTML(q, stats, reveal)}`}
      </div>
      ${reveal && q.explanation ? `<div class="explain">${esc(q.explanation)}</div>` : ''}
      <div class="q-foot">${footer}</div>
      ${g.phase === 'closed' && !g.drumroll ? '<div class="stamp">締切</div>' : ''}
      ${drumrollHTML(g)}
    </div>`;
  }

  function suspectBoard(g) {
    const sus = (g.suspects || []).map(C).filter(Boolean);
    if (!sus.length) return '';
    const cleared = g.cleared || [];
    const allClear = sus.every((c) => cleared.includes(c.id));
    return `<div class="case-side panel"><h3>SUSPECTS</h3><div class="case-sus">${sus.map((c) => `<div class="cs ${cleared.includes(c.id) ? 'clear' : ''}">${Z.character(c)}<div class="nm">${esc(c.name)}</div><small>${esc(c.role || '')}</small>${cleared.includes(c.id) ? '<span class="shiro">シロ</span>' : ''}</div>`).join('')}
      ${allClear ? '<div class="cs unknown"><div class="char-face">？</div><div class="nm">真犯人は…？</div><small>SYS-0318</small></div>' : ''}</div></div>`;
  }
  // 正解発表のときの AIハヤト のひとこと（あとで読み返すと…）
  function asideHTML(text) {
    const h = C('hayato');
    return `<div class="case-aside anim-up">${h ? Z.character(h) : ''}<div class="bubble"><b>${esc(h ? h.name : 'AIハヤト')}</b>${esc(text)}</div></div>`;
  }
  function renderCase(g, q, reveal, footer, stats) {
    return `<div class="case-wrap${g.drumroll ? ' is-rolling' : ''}">
      <div class="case-main">
        <div class="q-head anim-up"><div class="q-num">Q${g.qIndex + 1}<span class="muted">/${g.questionCount}</span></div><div class="q-prompt">${esc(q.prompt)}</div></div>
        ${q.clue && !reveal ? `<div class="case-clue anim-up"><div class="clue-h">🔎 手がかり</div>${esc(q.clue)}</div>` : ''}
        ${optionsHTML(q, stats, reveal)}
        ${reveal && q.explanation ? `<div class="case-explain anim-up">${esc(q.explanation)}</div>` : ''}
        ${reveal && q.aside ? asideHTML(q.aside) : ''}
        <div class="q-foot">${footer}</div>
      </div>
      ${suspectBoard(g)}
      ${g.phase === 'closed' && !g.drumroll ? '<div class="stamp">締切</div>' : ''}
      ${drumrollHTML(g)}
    </div>`;
  }
  // 正解発表の前のドラムロール：「正解は……」を出し、選択肢を順番に光らせる
  function drumrollHTML(g) {
    if (!g.drumroll) return '';
    return `<div class="drumroll-ov" style="--dr:${Number(g.drumroll.sec) || 4}s"><div class="dr-box"><div class="dr-icon">🥁</div><div class="dr-txt">正解は……</div><div class="dr-bar"><i></i></div></div></div>`;
  }

  function progressSlot() {
    const g = V.game;
    if (!g || !g.progress) return '';
    const pr = g.progress;
    if (g.mode === 'sheet') return '';
    const list = g.scope === 'team'
      ? V.teams.map((t) => `<span class="team-pill ${pr.subjects.includes(t.id) ? '' : 'wait'}" style="--team:${esc(t.color)}">${Z.emblem(t)}${esc(t.name)}${pr.subjects.includes(t.id) ? ' ✓' : ''}</span>`).join('')
      : pr.subjects.map((sid) => Z.avatar(P(sid))).join('');
    return `<div style="display:flex;align-items:center;gap:24px"><span>回答 <b>${pr.answered}</b> / ${pr.total}</span><span class="answered-list">${list}</span></div>`;
  }

  // ---- sheet（まとめて回答） ----
  function renderSheet(g) {
    if (g.phase === 'result') return renderResults(g);
    if (g.phase === 'reveal') return renderSheetReveal(g);
    const qs = g.questions || [];
    const tapQ = qs.find((q) => q.type === 'tap');
    let left;
    if (tapQ) {
      left = `<div class="q-wrap"><div class="q-prompt anim-up">${esc(tapQ.prompt)}</div>${tapPairHTML(tapQ, null, false)}</div>`;
    } else {
      left = `<div class="sheet-qs">${qs.map((q, i) => `<div class="sheet-q panel anim-up" style="animation-delay:${i * 0.08}s"><span class="q-num">Q${i + 1}</span><span>${esc(q.prompt.replace(/^Q\d+\s*/, ''))}</span><span class="pts">${q.points ? q.points + ' COIN' : ''}</span></div>`).join('')}</div>`;
    }
    const suspects = (g.suspects || []).map(C).filter(Boolean);
    const right = `<div class="side-box panel">
        ${suspects.length ? `<h3>SUSPECTS</h3><div class="suspects">${suspects.map((c) => `<div class="suspect">${Z.character(c)}<div>${esc(c.name)}</div><small>${esc(c.role || '')}</small></div>`).join('')}</div>` : ''}
        ${g.showEvidence ? `<h3>捜査資料</h3><div class="ev-strip">${V.evidenceIds.map((id) => { const e = V.evidence.find((x) => x.id === id); return `<span class="ev-chip ${e ? '' : 'locked'}">${esc(id.replace(/^E-/, ''))}${e ? ' ' + esc(e.title) : ''}</span>`; }).join('')}</div>` : ''}
        <h3>SUBMISSION</h3><div data-slot="submits"></div>
        ${g.phase === 'closed' ? '<div class="badge red" style="text-align:center">締切</div>' : ''}
      </div>`;
    return `<div class="sheet-play">${left}${right}</div>`;
  }
  function submitsSlot() {
    const g = V.game;
    if (!g || g.mode !== 'sheet' || !['play', 'closed'].includes(g.phase)) return '';
    const subs = g.progress ? g.progress.subjects : [];
    if (g.scope === 'team') {
      return V.teams.map((t) => `<div class="submit-row ${subs.includes(t.id) ? 'done' : ''}" style="--team:${esc(t.color)}">${Z.emblem(t)}${esc(t.name)}<span class="st">${subs.includes(t.id) ? 'SUBMITTED ✓' : 'THINKING…'}</span></div>`).join('');
    }
    return `<div class="progress">提出 <b>${subs.length}</b> / ${g.progress ? g.progress.total : 0}</div>`;
  }
  function renderSheetReveal(g) {
    const idx = g.revealIndex;
    const q = (g.questions || [])[idx];
    const st = (g.revealTable || [])[idx];
    if (!q || !st) return '';
    let answerText = '';
    if (q.type === 'choice') answerText = `${Z.letter(Number(q.answer))}. ${(q.options[q.answer] || {}).text || ''}`;
    else if (q.type === 'text') answerText = q.answer;
    const subjects = g.scope === 'team' ? V.teams.map((t) => t.id) : Object.keys(st.subjects);
    const rows = subjects.map((sid, i) => {
      const r = st.subjects[sid];
      let ans = '未回答';
      if (r && q.type === 'choice' && Number.isInteger(r.value)) ans = `${Z.letter(r.value)}. ${(q.options[r.value] || {}).text || ''}`;
      if (r && q.type === 'tap') ans = `発見 ${r.hits ? r.hits.length : 0} / ${q.spotsCount}`;
      if (r && q.type === 'text') ans = r.value;
      const ok = r && (q.type === 'tap' ? r.score > 0 : r.correct);
      return `<div class="team-res panel" style="--team:${esc(subjColor(g, sid))};animation-delay:${0.6 + i * 0.25}s">
        <span class="mark ${ok ? 'ok' : 'ng'}">${ok ? '◯' : '×'}</span>
        <span>${esc(subjName(g, sid))}<span class="ans">${esc(ans)}</span></span>
        <span class="pts">${r && r.score ? '+' + r.score : '0'}</span></div>`;
    }).join('');
    return `<div class="reveal-q">
      <div class="q-head anim-up"><div class="q-num">Q${idx + 1}<span class="muted">/${g.questionCount}</span></div><div class="q-prompt">${esc(q.prompt.replace(/^Q\d+\s*/, ''))}</div></div>
      ${q.type === 'tap' ? tapPairHTML(q, st, true) : `<div class="reveal-answer panel"><small>ANSWER ${q.points ? '・ ' + q.points + ' COIN' : ''}</small>${esc(answerText)}</div>`}
      ${q.explanation ? `<div class="explain">${esc(q.explanation)}</div>` : ''}
      <div class="team-results">${rows}</div>
    </div>`;
  }

  // ---- rush（ハテナボックス・ラリー） ----
  function renderRush(g) {
    if (g.phase === 'result') return renderResults(g);
    return `<div class="race">
      <div class="track panel"></div>
      <div class="leader panel"><h3>${g.phase === 'closed' ? 'FINISH!' : 'LIVE RANKING'}</h3><div data-slot="leader"></div>
        ${g.phase === 'play' ? '<div style="text-align:center;margin-top:auto"><span class="qbox">?</span></div>' : ''}
        ${g.phase === 'closed' ? '<div class="badge red" style="text-align:center;margin-top:auto">TIME UP</div>' : ''}</div>
    </div>`;
  }
  function updateRace() {
    const g = V.game;
    const track = $('.track');
    if (!g || !g.race || !track) return;
    const goal = Math.max(1, g.goal || 10, ...g.race.map((r) => r.correct));
    const order = V.participants.filter((p) => g.race.some((r) => r.pid === p.id)).map((p) => p.id);
    if (track._order !== order.join(',')) {
      track._order = order.join(',');
      track.innerHTML = order.map((pid) => {
        const p = P(pid);
        const t = T(p.teamId) || {};
        return `<div class="lane" data-pid="${esc(pid)}"><div class="who">${Z.avatar(p)}<span>${esc(p.name)}</span></div>
          <div class="kart" style="--team:${esc(t.color || '#3fa7ff')}"><span class="car">🏎️</span><span class="num">0</span></div></div>`;
      }).join('');
    }
    for (const r of g.race) {
      const lane = track.querySelector(`[data-pid="${CSS.escape(r.pid)}"]`);
      if (!lane) continue;
      const kart = lane.querySelector('.kart');
      const pct = Math.min(100, (r.correct / goal) * 100);
      const prev = Number(kart.dataset.c || 0);
      kart.style.left = `calc((100% - 120px) * ${pct / 100})`;
      kart.querySelector('.num').textContent = r.correct;
      if (r.correct > prev) { kart.classList.remove('boost'); void kart.offsetWidth; kart.classList.add('boost'); }
      kart.dataset.c = r.correct;
    }
  }
  function leaderSlot() {
    const g = V.game;
    if (!g || g.mode !== 'rush' || !g.race) return '';
    let rank = 0; let last = null;
    return g.race.slice(0, 8).map((r, i) => {
      if (r.correct !== last) { rank = i + 1; last = r.correct; }
      const p = P(r.pid) || {};
      return `<div class="leader-row"><span class="rk">${rank}</span>${Z.avatar(p)}<span>${esc(p.name)}</span><span class="sc">${r.correct}</span></div>`;
    }).join('');
  }

  // ---- FINAL MISSION（謎解き捜査）：大きな地図・時計・みんなの進み具合（だれが何問解いたか・告発した順） ----
  function renderHunt(g) {
    const H = g.hunt || {};
    if (g.phase === 'result' || g.phase === 'reveal') {
      return `<div class="hunt-done">
        <div class="code-label">CASE CLOSED</div><div class="big-title" style="font-size:96px">捜査終了</div>
        <div class="sub-title"><span data-slot="huntcount"></span></div>
        <div class="hd-puzzles">${(H.puzzles || []).map((q) => `<div class="hd-q"><span class="n">謎 ${q.no}</span><b>${esc(q.title)}</b><span class="c">${q.solvedBy} ${H.scope === 'team' ? 'チーム' : '人'}が解決</span></div>`).join('')}</div>
        <div class="sub-title muted">黒幕の正体は――このあとの映像で</div></div>`;
    }
    const team = H.scope === 'team';
    const msg = g.phase === 'closed' ? 'TIME UP ・ 捜査終了'
      : team ? 'スマホの「地図」「資料」で手がかりを集め、チームで6つの謎を解け！ スマホで調べても、自分のスマホの AI に質問してもOK。全部解いたら代表者が黒幕を告発（チームで1回だけ）'
        : 'スマホの「地図」「資料」で手がかりを集め、6つの謎を解け！ 全部解いたら黒幕を告発（1回だけ）';
    const banner = g.phase !== 'play' ? ''
      : H.lastChance ? `<div class="hunt-ban last">⏰ 残りわずか ・ 謎が残っていても、${team ? '代表者が' : 'だれでも'}告発できる！</div>`
        : H.hints ? `<div class="hunt-ban">💡 ヒント ${H.hints} / ${(H.hintAt || []).length} 解禁中</div>` : '';
    return `<div class="hunt-live">
      <div class="hl-map panel"><div class="hl-title">${esc((H.map && H.map.title) || '会場フロアマップ')}</div>${Z.caseMap(H.map, { big: true })}
        <div class="hl-legend">💻 景品管理システムの端末　📷 カメラ　①〜⑩ くわしい情報はスマホで</div></div>
      <div class="hl-side">
        <div class="hl-clock panel"><div class="co-clock" data-bigclock>--:--</div><div class="hl-count" data-slot="huntcount"></div></div>
        ${banner}
        <div class="hl-msg">${esc(msg)}</div>
        <div class="hl-board panel" data-slot="huntboard"></div>
      </div>
    </div>`;
  }
  function huntCountSlot() {
    const g = V.game;
    const H = g && g.mode === 'hunt' ? g.hunt : null;
    if (!H) return '';
    const n = (H.board || []).length;
    const done = (H.board || []).filter((b) => b.solved >= H.total).length;
    const u = H.scope === 'team' ? 'チーム' : '人';
    return `告発 <b class="gold">${(H.accusers || []).length}</b> / ${n} ${u} ・ 全部解いた <b class="gold">${done}</b> ${u}`;
  }
  function huntBoardSlot() {
    const g = V.game;
    const H = g && g.mode === 'hunt' ? g.hunt : null;
    if (!H) return '';
    const board = H.board || [];
    if (H.scope === 'team') {
      // チーム戦：チームごとに、謎1〜6の ◯（解いた謎の場所に）と告発の順番
      return board.map((b) => {
        const t = T(b.sid) || {};
        const done = new Set(b.done || []);
        const dots = (H.puzzles || []).map((q) => `<i class="${done.has(q.id) ? 'on' : ''}">${q.no}</i>`).join('');
        const state = b.accused ? `<span class="ac">告発 #${b.accused}</span>` : b.solved >= H.total ? '<span class="al">全部解いた！</span>' : `<span class="ct">${b.solved} / ${H.total}</span>`;
        return `<div class="hb-team big${b.accused ? ' acc' : b.solved >= H.total ? ' all' : ''}" style="--team:${esc(t.color || '#c9a45c')}">
          <div class="hb-th">${Z.emblem(t)}<span class="tn">${esc(t.name || '')}</span>${state}</div>
          <div class="hb-dots">${dots}</div></div>`;
      }).join('');
    }
    return V.teams.map((t) => {
      const rows = board.filter((b) => (P(b.pid) || {}).teamId === t.id);
      if (!rows.length) return '';
      return `<div class="hb-team" style="--team:${esc(t.color || '#c9a45c')}"><div class="hb-th">${Z.emblem(t)}${esc(t.name)}</div>
        ${rows.map((b) => {
          const p = P(b.pid) || {};
          const dots = Array.from({ length: H.total || 0 }, (_, i) => `<i class="${i < b.solved ? 'on' : ''}"></i>`).join('');
          return `<div class="hb-row${b.accused ? ' acc' : b.solved >= H.total ? ' all' : ''}">${Z.avatar(p)}<span class="nm">${esc(p.name || '')}</span><span class="dots">${dots}</span>${b.accused ? `<span class="ac">告発 #${b.accused}</span>` : ''}</div>`;
        }).join('')}</div>`;
    }).join('');
  }
  // 会場画面の右下に小さく出すお知らせ（告発した・全部解いた・ヒント解禁）
  function huntPop(html, color) {
    // 地図の左下に出す（右の進み具合にかぶらないように）。たくさん来たら古いものから消す（最大3つ）
    if (!V || V.phase !== 'play') return;
    let box = $('#huntPops');
    if (!box) { box = document.createElement('div'); box.id = 'huntPops'; $('#stage').appendChild(box); }
    while (box.children.length >= 3) box.firstElementChild.remove();
    const el = document.createElement('div');
    el.className = 'entry-mini hunt-pop';
    el.style.setProperty('--team', color || '#c9a45c');
    el.innerHTML = html;
    box.appendChild(el);
    setTimeout(() => el.classList.add('out'), 4200);
    setTimeout(() => el.remove(), 4800);
  }

  // ---- 答えを伏せたゲーム（犯人の特定）：答えは次の映像で ----
  function renderSecretDone(g) {
    const pr = g.progress || { answered: 0, total: 0 };
    return `<div class="center-col"><div class="code-label">ANSWERS LOCKED</div><div class="big-title" style="font-size:96px">回答締切</div>
      <div class="sub-title">回答 <b class="gold">${pr.answered}</b> / ${pr.total} 人</div><div class="sub-title muted">黒幕の正体は――このあとの映像で</div></div>`;
  }

  // ---- 結果 ----
  function renderResults(g) {
    const rows = g.results || [];
    const ev = (g.unlockEvidence || []).map((id) => V.evidence.find((e) => e.id === id)).filter(Boolean);
    const isTap = g.mode === 'sheet' && (g.hasTap || (g.questions || []).some((q) => q.type === 'tap'));
    const list = rows.slice(0, 10).map((r, i) => {
      const name = subjName(g, r.subject);
      const sub = (g.mode === 'rush' ? `正解 ${r.correct}` : g.sets ? `正解 ${r.partial}` : g.totalPoints ? `正解 ${r.correct}/${g.questionCount}` : isTap ? `発見 ${r.partial}` : `正解 ${r.correct}/${g.questionCount}`) + (r.bonus ? ` ・ 順位ボーナス +${r.bonus}` : '');
      return `<div class="res-row panel ${r.rank === 1 ? 'top1' : ''}" style="--team:${esc(subjColor(g, r.subject))};animation-delay:${(rows.length - i) * 0.12}s">
        <span class="rk">${r.rank}</span>${g.scope === 'team' ? '' : Z.avatar(P(r.subject))}<span>${esc(name)} <span class="sub">${esc(sub)}</span></span><span class="sc">+${r.coins} COIN</span></div>`;
    }).join('') || '<div class="muted" style="font-size:30px">回答がありませんでした</div>';
    return `<div class="results">
      <div class="res-list"><div class="code-label" style="margin-bottom:10px">RESULT</div>${list}</div>
      <div class="res-side">
        <div class="big-title" style="font-size:80px">MISSION<br>CLEAR</div>
        ${refHTML(g)}
        ${ev.length ? `<div class="panel" style="padding:24px"><div class="code-label" style="font-size:22px">EVIDENCE ACQUIRED</div>${ev.map((e) => `<div style="font-size:30px;font-weight:800;margin-top:10px"><span class="gold mono">${esc(e.id)}</span> ${esc(e.title)}</div><div class="muted" style="font-size:22px">${esc(String(e.detail || '').split('\n')[0])} ・ 内容はスマホで</div>`).join('')}</div>` : ''}
      </div>
    </div>`;
  }

  // ---------------------------------------------------------
  // 証拠ファイル
  // ---------------------------------------------------------
  function renderEvidence(s) {
    const ids = (s.evidenceIds && s.evidenceIds.length ? s.evidenceIds : V.evidenceIds).slice(0, 8);
    return `<div class="evidence-grid">${ids.map((id, i) => {
      const e = V.evidence.find((x) => x.id === id);
      if (!e) return `<div class="ev-card locked" style="animation-delay:${i * 0.12}s"><div class="eid">${esc(id)}</div><div class="et">CLASSIFIED</div></div>`;
      return `<div class="ev-card" style="animation-delay:${i * 0.12}s"><div class="eid">${esc(e.id)}</div><div class="et">${esc(e.title)}</div>
        ${e.imageUrl ? `<img src="${esc(e.imageUrl)}" alt="">` : ''}<div class="ed">${esc(e.detail)}</div><div class="es">入手：${esc(e.source || '')}</div></div>`;
    }).join('')}</div>`;
  }

  // ---------------------------------------------------------
  // WANTED ランキング
  // ---------------------------------------------------------
  function renderRanking(s) {
    const type = s.rankingType || 'individual';
    let list = type === 'team' ? V.scores.teams : type === 'junior' ? V.scores.junior : V.scores.individual;
    if (Number(s.topN) > 0) list = list.slice(0, Number(s.topN));
    const n = list.length;
    // 順番に公開：1位から（上から）。場面の設定で revealOrder: 'bottom' のときだけ最下位から
    const fromBottom = s.revealOrder === 'bottom';
    const revealed = (i) => !s.stepReveal || (fromBottom ? i >= n - V.rankReveal : i < V.rankReveal);
    const justNow = (i) => s.stepReveal && i === (fromBottom ? n - V.rankReveal : V.rankReveal - 1);
    const asCoins = Z.bountyIsCoins(V.meta.wantedRate);
    const head = `<div class="wanted-head"><h2>${type === 'team' ? 'UNIT RANKING' : 'WANTED'}</h2><span class="badge gold">${esc(s.label || s.title)}</span>
      ${type !== 'team' && !asCoins ? `<span class="muted mono" style="font-size:22px">1 COIN = ${Z.fmtBounty(1, V.meta.wantedRate, V.meta.wantedUnit)}</span>` : ''}</div>`;
    if (type === 'team') {
      const max = Math.max(1, ...list.map((r) => r.score));
      return `<div class="wanted-wrap">${head}<div class="team-rank">${list.map((r, i) => {
        const t = T(r.tid) || {};
        const show = revealed(i);
        const h = show ? 90 + (r.score / max) * 280 : 90; // 紋章の分だけ低く（1080px に収まる高さ）
        return `<div class="team-col ${show ? '' : 'hidden-t'}" style="--team:${esc(t.color)};order:${i === 0 ? 2 : i === 1 ? 1 : 3}">
          <div class="trk">${show ? r.rank + '位' : '?'}</div>${Z.emblem(t, 't-emblem')}<div class="tu">${esc(t.unit || '')}</div><div class="tn">${esc(t.name)}</div>
          <div class="bar" style="height:${h}px">${show ? esc(r.score) : ''}</div></div>`;
      }).join('')}</div><div class="muted" style="text-align:center;font-size:20px">${V.meta.teamScoreMode === 'sum' ? 'メンバー個人COINの合計' : 'メンバー個人COINの平均'}＋チーム獲得COIN</div></div>`;
    }
    const cols = n <= 3 ? 3 : n <= 5 ? n : n <= 8 ? 4 : n <= 12 ? 6 : 8;
    const rows = Math.ceil(n / cols) || 1;
    const pw = Math.min(360, (1760 - (cols - 1) * 22) / cols, ((800 - (rows - 1) * 22) / rows) * 0.62);
    const fs = (k) => Math.round(pw * k);
    const posters = list.map((r, i) => {
      const p = P(r.pid) || {};
      const show = revealed(i);
      if (!show) return `<div class="poster hidden-p" style="width:${pw}px"><div class="rk">${r.rank}</div><div class="w" style="font-size:${fs(0.15)}px">WANTED</div><div class="pic">?</div><div class="nm" style="font-size:${fs(0.09)}px">？？？</div></div>`;
      return `<div class="poster ${r.rank === 1 ? 'r1' : ''} ${justNow(i) ? 'flip' : ''}" style="width:${pw}px">
        <div class="rk">${r.rank}</div>
        <div class="w" style="font-size:${fs(0.15)}px">WANTED</div>
        <div class="pic">${p.photo ? `<div class="avatar photo" style="background-image:url('${esc(p.photo)}')"></div>` : `<span class="avatar ${p.avatar ? 'emoji' : 'initial'}" style="font-size:${fs(p.avatar ? 0.3 : 0.26)}px">${esc(p.avatar || Z.initial(p))}</span>`}</div>
        <div class="nm" style="font-size:${fs(0.1)}px">${esc(p.name)}</div>
        <div class="bounty" style="font-size:${fs(0.085)}px">${s.hideValues ? '???' : esc(Z.fmtBounty(r.coins, V.meta.wantedRate, V.meta.wantedUnit))}</div>
        <div class="coins" style="font-size:${fs(0.05)}px">${s.hideValues || asCoins ? '' : r.coins + ' COIN ・ '}${esc(p.agentId || '')}</div>
      </div>`;
    });
    return `<div class="wanted-wrap">${head}<div class="wanted-grid" style="grid-template-columns:repeat(${cols}, ${pw}px)">${posters.join('')}</div></div>`;
  }

  // ---------------------------------------------------------
  // 表彰
  // ---------------------------------------------------------
  function renderAwards(s) {
    const ind = V.scores.individual;
    const top = [ind[1], ind[0], ind[2]];
    const cls = ['p2', 'p1', 'p3'];
    const pod = top.map((r, i) => {
      if (!r) return '<div class="pod"></div>';
      const p = P(r.pid) || {};
      return `<div class="pod ${cls[i]}" style="animation-delay:${[0.6, 1.2, 0][i]}s">${Z.avatar(p)}<div class="nm">${esc(p.name)}</div>
        <div class="gold mono" style="font-size:26px">${r.coins} COIN${Z.bountyIsCoins(V.meta.wantedRate) ? '' : ' ・ ' + esc(Z.fmtBounty(r.coins, V.meta.wantedRate, V.meta.wantedUnit))}</div>
        <div class="block">${r.rank}</div></div>`;
    }).join('');
    const team = V.scores.teams[0] ? T(V.scores.teams[0].tid) : null;
    const jr = V.scores.junior[0] ? P(V.scores.junior[0].pid) : null;
    const cards = [];
    if (team) cards.push(`<div class="award-card panel" style="border-color:${esc(team.color)}"><div class="al">BEST UNIT</div><div class="an">${Z.emblem(team)}${esc(team.name)}</div></div>`);
    if (jr) cards.push(`<div class="award-card panel"><div class="al">JUNIOR AGENT AWARD</div><div class="an">${esc(jr.name)}</div></div>`);
    for (const a of s.specialAwards || []) cards.push(`<div class="award-card panel"><div class="al">SPECIAL</div><div class="an">${esc(a)}</div></div>`);
    return `<div class="awards"><div class="center-col" style="height:auto"><div class="code-label">AWARD CEREMONY</div></div>
      <div class="podium">${pod}</div><div class="award-row">${cards.join('')}</div></div>`;
  }

  // ---------------------------------------------------------
  // 休憩・幕間（再開までのカウントダウン）
  // ---------------------------------------------------------
  function renderBreak(s) {
    const ch = C(s.characterId);
    return `<div class="center-col break-scene anim-up">
      ${ch ? `<div>${Z.character(ch)}</div>` : ''}
      <div class="code-label">${esc(s.code || 'BREAK')}</div>
      <div class="big-title">${esc(s.title)}</div>
      ${s.message ? `<div class="sub-title">${esc(s.message)}</div>` : ''}
      ${s.showClock !== false && Number(s.duration) > 0 ? '<div class="break-clock"><small>再開まで</small><b data-breakclock>--:--</b></div>' : ''}
      ${V.nextScene ? `<div class="break-next">NEXT ▶ ${esc(V.nextScene.title)}</div>` : ''}
    </div>`;
  }

  // ---------------------------------------------------------
  // エンディング
  // ---------------------------------------------------------
  // エンディング：黒い画面に文字が下から上へ流れるエンドロール。曲の長さに合わせて流し、最後のメッセージで止まる
  function renderEnding(s) {
    if (videoVisible) return '';
    // 順位（部隊・個人）はエンディングのあとで発表するので、ここには出さない
    const row = (role, name) => `<div class="cr-row"><span class="cr-role">${esc(role)}</span><span class="cr-name">${esc(name)}</span></div>`;
    const missions = (V.gamesSummary || []).map((g) => row(g.code, g.title)).join('');
    // 前の FINAL MISSION の容疑者（景品管理スタッフ・中倉）はキャストに出さない（中倉は AGENTS に名前が出る）
    const cast = V.characters.filter((c) => !['prize_staff', 'nakakura'].includes(c.id)).map((c) => row(c.role || 'CAST', c.name)).join('');
    const teams = V.teams.map((t) => {
      const members = V.participants.filter((p) => p.teamId === t.id)
        .map((p) => `<p>${esc(p.name)}${t.leaderId === p.id ? '<small>LEADER</small>' : ''}</p>`).join('');
      return `<div class="cr-team"><h5 style="color:${esc(t.color || '#d6b46a')}">${Z.emblem(t)}${esc(t.name)}</h5>${t.unit ? `<div class="cr-unit">${esc(t.unit)}</div>` : ''}${members}</div>`;
    }).join('');
    const extra = (s.credits || []).map((l) => String(l || '').trim()).filter(Boolean)
      .map((l) => (l.startsWith('#') ? `<h4>${esc(l.replace(/^#+\s*/, ''))}</h4>` : `<p>${esc(l)}</p>`)).join('');
    return `<div class="credits"><div class="credits-inner">
      <div class="cr-open"><h2>${esc(V.design.logoText || 'LIVANT')}</h2><p class="cr-sub">${esc(V.meta.eventName || V.meta.title || '')}</p></div>
      ${missions ? `<h4>MISSIONS</h4>${missions}` : ''}
      ${cast ? `<h4>CAST</h4>${cast}` : ''}
      <h4>AGENTS</h4><div class="cr-teams">${teams}</div>
      ${extra}
      <h4>SYSTEM</h4><p>${esc(V.meta.title || 'LIVANT ZERO SYSTEM')}</p>
      <div class="cr-final"><div class="cr-msg">${esc(s.message || 'THANK YOU')}</div><div class="cr-logo">${esc(V.design.logoText || 'LIVANT')}</div></div>
    </div></div>`;
  }

  // エンドロールの位置：場面の開始からの時間で決める（会場画面を開き直しても続きから）。一時停止中は止める
  const roll = { key: '', start: 0, pausedMs: 0, pauseAt: 0, raf: 0 };
  const ROLL_HOLD = 12; // 最後のメッセージを止めて見せる秒数（曲の終わり）
  function rollSeconds(s) {
    if (Number(s.rollSec) > 0) return Math.max(20, Number(s.rollSec));
    const song = V.bgm && V.bgm.url && bgm.src && Number.isFinite(bgm.duration) && bgm.duration > 0 ? bgm.duration : 0;
    const base = song || Number(s.duration) || 180;
    return Math.max(20, base - ROLL_HOLD);
  }
  function syncRoll() {
    const s = V && V.scene;
    const on = !!(s && s.type === 'ending' && !videoVisible);
    $('#stage').classList.toggle('end-roll', on);
    if (!on) { roll.key = ''; cancelAnimationFrame(roll.raf); roll.raf = 0; return; }
    const key = `${V.sceneIndex}:${s.id}:${V.sceneStartedAt}`;
    if (roll.key !== key) {
      roll.key = key;
      // 動画のあとに始まるときは、いまから。そうでなければ場面の開始から
      roll.start = s.videoUrl ? Z.now() : (V.sceneStartedAt || Z.now());
      roll.pausedMs = 0;
      roll.pauseAt = 0;
    }
    if (!roll.raf) roll.raf = requestAnimationFrame(rollStep);
  }
  function rollStep() {
    roll.raf = 0;
    const s = V && V.scene;
    const inner = $('.credits-inner');
    if (!s || s.type !== 'ending' || !inner) { if (s && s.type === 'ending') roll.raf = requestAnimationFrame(rollStep); return; }
    const now = Z.now();
    if (V.paused) { if (!roll.pauseAt) roll.pauseAt = now; } else if (roll.pauseAt) { roll.pausedMs += now - roll.pauseAt; roll.pauseAt = 0; }
    const t = ((roll.pauseAt || now) - roll.start - roll.pausedMs) / 1000;
    const fin = inner.querySelector('.cr-final');
    // 最後のメッセージが画面のまん中（540px）に来たところで止まる
    const dist = fin ? fin.offsetTop + fin.offsetHeight / 2 + 540 : inner.offsetHeight + 1080;
    const k = Math.max(0, Math.min(1, t / rollSeconds(s)));
    inner.style.transform = `translateY(${(-k * dist).toFixed(1)}px)`;
    if (k < 1 || V.paused) roll.raf = requestAnimationFrame(rollStep);
  }

  // ---------------------------------------------------------
  // ナビゲーター
  // ---------------------------------------------------------
  function renderNavigator() {
    const s = V.scene;
    const el = $('#navigator');
    let ch = null;
    let text = '';
    if (s && ['lobby', 'vs'].includes(s.type) && s.navigator) { ch = C(s.characterId); text = s.navigator; }
    if (s && s.type === 'game' && V.game && V.game.phase === 'intro' && V.game.navigator && V.game.navigator.text && !videoVisible) {
      ch = C(V.game.navigator.characterId); text = V.game.navigator.text;
    }
    const html = text ? `${Z.character(ch)}<div class="bubble"><b>${esc(ch ? ch.name : 'SYSTEM')}</b>${esc(text)}</div>` : '';
    setHTML(el, html);
    el.classList.toggle('hidden', !text);
  }

  // ---------------------------------------------------------
  // 演出（効果音・参戦・証拠・通知）
  // ---------------------------------------------------------
  function handleFx() {
    const list = V.fxList || [];
    for (const f of list) {
      if (f.id <= lastFxId) continue;
      lastFxId = f.id;
      if (preview && f.type === 'sfx') continue;
      switch (f.type) {
        case 'sfx': if (unlocked) Z.playSfx(f.data.name, f.data.file); break;
        case 'entry': if (bigEntryOk()) { entryQueue.push(f.data.pid); runEntry(); } else miniEntry(f.data.pid); break;
        case 'replayEntries': entryQueue.push(...(f.data.order || [])); runEntry(); break;
        case 'evidence': showEvidenceFlash(f.data.ids || []); break;
        case 'notice': showNotice(); break;
        case 'submit': if (unlocked && !preview) Z.playSfx('notice'); break;
        case 'huntAccuse': {
          const p = f.data.pid ? P(f.data.pid) : null;
          const tm = p ? null : T(f.data.sid);
          const t = p ? T(p.teamId) || {} : tm || {};
          if (p) huntPop(`${Z.avatar(p)}<span><b>${esc(p.name)}</b> が告発！ <small>${f.data.order ? `${f.data.order}番目` : ''}</small></span>`, t.color);
          else if (tm) huntPop(`${Z.emblem(tm)}<span><b>${esc(tm.name)}</b> が告発！ <small>${f.data.order ? `${f.data.order}番目` : ''}</small></span>`, t.color);
          if (unlocked && !preview) Z.playSfx('evidence');
          break;
        }
        case 'huntAll': {
          const p = f.data.pid ? P(f.data.pid) : null;
          const tm = p ? null : T(f.data.sid);
          const t = p ? T(p.teamId) || {} : tm || {};
          if (p) huntPop(`${Z.avatar(p)}<span><b>${esc(p.name)}</b> が謎を全部解いた！</span>`, t.color);
          else if (tm) huntPop(`${Z.emblem(tm)}<span><b>${esc(tm.name)}</b> が謎を全部解いた！</span>`, t.color);
          break;
        }
        case 'huntSolve': {
          const tm = T(f.data.sid);
          if (tm) huntPop(`${Z.emblem(tm)}<span><b>${esc(tm.name)}</b> 謎 ${f.data.no} を解いた！ <small>${esc(f.data.name || '')}</small></span>`, tm.color);
          break;
        }
        case 'huntMark': {
          const team = V.game && V.game.hunt && V.game.hunt.scope === 'team';
          huntPop(f.data.kind === 'last' ? `<span>⏰ <b>残りわずか</b> ・ ${team ? '代表者が' : 'だれでも'}告発できる！</span>` : `<span>💡 <b>ヒント ${f.data.hints}</b> が解禁！</span>`, '#d6b46a');
          break;
        }
        default: break;
      }
    }
  }

  // 全画面の「参戦！」演出はロビー・部隊紹介でのみ。ゲーム中や映像中の途中参加は右下に小さく出す
  function bigEntryOk() {
    const t = V && V.scene ? V.scene.type : '';
    return t === 'lobby' || t === 'vs' || !t;
  }
  // いっしょに参戦する子供（名簿の「一緒に参戦する大人」がこの人）
  const kidsOf = (pid) => V.participants.filter((x) => x.parentId === pid && x.role === 'child');
  function miniEntry(pid) {
    const p = P(pid);
    if (!p) return;
    const t = T(p.teamId) || {};
    const kids = kidsOf(pid);
    let box = $('#entryMini');
    if (!box) { box = document.createElement('div'); box.id = 'entryMini'; $('#stage').appendChild(box); }
    const el = document.createElement('div');
    el.className = 'entry-mini';
    el.style.setProperty('--team', t.color || '#c9a45c');
    el.innerHTML = `${Z.avatar(p)}${kids.map((k) => Z.avatar(k)).join('')}<span><b>${esc([p.name, ...kids.map((k) => k.name)].join(' ＆ '))}</b> 参戦</span>${t.logo ? Z.emblem(t) : ''}`;
    box.appendChild(el);
    setTimeout(() => el.classList.add('out'), 3200);
    setTimeout(() => el.remove(), 3800);
  }

  function runEntry() {
    if (entryBusy) return;
    // ロビーの間に並んだ「参戦！」が、本番スタート後のゲームや映像にかぶらないように（残りは右下に小さく）
    if (!bigEntryOk()) { while (entryQueue.length) miniEntry(entryQueue.shift()); return; }
    const pid = entryQueue.shift();
    if (!pid) return;
    const p = P(pid);
    if (!p) return runEntry();
    entryBusy = true;
    const t = T(p.teamId) || {};
    const el = $('#entry');
    // 待ち行列が長いときは短縮版（全体を 0.6 倍の速さで）
    const k = entryQueue.length > 3 ? 0.6 : 1;
    const name = String(p.name || '');
    const kids = kidsOf(pid);
    const nameSize = Math.round(Math.min(190, (880 / Math.max(1, name.length)) * 1.05));
    // 子供（いっしょに参戦）：大人の右下に並べ、名前は「＆ しゅうと」
    const kidFigs = kids.map((k, i) => `<div class="ss-kid" style="--i:${i}">${k.photo ? `<img src="${esc(k.photo)}" alt="">` : `<div class="ss-noimg kid">${esc(Z.initial(k))}</div>`}</div>`).join('');
    const kidNames = kids.length ? `<div class="ss-with"><span>＆ ${esc(kids.map((k) => k.name).join('・'))}</span></div>` : '';
    const fig = p.photo
      ? `<img src="${esc(p.photo)}" alt="">`
      : `<div class="ss-noimg">${p.avatar ? esc(p.avatar) : esc(Z.initial(p))}</div>`;
    // 墨の筆跡（左端はかすれた筆の筋）
    let streaks = '';
    for (let i = 0; i < 22; i++) {
      const y = 20 + i * 24 + Math.round(Math.random() * 8);
      const x = Math.round(Math.random() * 380);
      const h = 6 + Math.round(Math.random() * 16);
      streaks += `<rect x="${x}" y="${y}" width="${700 - x}" height="${h}" rx="${h / 2}"/>`;
    }
    el.className = 'ss' + (k < 1 ? ' quick' : '');
    el.style.setProperty('--team', t.color || '#c9a45c');
    el.style.setProperty('--k', k);
    el.innerHTML = `<div class="ss-shake">
        <div class="ss-bg"${p.photo ? ` style="background-image:url('${esc(p.photo)}')"` : ''}></div><div class="ss-tint"></div>
        <svg class="ss-ink" viewBox="0 0 1920 1080" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
          <defs><filter id="ssInkF" x="-5%" y="-20%" width="110%" height="140%">
            <feTurbulence type="fractalNoise" baseFrequency="0.0035 0.09" numOctaves="3" seed="${Math.floor(Math.random() * 90)}"/>
            <feDisplacementMap in="SourceGraphic" scale="46"/></filter></defs>
          <g transform="translate(60 790) rotate(-17)" filter="url(#ssInkF)" fill="#050505">
            ${streaks}
            <path d="M300 40 L640 0 L1100 26 L1500 6 L2000 34 L2300 0 L2340 560 L1900 536 L1400 566 L900 540 L520 556 L300 520 Z"/>
          </g>
        </svg>
        <div class="ss-fig${p.photo ? '' : ' none'}${kids.length ? ' with-kid' : ''}">${fig}</div>${kidFigs}
        <div class="ss-text">
          ${t.logo ? Z.emblem(t, 'ss-emblem') : ''}
          ${t.unit || t.name ? `<div class="ss-team">${esc([t.unit, t.name].filter(Boolean).join(' ／ '))}</div>` : ''}
          <div class="ss-name" style="font-size:${nameSize}px"><span>${esc(name)}</span></div>${kidNames}
          <div class="ss-join"><span>参戦!!</span></div>
        </div>
        <div class="ss-flash"></div>
      </div>`;
    // 「参戦!!」が出る瞬間に効果音
    if (unlocked && !preview) setTimeout(() => Z.playSfx('entry'), 1150 * k);
    const dur = 4600 * k;
    setTimeout(() => el.classList.add('out'), dur - 350 * k);
    setTimeout(() => {
      el.className = 'hidden';
      el.innerHTML = '';
      entryBusy = false;
      setTimeout(runEntry, 150);
    }, dur);
  }

  function showEvidenceFlash(ids) {
    const items = ids.map((id) => V.evidence.find((e) => e.id === id)).filter(Boolean);
    if (!items.length) return;
    const el = $('#flash');
    el.className = 'panel';
    el.innerHTML = `<div class="fl-head">EVIDENCE ACQUIRED</div><div class="fl-body">${items.map((e) => `<span class="gold mono">${esc(e.id)}</span> ${esc(e.title)}`).join('<br>')}</div>`;
    if (unlocked && !preview) Z.playSfx('evidence');
    clearTimeout(flashTimer);
    flashTimer = setTimeout(() => el.classList.add('hidden'), 4500);
  }

  function showNotice() {
    const n = V.notice;
    if (!n) return;
    const el = $('#notice');
    const ch = C(n.characterId);
    el.className = 'panel';
    el.innerHTML = `${ch ? Z.character(ch) : ''}<div>${esc(n.text)}</div>`;
    if (unlocked && !preview) Z.playSfx('notice');
    clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => el.classList.add('hidden'), 9000);
  }

  // ---------------------------------------------------------
  // 動画・BGM
  // ---------------------------------------------------------
  function setVideoVisible(on) {
    if (videoVisible === on) return;
    videoVisible = on;
    $('#videoLayer').classList.toggle('hidden', !on);
    syncBgm();
    render();
  }

  function handleMedia(first = false) {
    const s = V.scene;
    const vs = V.video || {};
    const url = s && s.videoUrl;
    if (!url) {
      if (videoVisible) { video.pause(); setVideoVisible(false); }
    } else if (vs.cmdId !== lastVideoCmd) {
      lastVideoCmd = vs.cmdId;
      const abs = new URL(url, location.href).href;
      if (['play', 'restart'].includes(vs.cmd) || (first && vs.state === 'playing')) {
        if (video.src !== abs) video.src = url;
        video.currentTime = 0;
        const myCmd = vs.cmdId;
        const start = () => { if (lastVideoCmd === myCmd) video.play().catch(() => {}); };
        setVideoVisible(true);
        // リハーサルの早送り中は動画も速く（ブラウザの上限 16 倍）
        video.playbackRate = V.rehearsal ? Math.min(16, Math.max(1, V.rehearsal.speed || 1)) : 1;
        video._cmdId = myCmd;
        if (first && vs.state === 'playing') {
          // 会場画面を開き直したとき：流れている位置から
          const elapsed = (Z.now() - V.sceneStartedAt) / 1000;
          video.addEventListener('loadedmetadata', () => { if (elapsed < video.duration - 1) video.currentTime = elapsed; }, { once: true });
          start();
        } else if (video.readyState >= 4) {
          start();
        } else {
          // 映像の頭が切れたり、カクついたりしないように、読み込みが済んでから最初から流す（長くても1.5秒待つ）
          video.pause();
          let done = false;
          const go = () => {
            if (done) return;
            done = true;
            clearTimeout(tm);
            video.removeEventListener('canplaythrough', go);
            if (lastVideoCmd === myCmd && video.currentTime > 0.3) video.currentTime = 0;
            start();
          };
          const tm = setTimeout(go, 1500);
          video.addEventListener('canplaythrough', go);
        }
      } else if (vs.cmd === 'pause') {
        video.pause();
      } else if (vs.cmd === 'resume') {
        setVideoVisible(true);
        video.play().catch(() => {});
      } else if (vs.cmd === 'stop') {
        video.pause();
        setVideoVisible(false);
      }
    }
    // BGM
    const b = V.bgm || {};
    if (b.cmdId !== lastBgmCmd) {
      const firstLoad = lastBgmCmd === null;
      lastBgmCmd = b.cmdId;
      // スタート時のBGM（1回だけ）→ 終わったら nextUrl をくり返し流す
      bgmNext = b.nextUrl || '';
      // 会場画面を開いた（開き直した）ときは、スタート時のBGMを流し始めた時刻に合わせる
      bgmAlignAt = firstLoad && bgmNext && b.at ? b.at : 0;
      // エンディングの曲などは1回だけ（場面の「曲をくり返す」が OFF）
      bgm.loop = !bgmNext && !(V.scene && V.scene.bgmLoop === false);
      if (b.url) {
        const abs = new URL(b.url, location.href).href;
        if (bgm.src !== abs) { bgm.src = b.url; bgm.currentTime = 0; }
      } else {
        bgm.pause();
        bgm.removeAttribute('src');
      }
    }
    bgm.volume = Math.max(0, Math.min(1, b.volume == null ? 0.7 : b.volume));
    syncBgm();
  }

  let bgmNext = '';
  let bgmAlignAt = 0;
  // スタート時のBGMが終わったら、次の曲（ゲーム中の曲）をくり返し流す
  function bgmGoNext() {
    if (!bgmNext) return;
    bgm.src = bgmNext;
    bgm.loop = true;
    bgmNext = '';
    bgmAlignAt = 0;
    bgm.currentTime = 0;
    syncBgm();
  }
  bgm.addEventListener('ended', bgmGoNext);
  // リハーサルの早送り中は、スタート時のBGMも速さに合わせて短く切り上げて次の曲へ（ゲームが曲より先に終わらないように）。
  // ただし短すぎると聞き取れないので、最低 8 秒（曲がそれより短ければ最後まで）は流す
  const rhSpeed = () => (V && V.rehearsal ? Math.max(1, Number(V.rehearsal.speed) || 1) : 1);
  const startCut = (d) => { const sp = rhSpeed(); return sp > 1 ? Math.min(d, Math.max(d / sp, 8)) : d; };
  bgm.addEventListener('timeupdate', () => {
    if (bgmNext && rhSpeed() > 1 && bgm.duration && bgm.currentTime >= startCut(bgm.duration)) bgmGoNext();
  });
  // 開き直したとき：スタート時のBGMがもう終わっている時間なら次の曲から、途中ならその位置から
  function alignBgm() {
    if (!bgmAlignAt || !bgmNext || !Number.isFinite(bgm.duration) || !bgm.duration) return;
    const el = (Z.now() - bgmAlignAt) / 1000;
    bgmAlignAt = 0;
    if (el >= startCut(bgm.duration) - 0.5) bgmGoNext();
    else if (el > 1) bgm.currentTime = el;
  }
  bgm.addEventListener('loadedmetadata', () => { if (unlocked) alignBgm(); });

  function syncBgm() {
    const b = V && V.bgm;
    const shouldPlay = unlocked && b && b.url && !videoVisible && !V.paused;
    if (shouldPlay && bgmAlignAt) alignBgm();
    if (shouldPlay && bgm.paused && bgm.src) bgm.play().catch(() => {});
    if (!shouldPlay && !bgm.paused) bgm.pause();
  }

  video.addEventListener('ended', () => {
    setVideoVisible(false);
    if (!preview) socket.emit('screen:videoEnded', { cmdId: V.video.cmdId });
  });
  // 動画の長さをサーバーへ（自動進行の予備：終わりの知らせが届かないときに長さで次へ進める）
  video.addEventListener('loadedmetadata', () => {
    if (!preview && V && V.video && Number.isFinite(video.duration) && video.duration > 0) {
      socket.emit('screen:videoMeta', { cmdId: V.video.cmdId, duration: video.duration });
    }
  });

  // ---------------------------------------------------------
  // タイマー・カウントダウン（毎フレーム）
  // ---------------------------------------------------------
  function tick() {
    requestAnimationFrame(tick);
    if (!V) return;
    const bc = document.querySelector('[data-breakclock]');
    if (bc && V.scene) {
      const left = (V.sceneStartedAt + (Number(V.scene.duration) || 0) * 1000 - Z.now()) / 1000;
      const txt = left > 0 ? Z.fmtTime(left) : 'まもなく';
      if (bc.textContent !== txt) bc.textContent = txt;
    }
    const ts = Z.timerState(V.timer);
    const big = document.querySelector('[data-bigclock]');
    if (big) {
      const txt = ts ? Z.fmtTime(ts.remaining) : (V.game && V.game.phase === 'play' ? '--:--' : '0:00');
      if (big.textContent !== txt) big.textContent = txt;
      big.classList.toggle('danger', !!ts && ts.remaining <= 10);
    }
    const timer = $('#timer');
    const cd = $('#countdown');
    if (!ts) {
      timer.classList.add('hidden');
      cd.classList.add('hidden');
      lastCount = null;
      return;
    }
    timer.classList.remove('hidden');
    const frac = ts.total ? ts.remaining / ts.total : 0;
    timer.querySelector('.tr-fg').style.strokeDashoffset = String(326.7 * (1 - frac));
    timer.querySelector('.t-num').textContent = Z.fmtTime(ts.remaining);
    timer.classList.toggle('danger', ts.remaining <= 10);
    timer.classList.toggle('warn', ts.remaining > 10 && frac < 0.3);
    const sec = Math.ceil(ts.remaining);
    if (!ts.paused && ts.countdown <= 0 && sec <= 5 && sec > 0 && sec !== lastTickSec) {
      lastTickSec = sec;
      if (unlocked && !preview) Z.playSfx('tick');
    }
    // 3-2-1 カウントダウン。スタートまで長いゲーム（MISSION 02：スタートの曲に「3・2・1・スタート！」が入っている）は、
    // 最後の3秒だけ数字を出し、効果音は鳴らさない（曲の音と重ねない）
    const longLead = Number(V.timer && V.timer.lead) > 3.5;
    if (ts.countdown > 0 && longLead && ts.countdown > 3) {
      cd.classList.add('hidden');
      lastCount = 'lead';
    } else if (ts.countdown > 0) {
      const n = Math.ceil(ts.countdown);
      if (n !== lastCount) {
        lastCount = n;
        cd.classList.remove('hidden');
        cd.innerHTML = `<span>${n}</span>`;
        if (unlocked && !preview && !longLead) Z.playSfx('tick');
      }
    } else if (lastCount !== null && lastCount !== 'go') {
      lastCount = 'go';
      cd.innerHTML = '<span>GO!</span>';
      setTimeout(() => { if (lastCount === 'go') cd.classList.add('hidden'); }, 700);
    } else if (lastCount === null) {
      cd.classList.add('hidden');
    }
  }
  requestAnimationFrame(tick);
})();
