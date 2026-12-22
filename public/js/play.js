/* 個人端末（参加者スマホ） */
(function () {
  'use strict';
  const { esc, $ } = Z;
  const LS_KEY = 'livant_token';
  const urlToken = new URLSearchParams(location.search).get('t');
  if (urlToken) {
    localStorage.setItem(LS_KEY, urlToken);
    history.replaceState(null, '', location.pathname);
  }
  let token = localStorage.getItem(LS_KEY) || '';
  const socket = Z.connect({ role: 'player', token });

  let V = null;
  let ME = null;
  let tab = 'play';
  let lastKey = '';
  let tokenInvalid = false;
  let busy = false;
  const local = { sel: {}, text: {}, grid: {}, huntTab: 'puzzles', huntPin: '', huntSeen: new Set(), huntGame: '' };
  const seenNotes = new Set();
  let notesInit = false;
  let unread = 0;
  let lastResultKey = null;
  let lastStage = null;
  let lastPhaseKey = '';


  socket.on('token_invalid', () => {
    localStorage.removeItem(LS_KEY);
    token = '';
    tokenInvalid = true;
    ME = null;
    renderAll();
  });
  // 運営が「ログインを全部消す」を押したとき：名前の一覧に戻る
  socket.on('logged_out', () => forgetMe());
  function forgetMe() {
    localStorage.removeItem(LS_KEY);
    token = '';
    socket.auth.token = '';
    tokenInvalid = false;
    ME = null;
    lastKey = '';
    tab = 'play';
    closeOverlay();
    renderAll();
  }
  socket.on('view', (v) => {
    V = v;
    Z.applyDesign(v.design);
    autoTab();
    huntNotices();
    renderAll();
  });
  // FINAL MISSION：ヒントの解禁・残りわずか（だれでも告発できる）をお知らせ
  const huntSeenMarks = { key: '', hints: 0, last: false };
  const huntSolvedSeen = { key: '', ids: new Set() };
  function huntNotices() {
    const g = V && V.game;
    const h = g && g.mode === 'hunt' ? g.hunt : null;
    if (!h || g.phase !== 'play') return;
    const key = `${V.scene ? V.scene.id : ''}:${g.id}`;
    if (huntSeenMarks.key !== key) { Object.assign(huntSeenMarks, { key, hints: h.hints, last: h.lastChance }); return; }
    if (h.hints > huntSeenMarks.hints && ME) { Z.toast(`💡 ヒント ${h.hints} が解禁！ 謎のカードを見よう`, 'ok'); vibrate([60, 40, 60]); }
    if (h.lastChance && !huntSeenMarks.last && ME) { Z.toast(`⏰ 残り ${Math.round(h.lastChanceSec / 60)} 分！ 謎が残っていても${h.scope === 'team' ? '代表者が' : ''}告発できる`, 'error'); vibrate([120, 60, 120]); }
    huntSeenMarks.hints = h.hints;
    huntSeenMarks.last = h.lastChance;
  }
  socket.on('me', (m) => {
    const prev = ME;
    ME = m;
    onMe(prev, m);
    renderAll();
  });

  const P = (id) => (V ? V.participants.find((p) => p.id === id) : null);
  const T = (id) => (V ? V.teams.find((t) => t.id === id) : null);
  const C = (id) => (V ? V.characters.find((c) => c.id === id) : null);
  const M = (id) => (V ? V.monsters.find((m) => m.id === id) : null);
  const G = (id) => (V ? V.gamesSummary.find((g) => g.id === id) : null);
  const vibrate = (p) => { try { navigator.vibrate && navigator.vibrate(p); } catch (e) { /* noop */ } };

  // ---------------------------------------------------------
  // 全体描画
  // ---------------------------------------------------------
  // ミッション中のスマホの背景動画（音なし・くり返し）。描き直しで止まらないように、画面の外側に1つだけ置く
  function syncPhoneBg() {
    const url = V.phoneBgVideo && V.phoneBgVideo.url ? V.phoneBgVideo.url : '';
    let el = document.getElementById('phoneBgv');
    if (!url) {
      if (el) { el.pause(); el.remove(); const sh = document.getElementById('phoneBgvShade'); if (sh) sh.remove(); }
      return;
    }
    if (!el) {
      el = document.createElement('video');
      el.id = 'phoneBgv'; el.className = 'phone-bgv';
      el.muted = true; el.loop = true; el.autoplay = true; el.playsInline = true;
      el.setAttribute('muted', ''); el.setAttribute('playsinline', ''); el.setAttribute('preload', 'auto');
      const sh = document.createElement('div'); sh.id = 'phoneBgvShade'; sh.className = 'phone-bgv-shade';
      document.body.prepend(sh); document.body.prepend(el);
    }
    if (el.getAttribute('src') !== url) el.setAttribute('src', url);
    if (el.paused) { const pr = el.play(); if (pr && pr.catch) pr.catch(() => {}); }
  }

  function renderAll() {
    if (!V) return;
    // 盤面うめのプルダウンを選んでいる最中は描き直さない（選んでいる途中で閉じてしまうため）。選び終わったら描き直す
    const fa = document.activeElement;
    if (fa && fa.classList && fa.classList.contains('gsel') && V.game && V.game.phase === 'question') return;
    // 日本語を入力している途中（変換中）は描き直さない。変換が終わったら描き直す
    if (composing) { renderLater = true; return; }
    if (!ME) {
      $('#app').classList.add('hidden');
      $('#login').classList.remove('hidden');
      if (token && !tokenInvalid) $('#login').innerHTML = '<div class="login-logo">LIVANT</div><div class="login-sub">接続中…</div>';
      else renderLogin();
      return;
    }
    $('#login').classList.add('hidden');
    $('#app').classList.remove('hidden');
    syncPhoneBg();
    renderTop();
    document.querySelectorAll('#tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === tab));
    // サイドミッションがないときは「資料」のタブ（捜査資料だけ）
    const mTab = document.querySelector('#tabs button[data-tab="missions"]');
    const mLabel = (ME.missions || []).length ? '<span>🗝️</span>ミッション' : '<span>📁</span>資料';
    if (mTab && mTab.innerHTML !== mLabel) mTab.innerHTML = mLabel;
    const html = (V.rehearsal ? '<div class="rh-strip">🎬 リハーサル中（本番ではありません）</div>' : '')
      + (tab === 'play' ? playView() + (V.cheers ? cheerCard() : '') : tab === 'missions' ? missionsView() : tab === 'passport' ? passportView() : tab === 'coin' ? coinView() : teamView());
    if (html !== lastKey) {
      const ae = document.activeElement;
      const focusId = ae && ae.dataset && ae.dataset.q && ae.tagName === 'INPUT' ? ae.dataset.q : null;
      const scrolls = {};
      document.querySelectorAll('[data-scroll-key]').forEach((el) => { scrolls[el.dataset.scrollKey] = [el.scrollLeft, el.scrollTop]; });
      // 間違い探しの絵は作り直さずに使い回す（チームの誰かが丸を付けるたびに絵がちらつかないように）
      const imgKey = (im) => `${(im.closest('[data-scroll-key]') || { dataset: {} }).dataset.scrollKey || ''}|${im.getAttribute('src')}`;
      const keepImgs = new Map();
      document.querySelectorAll('#view .tap-wrap img').forEach((im) => keepImgs.set(imgKey(im), im));
      lastKey = html;
      $('#view').innerHTML = html;
      if (keepImgs.size) document.querySelectorAll('#view .tap-wrap img').forEach((im) => { const old = keepImgs.get(imgKey(im)); if (old && old.complete) im.replaceWith(old); });
      document.querySelectorAll('[data-scroll-key]').forEach((el) => { const v = scrolls[el.dataset.scrollKey]; if (v) { el.scrollLeft = v[0]; el.scrollTop = v[1]; } });
      if (focusId) {
        const el = document.querySelector(`input[data-q="${CSS.escape(focusId)}"]`);
        if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); }
      }
    }
  }

  let composing = false;
  let renderLater = false;
  document.addEventListener('compositionstart', () => { composing = true; });
  document.addEventListener('compositionend', () => { composing = false; if (renderLater) { renderLater = false; setTimeout(renderAll, 0); } });

  function renderTop() {
    const m = ME.me;
    const t = ME.team;
    $('#top').innerHTML = `${Z.avatar({ ...m })}${t ? Z.emblem(t) : ''}<div class="who"><b>${esc(m.name)}</b><small>${t ? `${esc(t.name)} ・ ` : ''}${esc(m.agentId || '')}</small></div>
      <div class="coin">${Z.fmtNum(ME.coins)}<small> COIN</small></div>
      <button class="bell" data-act="notes">🔔${unread ? `<i>${unread}</i>` : ''}</button>`;
  }

  // ---------------------------------------------------------
  // ログイン
  // ---------------------------------------------------------
  function renderLogin() {
    const html = `<div class="login-logo">${esc(V.design.logoText || 'LIVANT')}</div>
      <div class="login-sub">エージェント登録 ― 自分の名前をタップ</div>
      ${tokenInvalid ? '<div class="card center" style="border-color:var(--danger)">QRコードが無効です。名前を選んでログインしてください。</div>' : ''}
      ${V.teams.map((t) => `<div class="card"><div class="t-head" style="margin-bottom:10px">${Z.emblem(t)}<div><div class="t-nm">${esc(t.name)}</div><div class="t-un">${esc(t.unit || '')}</div></div></div>
        ${V.participants.filter((p) => p.teamId === t.id && p.phone !== false).map((p) => `<button class="name-btn ${p.online ? 'taken' : ''}" data-act="claim" data-pid="${esc(p.id)}">${Z.avatar(p)}${esc(p.name)}<small>${p.online ? 'ログイン中' : esc(p.agentId || '')}</small></button>`).join('')}
      </div>`).join('')}`;
    if ($('#login')._h !== html) { $('#login').innerHTML = html; $('#login')._h = html; }
  }

  // ---------------------------------------------------------
  // 任務タブ
  // ---------------------------------------------------------
  function playView() {
    const s = V.scene;
    if (!s) return waitCard('待機中', '');
    const g = V.game;
    if (s.type === 'game' && g) return gameView(g);
    switch (s.type) {
      case 'lobby':
        return `<div class="card center"><div class="code">REGISTRATION COMPLETE</div><div class="wait-anim">🛰️</div>
          <div class="big">エージェント登録完了！</div><p class="muted">スクリーンを見て待機してください。</p>
          ${isLeader() ? '<p><span class="pill gold">あなたはチームの回答代表者です</span><br><span class="muted" style="font-size:12px">チーム戦はこのスマホで回答します。電池と通信に気をつけてください</span></p>' : ''}</div>${navigatorCard(C(s.characterId), s.navigator)}`;
      case 'story': {
        const lines = s.lines || [];
        return `<div class="card center"><div class="code">${esc(s.code || 'STORY')}</div><div class="wait-anim">📺</div><div class="big">スクリーンに注目！</div><p class="muted">${esc(s.title)}</p></div>
          ${!s.videoUrl && lines.length && s.effect !== 'boot' ? navigatorCard(C(s.characterId), lines[Math.min(V.lineIndex, lines.length - 1)]) : ''}`;
      }
      case 'vs': return `<div class="card center"><div class="code">UNITS</div><div class="big vs-mini" style="margin:10px 0">${V.teams.map((t) => `<span class="vs-mini">${Z.emblem(t)}${esc(t.name)}</span>`).join(' <span class="muted">VS</span> ')}</div>
        ${ME.team ? `<p>あなたは <b style="color:${esc(ME.team.color)}">${esc(ME.team.name)}</b> の一員です</p>` : ''}</div>`;
      case 'evidence': return evidenceCard(true);
      case 'ranking': {
        const isTeam = s.rankingType === 'team';
        return `<div class="card center"><div class="code">${isTeam ? 'UNIT RANKING' : 'WANTED'}</div><div class="wait-anim">📜</div><div class="big">ランキング発表中</div><p class="muted">スクリーンに注目！</p></div>`;
      }
      case 'awards': return `<div class="card center"><div class="code">AWARD</div><div class="wait-anim">🏆</div><div class="big">表彰式</div>
        <p>あなたの結果：<b class="gold">${ME.rank ? ME.rank + '位' : '-'}</b> ／ ${Z.fmtNum(ME.coins)} COIN</p></div>${myWanted()}`;
      case 'break': {
        const back = Number(s.duration) > 0 ? Z.clock(V.sceneStartedAt + Number(s.duration) * 1000) : '';
        return `<div class="card center"><div class="code">${esc(s.code || 'BREAK')}</div><div class="wait-anim">☕</div><div class="big">${esc(s.title)}</div>
          <p class="muted">${esc(s.message || '')}</p>${back && s.showClock !== false ? `<p>再開予定 <b class="gold">${back}</b> ごろ</p>` : ''}</div>`;
      }
      case 'ending': return `<div class="card center"><div class="code">MISSION COMPLETE</div><div class="wait-anim">🎉</div><div class="big">任務完了！<br>おつかれさまでした</div>
        <p class="muted">${esc(s.message || '')}</p></div>${myWanted()}`;
      default: return waitCard(s.title, '');
    }
  }

  // 応援スタンプ：押すと会場画面に飛んでいく（ロビー・ランキング・表彰・エンディング、ゲームの説明と結果発表の間）
  const CHEER_EMOJI = ['🔥', '👏', '😂', '😱', '🎉', '💯'];
  const cheerCard = () => `<div class="card cheer-card"><h3>📣 スクリーンに応援を送ろう</h3>
    <div class="cheer-row">${CHEER_EMOJI.map((e) => `<button class="cheer-btn" data-act="cheer" data-e="${e}">${e}</button>`).join('')}</div></div>`;
  let cheerAt = 0;
  async function sendCheer(el) {
    const now = Date.now();
    if (now - cheerAt < 250) return;
    cheerAt = now;
    el.classList.remove('sent');
    void el.offsetWidth; // アニメーションをやり直す
    el.classList.add('sent');
    vibrate(12);
    const r = await Z.emit(socket, 'player:cheer', { e: el.dataset.e });
    if (r && r.limited) Z.toast('ちょっと待ってから、もう一度押してね');
  }

  // 自分の WANTED ポスター（表彰式・エンディング）。スクリーンショットで記念に
  function myWanted() {
    const m = ME.me;
    if (!m) return '';
    const t = ME.team;
    const got = V.gamesSummary.filter((g) => (ME.stamps || []).includes(g.id)).length;
    const rank = m.competing && ME.rank ? `${m.role === 'child' ? 'ジュニア' : '個人'} ${ME.rank}位 / ${ME.rankTotal}人` : '';
    return `<div class="my-wanted"><div class="mw-w">WANTED</div><div class="mw-sub1">DEAD OR ALIVE</div>
      <div class="mw-pic">${m.photo ? `<img src="${esc(m.photo)}" alt="">` : `<span>${esc(m.avatar || Z.initial(m))}</span>`}</div>
      <div class="mw-nm">${esc(m.name)}</div>
      <div class="mw-b">${esc(Z.fmtBounty(ME.coins, V.meta.wantedRate, V.meta.wantedUnit))}</div>
      <div class="mw-sub">${esc(rank)}${rank && t ? ' ・ ' : ''}${t ? `${esc(t.name)} ${t.rank ? t.rank + '位' : ''}` : ''}</div>
      <div class="mw-sub">MISSION CLEAR ${got} / ${V.gamesSummary.length}</div>
      <div class="mw-foot">${esc(V.meta.eventName || 'LIVANT')} ・ ${esc(m.agentId || '')}</div></div>
      <p class="muted center" style="font-size:12px;margin-top:-6px">スクリーンショットで記念に残せます</p>`;
  }

  const waitCard = (title, sub) => `<div class="card center"><div class="wait-anim">⏳</div><div class="big">${esc(title)}</div><p class="muted">${esc(sub)}</p></div>`;
  const navigatorCard = (ch, text) => (text ? `<div class="card" style="display:flex;gap:12px;align-items:center">${Z.character(ch)}<div><b class="code">${esc(ch ? ch.name : 'SYSTEM')}</b><div style="margin-top:4px;line-height:1.5">${esc(text)}</div></div></div>` : '');

  function gameView(g) {
    if (['intro', 'memory'].includes(g.phase)) local.grid = {};
    const head = `<div class="code">${esc(g.code)} ・ ${g.scope === 'team' ? 'チーム戦' : '個人戦'}</div><h2 style="margin:4px 0 0">${esc(g.title)}</h2>`;
    if (g.phase === 'intro') {
      return `<div class="card">${head}<p class="muted" style="margin:4px 0 12px">${esc(g.subtitle || '')}</p><ol class="rules">${(g.rules || []).map((r) => `<li>${esc(r)}</li>`).join('')}</ol>${refLine(g)}</div>
        ${divisionNote(g)}${roleNote(g)}
        ${g.navigator ? navigatorCard(C(g.navigator.characterId), g.navigator.text) : ''}
        <div class="card center muted">スタートの合図を待て…</div>`;
    }
    if (g.phase === 'memory' && ME.play && ME.play.sitOut) return sitOutCard(head);
    if (g.phase === 'memory') {
      if (g.memory && g.memory.grid) {
        const setNo = g.sets ? `SET ${g.sets.index + 1} / ${g.sets.count}` : '';
        if (!g.memory.onPhones) return `<div class="card center">${head}<div class="wait-anim">👀</div><div class="big">スクリーンの盤面を<br>覚えろ！</div><p class="muted">${setNo}</p></div>`;
        const cols = Math.max(1, ...g.memory.grid.map((r) => r.length));
        return `<div class="card">${head}<p class="big" style="margin:6px 0">盤面を記憶せよ！ <span class="code">${setNo}</span>${g.sets && g.sets.label ? ` <span class="pill gold">${esc(g.sets.label)}</span>` : ''}</p>
          <div class="board-grid ${hasImgs(g) ? 'has-img' : ''} ${cols <= 4 ? 'big' : ''}" style="grid-template-columns:repeat(${cols},1fr)">${g.memory.grid.flat().map((n) => `<div class="bc">${nameImg(g, n)}<span>${esc(n)}</span></div>`).join('')}</div>
          <p class="muted" style="font-size:12px">${esc(g.memory.note || '名前と場所を覚えよう。消えたら10問（各10秒）')}</p></div>`;
      }
      if (g.memory && g.memory.onPhones) {
        return `<div class="card">${head}<p class="big">図鑑を記憶せよ！</p><div class="dex-grid">${(g.memory.monsterIds || []).map(M).filter(Boolean).map((m) => `<div class="dex-cell"><div class="pic">${Z.monsterSVG(m)}</div>${esc(m.name)}<br><span class="muted">${esc(m.type)}・${esc(m.colorName || '')}</span></div>`).join('')}</div></div>`;
      }
      return `<div class="card center">${head}<div class="wait-anim">👀</div><div class="big">スクリーンの図鑑を<br>覚えろ！</div><p class="muted">名前・色・タイプ</p></div>`;
    }
    const play = ME.play || {};
    if (play.sitOut && !['intro', 'result'].includes(g.phase)) return sitOutCard(head);
    if (play.noDivision && g.phase !== 'result') return `<div class="card center">${head}<div class="wait-anim">⚠️</div><div class="big">事業部が未設定です</div><p class="muted">あなたのチームの事業部（CR／アライアンス）が登録されていません。運営スタッフに伝えてください。</p></div>`;
    if (g.phase === 'review') return reviewView(g, play, head);
    if (g.phase === 'result' && play.sitOut) return `<div class="card center">${head}<div class="wait-anim">📣</div><div class="big">応援ありがとう！</div><p class="muted">結果はスクリーンで発表中</p></div>`;
    if (g.mode === 'hunt') return huntView(g, play, head);
    if (g.phase === 'result' && g.secretAnswer) {
      const a = play.answer;
      return `<div class="card center">${head}<div class="result-box"><div class="code">ANSWER LOCKED</div>
        <div class="big">${a ? '回答を受け付けました' : '回答なし'}</div>${a ? `<p>あなたの答え：<b class="gold">${esc(a.value)}</b></p>` : ''}
        <p class="muted">正解は、このあとの映像で発表！<br>正解した人には COIN が入ります</p></div></div>`;
    }
    if (g.phase === 'result') {
      const sm = play.summary || {};
      return `<div class="card center">${head}<div class="result-box"><div class="code">MISSION RESULT</div>
        <div class="gain">+${sm.coins || 0} COIN</div><p class="big">${sm.rank ? `${sm.rank}位 <span class="muted" style="font-size:16px">/ ${sm.total}${g.scope === 'team' ? 'チーム' : '人'}</span>` : '-'}</p>
        ${sm.bonus ? `<p class="muted" style="margin:0">（${sm.rank}位ボーナス +${sm.bonus} COIN をふくむ）</p>` : ''}</div>
        ${refLine(g)}</div>
        ${(g.unlockEvidence || []).length ? evidenceCard(false, g.unlockEvidence) : ''}`;
    }
    if (g.mode === 'rush') return rushView(g, play, head);
    if (g.mode === 'sheet') return sheetView(g, play, head);
    return hostView(g, play, head);
  }

  const isLeader = () => V.meta.teamSubmit === 'leader' && ME.team && ME.team.leaderId === ME.me.id;
  // 子供は個人戦に出ない（チーム戦のポイントだけ入る）
  const sitOutCard = (head) => `<div class="card center">${head}<div class="wait-anim">🤝</div><div class="big">このミッションは<br>大人の個人戦！</div>
    <p>子供エージェントは、<b class="gold">おうちの人など誰かと一緒に</b>やってね。<br>いっしょにスマホを見て、答えを考えよう！</p>
    <p class="muted" style="font-size:13px">子供エージェントには、チーム戦でチームがとったポイントが入ります</p></div>`;
  // チーム戦で、回答はチームの代表者のスマホだけ
  const leaderLine = (play) => `<div class="watch-only">📱 回答は代表の <b>${esc((play.watchOnly && play.watchOnly.leaderName) || '代表者')}</b> さんのスマホで行います<br><span>チームで相談して、代表者に伝えよう（この画面は見るだけ）</span></div>`;
  const roleNote = (g) => {
    const play = ME.play || {};
    if (play.sitOut) return '<div class="card center"><span class="pill">大人の個人戦：子供エージェントは誰かと一緒にやってね</span></div>';
    if (g.scope === 'team' && play.watchOnly) return `<div class="card">${leaderLine(play)}</div>`;
    if (g.scope === 'team' && ME.canSubmit && isLeader()) return '<div class="card center"><span class="pill gold">あなたはチームの回答代表者です。このスマホで回答してください</span></div>';
    // 代表者がまだログインしていないチーム：大人のメンバーが代わりに回答できる
    if (g.scope === 'team' && ME.canSubmit && play.leaderName) return `<div class="card center"><span class="pill gold">代表の ${esc(play.leaderName)} さんがまだログインしていないので、あなたも回答できます</span></div>`;
    return '';
  };
  const refLine = (g) => (g.ref ? `<div class="ref-line">REF ${esc(g.ref)}</div>` : '');
  const divName = (d) => (d === 'Alliance' ? 'アライアンス' : d || '');
  const divisionNote = (g) => (g.divisional && ME.play && ME.play.division ? `<div class="card center"><span class="pill">${esc(divName(ME.play.division))} の問題が出ます</span></div>` : '');

  // ---- 記憶ゲームの答え合わせ（セットの10問） ----
  // MISSION 04：名前ごとの画像（運営画面で入れたときだけ）
  const hasImgs = (g) => !!(g && g.images && Object.keys(g.images).length);
  const nameImg = (g, n, cls = '') => (g && g.images && g.images[n] ? `<img class="${cls}" src="${esc(g.images[n])}" alt="" loading="eager">` : '');
  function reviewView(g, play, head) {
    const mine = {};
    for (const r of play.review || []) mine[r.qId] = r;
    const gq = (g.review || []).find((q) => q.type === 'grid');
    if (gq) return gridReview(g, gq, mine[gq.id] || {}, head);
    const ok = (play.review || []).filter((r) => r.correct).length;
    const rows = (g.review || []).map((q, i) => {
      const r = mine[q.id] || {};
      const pick = r.value != null ? `${Z.letter(r.value)}. ${(q.options[r.value] || {}).text || ''}` : '未回答';
      return `<div class="rv"><span class="mk ${r.correct ? 'ok' : 'ng'}">${r.correct ? '◯' : '×'}</span><div class="rv-b"><div class="rv-q">Q${i + 1} ${esc(q.prompt)}</div>
        <div class="rv-a">${nameImg(g, (q.options[q.answer] || {}).text, 'rv-img')}正解：${Z.letter(Number(q.answer))}. ${esc((q.options[q.answer] || {}).text || '')}${r.correct ? '' : `<br><span class="muted">あなた：${esc(pick)}</span>`}</div></div>${r.score ? `<span class="pill ok">+${r.score}</span>` : ''}</div>`;
    }).join('');
    return `<div class="card">${head}<div class="code" style="margin-top:6px">答え合わせ ・ SET ${g.sets ? g.sets.index + 1 : 1} / ${g.sets ? g.sets.count : 1}</div>
      <p class="big" style="margin:6px 0">${ok} / ${(g.review || []).length} 問 正解</p>${rows}</div>`;
  }

  // ---- 盤面うめ（MISSION 04 SET 3）：マスをタップ → プルダウンで名前を選ぶ。締切までは何度でも置き直せる ----
  function gridVals(q, play) {
    const saved = play.answer && Array.isArray(play.answer.value) ? play.answer.value : [];
    if (!local.grid[q.id] || local.grid[q.id].length !== q.cells) local.grid[q.id] = Array.from({ length: q.cells }, (_, i) => saved[i] || '');
    return local.grid[q.id];
  }
  function gridView(g, q, play, qhead) {
    const vals = gridVals(q, play);
    const open = g.phase === 'question';
    const filled = vals.filter(Boolean).length;
    const used = new Map();
    vals.forEach((v) => { if (v) used.set(v, (used.get(v) || 0) + 1); });
    const names = q.names || [];
    const cells = vals.map((v, i) => {
      const sel = open ? `<select class="gsel" data-cell="${i}" data-q="${esc(q.id)}" aria-label="${i + 1}マス目"><option value="">（空ける）</option>${names.map((n) => `<option value="${esc(n)}"${n === v ? ' selected' : ''}>${used.has(n) && n !== v ? '✓ ' : ''}${esc(n)}</option>`).join('')}</select>` : '';
      return `<div class="bc gc ${v ? 'on' : ''} ${v && used.get(v) > 1 ? 'dup' : ''}">${v ? nameImg(g, v) : ''}<span>${v ? esc(v) : `<i>${i + 1}</i>`}</span>${sel}</div>`;
    }).join('');
    return `<div class="card">${qhead}
      <div class="fill-head"><b>${filled}</b> / ${q.cells} マス<span class="muted"> ・ 1マス ${q.points} COIN</span></div>
      <div class="board-grid fill ${hasImgs(g) ? 'has-img' : ''}" style="grid-template-columns:repeat(${q.cols || 6},1fr)">${cells}</div>
      <p class="muted center" style="font-size:12px;margin:6px 0 0">${open ? 'マスをタップ → ポケモンを選ぶ（✓ はもう置いたポケモン）。<br>時間になるまで、何度でも置き直せます' : '締切！ 答え合わせを待て…'}</p></div>`;
  }
  function gridReview(g, q, r, head) {
    const val = Array.isArray(r.value) ? r.value : [];
    const hits = new Set(r.hits || []);
    const cells = (q.answer || []).map((a, i) => `<div class="bc gc rvc ${hits.has(i) ? 'ok' : 'ng'}">${nameImg(g, a)}<span>${esc(a)}</span>${hits.has(i) ? '' : `<small>${val[i] ? esc(val[i]) : '空き'}</small>`}</div>`).join('');
    return `<div class="card">${head}<div class="code" style="margin-top:6px">答え合わせ ・ SET ${g.sets ? g.sets.index + 1 : 1} / ${g.sets ? g.sets.count : 1}</div>
      <p class="big" style="margin:6px 0">${hits.size} / ${q.cells} マス 正解 ${r.score ? `<span class="pill ok">+${r.score} COIN</span>` : ''}</p>
      <div class="board-grid fill rv-board ${hasImgs(g) ? 'has-img' : ''}" style="grid-template-columns:repeat(${q.cols || 6},1fr)">${cells}</div>
      <p class="muted" style="font-size:12px">緑＝正解。赤のマスの小さい字は、あなたが置いたポケモン</p></div>`;
  }

  // ---- host（1問ずつ） ----
  // 早押しボーナスを取ったチーム（人）の名前
  function fastName(g) {
    const sid = g.fast ? g.fast.sid : '';
    if (g.scope === 'team') return ((V.teams || []).find((t) => t.id === sid) || {}).name || '';
    return (P(sid) || {}).name || '';
  }
  function hostView(g, play, head) {
    const q = g.question;
    if (!q) return waitCard('次の問題を待っています', '');
    const reveal = ['reveal', 'result'].includes(g.phase);
    const qno = g.sets && g.sets.qInSet ? `SET ${g.sets.index + 1}/${g.sets.count} ・ Q${g.sets.qInSet} / ${g.sets.size}` : `Q${g.qIndex + 1} / ${g.questionCount}`;
    const qhead = `<div class="code">${qno}${q.points ? ` ・ ${q.points}${q.type === 'grid' ? ' COIN／マス' : ' COIN'}` : ''}</div><div class="q-prompt">${esc(q.prompt)}</div>${q.clue ? `<div class="clue"><div class="clue-h">🔎 手がかり</div>${esc(q.clue)}</div>` : ''}`;
    const docs = g.showEvidence ? docsCard() : '';
    if (q.type === 'grid') return gridView(g, q, play, qhead);
    if (play.kidCard && !reveal) {
      const k = play.kidCard;
      return `<div class="kid-card"><div class="kc-label">🤫 子供エージェントだけのひみつ</div>${k.imageUrl ? `<img src="${esc(k.imageUrl)}" alt="">` : ''}
        <div class="kc-text">${esc(k.text || '')}</div><div class="kc-hint">${esc(k.hint || 'ジェスチャーで伝えよう！')}</div></div>`;
    }
    if (reveal) {
      const r = play.result || {};
      const ok = r.correct || (q.type === 'tap' && r.score > 0);
      const mon = q.capture && r.correct ? M(q.capture) : null;
      return `<div class="card">${qhead}
        <div class="result-box"><div class="mark ${ok ? 'ok' : 'ng'}">${ok ? '◯' : '×'}</div><div class="big">${ok ? '正解！' : r.none ? '未回答' : '残念…'}</div>
        ${r.score ? `<div class="gain">+${r.score} COIN</div>` : ''}
        ${r.fast ? `<div class="gain fast">⚡ いちばん早く正解！ +${r.fast} COIN</div>` : ''}
        ${mon ? `<div class="capture"><div class="pic">${Z.monsterSVG(mon)}</div><div class="big">${esc(mon.name)} を捕獲した！</div></div>` : ''}</div>
        ${optionsHTML(q, { answer: q.answer, chosen: play.answer ? play.answer.value : null, disabled: true })}
        ${q.explanation ? `<p class="${q.clue ? 'explain' : 'muted'}" style="line-height:1.6">${esc(q.explanation)}</p>` : ''}
        ${g.fast && !r.fast ? `<p class="fast-line">⚡ いちばん早く正解：<b>${esc(fastName(g))}</b>（+${g.fast.bonus} COIN）</p>` : ''}
        ${q.aside ? `<p class="aside">🤖 ${esc(q.aside)}</p>` : ''}</div>${docs}`;
    }
    // ドラムロール中（正解発表の直前）：スマホでは答えを出さず、スクリーンに注目してもらう
    const drum = g.drumroll ? '<div class="drum-ph"><span class="dr-i">🥁</span>正解は……<small>スクリーンに注目！</small></div>' : '';
    const answered = play.answer;
    if (q.type === 'text' && (answered || g.phase === 'closed')) {
      return `<div class="card">${qhead}<div class="locked" style="margin-top:12px">${answered ? `回答しました！<br><span class="gold" style="font-size:22px">${esc(answered.value)}</span>` : '締切！'}<br>
        <span class="muted" style="font-weight:400">${g.secretAnswer ? '正解は、このあとの映像で発表' : '正解発表を待て…'}</span></div>${drum}</div>`;
    }
    if (answered || g.phase === 'closed') {
      const val = answered ? answered.value : null;
      return `<div class="card">${qhead}${optionsHTML(q, { chosen: val, disabled: true })}
        <div class="locked" style="margin-top:12px">${answered ? (g.scope === 'team' ? `チームの答えを確定しました（${esc((P(answered.by) || {}).name || '運営')}）` : '回答しました！') : '締切！'}<br><span class="muted" style="font-weight:400">${g.autoAdvance ? '次の問題を待て…（答えはセットの最後に）' : '正解発表を待て…'}</span></div>${drum}</div>${docs}`;
    }
    if (g.scope === 'team' && play.watchOnly) {
      const d = play.draft;
      const opts = q.type === 'choice' ? optionsHTML(q, { chosen: d ? d.value : null, disabled: true }) : '';
      // 「見るだけ」の案内は選択肢の上に出す（下にあると画面の外になり、押しても反応しないように見えるため）
      return `<div class="card">${leaderLine(play)}${qhead}${opts}
        ${d && q.type === 'choice' ? `<div class="draft-by">代表者が選択中：<b>${Z.letter(d.value)}</b></div>` : ''}</div>${docs}`;
    }
    if (q.type === 'text') {
      return `<div class="card">${qhead}<input class="txt" data-q="${esc(q.id)}" value="${esc(local.text[q.id] || '')}" placeholder="名前を入力" autocomplete="off" autocapitalize="off" spellcheck="false" enterkeyhint="done">
        <div style="margin-top:12px"><button class="btn" data-act="submit">この答えで決定</button></div>
        <p class="muted center" style="font-size:13px;margin:8px 0 0">決定できるのは1回だけ。ひらがな・カタカナ・英字どれでもOK</p></div>${docs}`;
    }
    if (g.scope === 'team') {
      const d = play.draft;
      const chosen = d ? d.value : null;
      const who = d && d.by ? (P(d.by) || {}).name : '';
      return `<div class="card">${qhead}${optionsHTML(q, { chosen, act: 'draft' })}
        <div class="draft-by">${d ? `選択中：<b>${Z.letter(chosen)}</b>（${esc(who)}）チームで相談しよう` : 'チームで相談して選ぼう（選択はチーム全員に共有）'}</div>
        ${ME.canSubmit ? `<button class="btn" data-act="submit" ${chosen == null ? 'disabled' : ''}>チームの答えとして確定</button>` : '<div class="muted center">確定はチーム代表者が行います</div>'}</div>${docs}`;
    }
    // 自動進行の個人戦（記憶ゲーム）：選んだ時点で回答
    if (g.autoAdvance && q.type === 'choice') {
      return `<div class="card">${qhead}${optionsHTML(q, { act: 'quick' })}<div class="muted center" style="margin-top:8px;font-size:13px">タップした時点で回答になります</div></div>`;
    }
    const chosen = local.sel[q.id];
    return `<div class="card">${qhead}${optionsHTML(q, { chosen, act: 'pick' })}
      <div style="margin-top:12px"><button class="btn" data-act="submit" ${chosen == null ? 'disabled' : ''}>この答えで決定</button></div></div>`;
  }

  function optionsHTML(q, { chosen = null, answer = null, disabled = false, act = '', qid = '' } = {}) {
    const many = q.options.length > 4;
    const im = (V && V.game && V.game.images) || {};
    return `<div class="opts ${many ? 'grid2' : ''}">${q.options.map((o, i) => {
      const src = o.image || im[o.text] || '';
      const cls = [Number(chosen) === i && chosen !== null ? 'sel' : '', answer !== null && Number(answer) === i ? 'correct' : '', answer !== null && Number(chosen) === i && Number(answer) !== i ? 'wrong' : ''].join(' ');
      return `<button class="opt ${cls}" ${disabled ? 'disabled' : `data-act="${act}" data-i="${i}" data-q="${esc(qid || q.id)}"`}><span class="l">${Z.letter(i)}</span>${src ? `<img src="${esc(src)}" alt="">` : ''}<span>${esc(o.text)}</span></button>`;
    }).join('')}</div>`;
  }

  // ---- 捜査資料（FINAL MISSION）：1点ずつ開ける。開いた資料は画面が更新されても開いたまま ----
  const openDocs = new Set();
  document.addEventListener('toggle', (e) => {
    const d = e.target;
    if (!d || !d.dataset || !d.dataset.doc) return;
    if (d.open) openDocs.add(d.dataset.doc); else openDocs.delete(d.dataset.doc);
  }, true);
  const docNo = (id) => String(id || '').replace(/^E-/, '');
  function docsCard() {
    const list = V.evidence || [];
    if (!list.length) return '';
    return `<div class="card docs"><h3>📁 捜査資料 ${list.length} / ${V.evidenceIds.length}</h3><p class="muted" style="font-size:13px;margin:0 0 6px">タップで開く。チームで手分けして読もう</p>
      ${list.map((e) => `<details class="doc" data-doc="${esc(e.id)}"${openDocs.has(e.id) ? ' open' : ''}><summary><span class="no">${esc(docNo(e.id))}</span>${esc(e.title)}</summary>
        <div class="ev">${e.imageUrl ? `<img src="${esc(e.imageUrl)}" alt="">` : ''}<p>${esc(e.detail)}</p></div></details>`).join('')}</div>`;
  }

  // ---- FINAL MISSION（謎解き捜査） ----
  //   タブ：謎（6つ・その場で判定）／地図（ピンを押すと情報）／資料（8点）／告発（全部解いたら。1回だけ）
  const circled = (n) => '①②③④⑤⑥⑦⑧⑨⑩⑪⑫'[Number(n) - 1] || String(n);
  function huntView(g, play, head) {
    const H = g.hunt || {};
    const me = play.hunt || { solved: {}, tries: {}, solvedCount: 0, total: H.total || 0, lockUntil: 0, canAccuse: '', canSubmit: true, accused: null };
    if (local.huntGame !== g.id) { local.huntGame = g.id; local.huntTab = 'puzzles'; local.huntPin = ''; local.huntSeen = new Set(); }
    const coins = me.solvedCount * (H.puzzlePoints || 0);
    const team = !!me.team;
    const myTeam = team && ME ? ME.team : null;
    const accLine = me.accused
      ? `<span class="pill ok">告発ずみ：${esc(me.accused.value)}${me.accused.order ? `（${me.accused.order}番目）` : ''}</span>`
      : me.canAccuse ? `<span class="pill red">${team && !me.canSubmit ? '代表者が告発できる！' : '告発できる！'}</span>` : `<span class="pill">告発まで あと ${Math.max(0, me.total - me.solvedCount)} 問</span>`;
    const status = `<div class="card hunt-status">${head}
      ${team ? `<div class="hs-team">${myTeam ? `${Z.emblem(myTeam)}<b>${esc(myTeam.name)}</b>` : ''}<span>チーム戦 ・ 解いた謎はチーム全員の ◯</span></div>` : ''}
      <div class="hs-row"><div class="hs-n"><b>${me.solvedCount}</b><small>/ ${me.total} 謎</small></div><div class="hs-n"><b>+${coins}</b><small>COIN${team ? '（チーム）' : ''}</small></div><div class="hs-acc">${accLine}</div></div>
      <div class="hs-dots">${Array.from({ length: me.total }, (_, i) => `<i class="${(H.puzzles || [])[i] && me.solved[(H.puzzles || [])[i].id] ? 'on' : ''}"></i>`).join('')}</div></div>`;
    if (g.phase !== 'play') {
      const end = g.phase === 'result' ? `正解は、このあとの映像（Vol.6）で発表！<br>告発が当たった${team ? 'チーム' : '人'}に COIN が入ります` : '集計中…　正解は、このあとの映像で発表！';
      return `${status}<div class="card center"><div class="wait-anim">🔒</div><div class="big">捜査終了</div>
        <p>${me.accused ? `${team ? 'チームの告発' : 'あなたの告発'}：<b class="gold">${esc(me.accused.value)}</b>${me.accused.order ? `（${me.accused.order}番目）` : ''}` : '告発なし'}</p>
        <p class="muted">${end}</p></div>${huntMemoCard(H, me)}`;
    }
    const banner = H.lastChance
      ? `<div class="hunt-banner last">⏰ 残りわずか！ 謎が残っていても${team ? '代表者が' : ''}告発できる（${team ? 'チームで' : ''}1回だけ）</div>`
      : H.hints ? `<div class="hunt-banner">💡 ヒント ${H.hints} / ${(H.hintAt || []).length} 解禁中（謎のカードの下）</div>` : '';
    const tabs = [['puzzles', `🧩 謎 ${me.solvedCount}/${me.total}`], ['map', '🗺️ 地図'], ['docs', '📁 資料'], ['accuse', me.accused ? '✅ 告発' : me.canAccuse ? '🎯 告発' : '🔒 告発']];
    const tabBar = `<div class="hunt-tabs">${tabs.map(([k, lb]) => `<button class="${local.huntTab === k ? 'on' : ''}${k === 'accuse' && me.canAccuse && me.canSubmit && !me.accused ? ' hot' : ''}" data-act="huntTab" data-tab="${k}">${lb}</button>`).join('')}</div>`;
    let body = '';
    if (local.huntTab === 'map') body = huntMapCard(H);
    else if (local.huntTab === 'docs') body = docsCard() || '<div class="card center muted">資料はまだありません</div>';
    else if (local.huntTab === 'accuse') body = huntAccuseCard(g, H, me) + huntMemoCard(H, me);
    else body = huntPuzzleCards(H, me);
    return `${status}${banner}${tabBar}${body}`;
  }
  function huntLockHTML(me) {
    const left = (me.lockUntil || 0) - Z.now();
    if (left <= 0) return '';
    return `<div class="tap-lock on miss hunt-lock" data-lock-until="${me.lockUntil}">× ちがう…　<b>${Math.ceil(left / 1000)}</b> 秒まって、もう一度</div>`;
  }
  function huntPuzzleCards(H, me) {
    const lock = huntLockHTML(me);
    const cards = (H.puzzles || []).map((q) => {
      const done = me.solved[q.id];
      if (done) {
        return `<div class="card hunt-q solved"><div class="hq-head"><span class="hq-no">謎 ${q.no}</span><b>${esc(q.title)}</b><span class="pill ok">解決 +${q.points}</span></div>
          <div class="hq-ans">答え：<b>${esc(done.answer)}</b>${done.byName ? `<span class="hq-by">（${esc(done.byName)} さんが解いた）</span>` : ''}</div>${done.lead ? `<div class="hq-lead">🧩 わかったこと：${esc(done.lead)}</div>` : ''}${done.fact ? `<div class="hq-fact">🔎 ${esc(done.fact)}</div>` : ''}</div>`;
      }
      const tries = me.tries[q.id] || 0;
      return `<div class="card hunt-q"><div class="hq-head"><span class="hq-no">謎 ${q.no}</span><b>${esc(q.title)}</b>${tries ? `<span class="pill red">× ${tries}</span>` : ''}</div>
        ${q.where ? `<div class="hq-where">📍 ${esc(q.where)}</div>` : ''}
        <div class="q-prompt">${esc(q.prompt)}</div>
        ${q.image ? `<img class="hq-img" src="${esc(q.image)}" alt="">` : ''}
        ${q.diagram ? `<div class="hq-diagram">${Z.amida(q.diagram)}</div>` : ''}
        ${(q.hints || []).map((h, i) => `<div class="hq-hint">💡 ヒント${i + 1}：${esc(h)}</div>`).join('')}
        ${!q.hints.length && q.hintTotal ? `<div class="hq-hint wait">💡 ヒントは時間がたつと出ます</div>` : ''}
        <div class="hq-input"><input class="txt" data-q="${esc(q.id)}" value="${esc(local.text[q.id] || '')}" placeholder="答えを入力" autocomplete="off" enterkeyhint="done">
          <button class="btn sm" data-act="huntAnswer" data-q="${esc(q.id)}" ${lock ? 'disabled' : ''}>解答</button></div></div>`;
    }).join('');
    const all = me.total && me.solvedCount >= me.total;
    const concl = me.conclusion ? `<div class="hunt-concl">🕵️ ${esc(me.conclusion)}</div>` : '';
    const go = !all || me.accused ? ''
      : me.canSubmit ? `<div class="card center hunt-go"><div class="big">🎉 ${me.team ? 'チームで' : ''}謎を全部解いた！</div>${concl}<button class="btn" data-act="huntTab" data-tab="accuse">黒幕を告発する</button></div>`
        : `<div class="card center hunt-go"><div class="big">🎉 チームで謎を全部解いた！</div>${concl}<p>告発は代表の <b class="gold">${esc(me.leaderName || '代表者')}</b> さんが入れます。<br>チームで相談して、黒幕の名前を伝えよう</p></div>`;
    const tip = H.tip && !all ? `<div class="hunt-tip">${esc(H.tip)}</div>` : '';
    return `${lock}${tip}${go}${cards}`;
  }
  // 推理メモ：解いた謎ごとの「わかったこと」。6つ全部解くと「推理のまとめ」が出る（黒幕の正体につながる）
  function huntMemoCard(H, me) {
    const qs = H.puzzles || [];
    if (!qs.length) return '';
    const rows = qs.map((q) => {
      const d = me.solved[q.id];
      return d ? `<div class="hm-row on"><span class="hm-no">謎 ${q.no}</span><div><b>${esc(q.title)}：${esc(d.answer)}</b>${d.lead ? `<p>${esc(d.lead)}</p>` : ''}</div></div>`
        : `<div class="hm-row"><span class="hm-no">謎 ${q.no}</span><div><b>${esc(q.title)}</b><p class="muted">？？？（まだ解いていない）</p></div></div>`;
    }).join('');
    return `<div class="card hunt-memo"><h3>🧩 推理メモ（${me.solvedCount}/${me.total}）</h3>${rows}
      ${me.conclusion ? `<div class="hunt-concl">🕵️ ${esc(me.conclusion)}</div>` : `<p class="muted" style="font-size:12px;margin:6px 0 0">6つ全部解くと、黒幕につながる「推理のまとめ」が出る</p>`}</div>`;
  }
  function huntMapCard(H) {
    const m = H.map;
    if (!m) return '<div class="card center muted">地図がありません</div>';
    const pin = (m.pins || []).find((x) => x.id === local.huntPin);
    return `<div class="card hunt-map"><h3>🗺️ ${esc(m.title || '会場フロアマップ')}</h3>
      <p class="muted" style="font-size:13px;margin:0 0 6px">番号をタップすると、その場所の情報が出る。💻＝景品管理システムの端末　📷＝カメラ</p>
      <div class="hm-svg">${Z.caseMap(m, { sel: local.huntPin, seen: local.huntSeen })}</div>
      <div class="hm-chips">${(m.pins || []).map((x) => `<button class="${x.id === local.huntPin ? 'on' : ''}${local.huntSeen.has(x.id) ? ' seen' : ''}" data-act="pin" data-pin="${esc(x.id)}">${circled(x.no)} ${esc(x.title)}</button>`).join('')}</div></div>
      ${pin ? `<div class="card hunt-pin" id="huntPin"><div class="hq-head"><span class="hq-no">${circled(pin.no)}</span><b>${esc(pin.title)}</b></div><p class="hp-detail">${esc(pin.detail)}</p></div>` : ''}`;
  }
  function huntAccuseCard(g, H, me) {
    const team = !!me.team;
    const prize = `正しければ +${H.finalPoints || 0} COIN ＋ 早い順のボーナス（${(H.speedBonus || []).join('・')}）`;
    if (me.accused) {
      return `<div class="card center hunt-accused"><div class="code">ACCUSED</div><div class="wait-anim">🎯</div><div class="big">${team ? 'チームで告発しました' : '告発しました'}</div>
        <p>${team ? 'チームの告発' : 'あなたの告発'}：<b class="gold">${esc(me.accused.value)}</b>${team && me.accused.byName ? `<br><span class="muted">（${esc(me.accused.byName)} さんが入力）</span>` : ''}</p>${me.accused.order ? `<p class="big gold">${me.accused.order} 番目</p>` : ''}
        <p class="muted">正解は、このあとの映像（Vol.6）で発表！<br>当たっていたら +${H.finalPoints || 0} COIN と、早い順のボーナス（${(H.speedBonus || []).join('・')}）</p></div>`;
    }
    if (!me.canAccuse) {
      const left = Math.max(0, me.total - me.solvedCount);
      return `<div class="card center hunt-lockcard"><div class="wait-anim">🔒</div><div class="big">告発はまだできない</div>
        <p>${team ? 'チームで' : ''}謎をあと <b class="gold">${left}</b> 問解くと、告発できる。</p>
        <p class="muted">残り ${Math.round((H.lastChanceSec || 0) / 60)} 分になったら、謎が残っていても${team ? '代表者が' : 'だれでも'}告発できる。<br>告発は${team ? 'チームで' : ''}1回だけ。${prize}</p></div>`;
    }
    if (!me.canSubmit) {
      return `<div class="card center hunt-lockcard"><div class="wait-anim">🎯</div><div class="big">告発は代表者が入れます</div>
        <p>代表の <b class="gold">${esc(me.leaderName || '代表者')}</b> さんのスマホで、黒幕の名前を入れます。<br>チームで相談して、代表者に伝えよう。</p>
        <p class="muted">告発はチームで1回だけ。${prize}</p></div>`;
    }
    return `<div class="card hunt-accuse"><div class="code">FINAL ACCUSATION</div><h2>黒幕を告発せよ</h2>
      <div class="q-prompt">${esc(H.finalPrompt || '黒幕の名前を入力せよ')}</div>
      <p class="muted" style="font-size:13px">告発は${team ? 'チームで' : ''}1回だけ。${prize}。答えはこのあとの映像で発表</p>
      <div class="hq-input"><input class="txt" data-q="case_final" value="${esc(local.text.case_final || '')}" placeholder="黒幕の名前" autocomplete="off" enterkeyhint="done">
        <button class="btn sm" data-act="huntAccuse">告発</button></div></div>`;
  }

  // ---- sheet（まとめて回答） ----
  function sheetView(g, play, head) {
    const qs = sheetQs(g);
    const submitted = !!play.submitted;
    const open = g.phase === 'play' && !submitted;
    const watch = g.scope === 'team' && !!play.watchOnly;
    const edit = open && !watch;
    const results = play.results || {};
    const parts = [];
    if ((g.suspects || []).length) {
      parts.push(`<div class="card"><h3>SUSPECTS</h3><div class="suspects">${g.suspects.map(C).filter(Boolean).map((c) => `<div>${Z.character(c)}<div>${esc(c.name)}</div><small class="muted">${esc(c.role || '')}</small></div>`).join('')}</div></div>`);
    }
    if (g.showEvidence) parts.push(docsCard());
    const qhtml = qs.map((q, i) => {
      const revealed = q.answer !== undefined;
      const draft = play.drafts && play.drafts[q.id];
      const ans = play.answers ? play.answers[q.id] : undefined;
      const cur = submitted || !open ? ans : (draft ? draft.value : undefined);
      const res = results[q.id];
      let body;
      if (q.type === 'tap') body = tapHTML(q, cur || [], edit, revealed, res, edit ? tapLockOf(play, q.id) : null, edit ? play.tapCooldownSec : 0, { instant: !!play.tapInstant, misses: edit && play.tapMiss ? play.tapMiss[q.id] : null });
      else if (q.type === 'text') body = edit ? `<input class="txt" data-q="${esc(q.id)}" value="${esc(local.text[q.id] != null ? local.text[q.id] : (cur || ''))}" placeholder="答えを入力">` : `<div class="locked">${esc(cur || '（未回答）')}${revealed ? `<br>正解：${esc(q.answer)}` : ''}</div>`;
      else body = optionsHTML(q, { chosen: cur === undefined ? null : cur, answer: revealed ? q.answer : null, disabled: !edit, act: 'draft' });
      return `<div class="sq"><div class="sq-head"><span class="n">Q${i + 1}</span><span class="t">${esc(q.prompt.replace(/^Q\d+\s*/, ''))}</span><span class="p">${q.points ? q.points + ' COIN' : ''}</span></div>${body}
        ${revealed && res ? `<div class="center" style="margin-top:6px"><span class="pill ${res.score > 0 ? 'ok' : 'red'}">${res.score > 0 ? `◯ +${res.score} COIN` : '× 0 COIN'}</span></div>` : ''}
        ${draft && edit && g.scope === 'team' && q.type !== 'tap' && draft.by && draft.by !== ME.me.id ? `<div class="draft-by">最終更新：${esc((P(draft.by) || {}).name || '')}</div>` : ''}</div>`;
    }).join('');
    const allTap = g.scope === 'team' && qs.some((q) => q.type === 'tap') && !watch;
    // その場で判定する間違い探し（当たり ○・はずれ ×）。提出ボタンはなく、全部見つけたら自動で終わり
    const instant = !!play.tapInstant && qs.some((q) => q.type === 'tap');
    const rb = (g.rankBonus || []).filter((n) => n > 0);
    const rankNote = rb.length && open ? `<p class="pill gold" style="display:block;font-size:12px;margin:6px 0;line-height:1.5">🏁 チーム順位ボーナス ${rb.map((n, i) => `${i + 1}位 +${n}`).join('・')}<br>${instant ? '見つけた数が同じなら、先に見つけたチームが上！' : '見つけた数が同じなら、先に提出したチームが上！'}</p>` : '';
    const topNote = watch && open ? leaderLine(play) + rankNote
      : allTap && open ? rankNote + (instant ? '<p class="muted" style="font-size:13px;margin:6px 0">チームのだれかが見つけた ○ は、全員のスマホにすぐ出ます</p>' : '<p class="muted" style="font-size:13px;margin:6px 0">チームのみんなが付けた丸は、全員のスマホにすぐ出ます（色で誰の丸か分かります）</p>')
        : g.scope === 'team' && open ? '<p class="muted" style="font-size:13px">選んだ答えはチーム全員のスマホにリアルタイムで表示されます</p>' : '';
    const submitLine = !open ? '' : instant ? '<div class="watch-only">🔎 見つけたら、どんどんタップ！<br><span>全部見つけると自動で終わります（提出はいりません）</span></div>'
      : watch ? leaderLine(play)
      : g.scope === 'team' && !play.canSubmit && play.canSubmit !== undefined ? `<div class="watch-only">📱 提出は代表の <b>${esc(play.leaderName || '代表者')}</b> さんが行います<br><span>丸はみんなで付けられます。見つけたらどんどんタップ！（時間切れのときは、その時点の丸で自動提出）</span></div>`
        : `<button class="btn" data-act="sheetSubmit">${g.scope === 'team' ? 'チームの回答を提出' : '回答を提出'}</button>`;
    parts.push(`<div class="card">${head}${topNote}${qhtml}
      ${submitLine}
      ${submitted ? `<div class="locked">${play.submitted.complete ? '🎉 全部見つけた！' : instant ? '時間切れ！ 見つけた ○ で採点します' : play.submitted.auto ? '時間切れのため、その時点の回答で自動提出されました' : '提出済み！'}<br><span class="muted" style="font-weight:400">${play.submitted.complete ? 'ほかのチームを待て…' : '正解発表を待て…'}</span></div>` : ''}
      ${!open && !submitted && g.phase === 'closed' ? '<div class="locked">締切！</div>' : ''}</div>`);
    return parts.join('');
  }

  // 事業部別の問題は本人の分だけ ME.play.questions に届く
  function sheetQs(g) {
    const play = (ME && ME.play) || {};
    return (play.gameId === g.id && play.questions) || g.questions || [];
  }

  // 間違い探し：左の絵（見るだけ）と右の絵（タップで丸）。チーム戦は全員の丸を色分けで表示。🔍 で2倍に拡大（左右いっしょに動く）
  const MARK_COLORS = ['#ff5c6c', '#4fc8ec', '#f2c55c', '#5fd08a', '#a879f0', '#ff9f43', '#ff7ac8'];
  function markColor(pid) {
    const me = ME && ME.me;
    const members = V.participants.filter((p) => me && p.teamId === me.teamId).map((p) => p.id);
    const i = members.indexOf(pid);
    return MARK_COLORS[(i < 0 ? 0 : i) % MARK_COLORS.length];
  }
  // 間違い探しの「次の丸まで待つ」時間（チームのだれかが丸を付けると、全員が tapCooldownSec 秒待つ）。待ち中でなければ null
  function tapLockOf(play, qId) {
    const lk = play && play.tapLock && play.tapLock[qId];
    return lk && lk.until > Z.now() ? lk : null;
  }
  function tapHTML(q, taps, open, revealed, res, lock, cool, opt = {}) {
    const aspect = q.aspect || 0.75;
    const myId = ME && ME.me ? ME.me.id : '';
    const instant = !!opt.instant;
    const marks = (taps || []).map((t) => {
      const who = t.by ? P(t.by) : null;
      return `<span class="tap-mark ${instant ? 'ok' : ''} ${t.by && t.by === myId ? 'mine' : ''}" data-mx="${t.x}" data-my="${t.y}" style="left:${t.x}%;top:${t.y}%;--mc:${markColor(t.by || myId)}">${esc(who ? Z.initial(who) : '')}</span>`;
    }).join('');
    // はずれ（×）：押した場所に 2.5 秒だけ出す（描き直しても続きから消えていく）
    const misses = instant && Array.isArray(opt.misses) ? opt.misses.map((m) => {
      const ago = Math.max(0, Z.now() - (Number(m.at) || 0));
      return ago < 2500 ? `<span class="tap-x" style="left:${m.x}%;top:${m.y}%;animation-delay:-${ago}ms">×</span>` : '';
    }).join('') : '';
    const hit = new Set((res && res.hits) || []);
    const spots = revealed && q.spots ? q.spots.map((s, i) => `<span class="tap-spot ${hit.has(i) ? 'hit' : 'miss'}" style="left:${s.x}%;top:${s.y}%;width:${s.r * 2}%;height:${(s.r * 2) / aspect}%"></span>`).join('') : '';
    const counts = {};
    for (const t of taps || []) if (t.by) counts[t.by] = (counts[t.by] || 0) + 1;
    const legend = Object.entries(counts).map(([pid, n]) => `<span class="who"><i style="background:${markColor(pid)}"></i>${esc((P(pid) || {}).name || '')} ${n}</span>`).join('');
    const z = local.zoom ? 'zoom' : '';
    const left = lock ? Math.max(1, Math.ceil((lock.until - Z.now()) / 1000)) : 0;
    const lockBar = !open ? ''
      : instant ? (lock ? `<div class="tap-lock on miss" data-lock-until="${lock.until}"><span>❌ はずれ！ チーム全員 あと <b>${left}</b> 秒</span><small>${lock.by === myId ? 'あなたがはずれ' : `${esc(lock.byName || 'チームの人')}さんがはずれ`}・よく見て次をさがそう</small></div>`
        : `<div class="tap-lock ready">🔎 当たり ○ ／ はずれ ×<small>${cool ? `はずれると、チーム全員が ${cool} 秒ストップ。よく見てからタップ！` : '見つけたらタップ！'}</small></div>`)
      : !cool ? ''
      : lock ? `<div class="tap-lock on" data-lock-until="${lock.until}"><span>⏳ 次の丸まで あと <b>${left}</b> 秒</span><small>${lock.by === myId ? 'あなたが丸を付けました' : `${esc(lock.byName || 'チームの人')}さんが丸を付けました`}・丸を消すのは今でもできます</small></div>`
        : `<div class="tap-lock ready">✅ 丸を付けられます<small>1つ付けると、チーム全員が ${cool} 秒待ち。よく見てからタップ！</small></div>`;
    return `<div class="tap-tools"><button class="btn sm ${local.zoom ? 'on' : ''}" data-act="zoom">${local.zoom ? '🔍 元の大きさ' : '🔍 拡大して見る'}</button>
        ${revealed ? `<span class="muted" style="font-size:12px">緑の円＝正解の場所（◎ 見つけた／点線 見つけられなかった）</span>` : ''}</div>
      <div class="tap-scroll ${z}" data-scroll-key="L:${esc(q.id)}"><div class="tap-wrap"><img src="${esc(q.image)}" alt=""><span class="lbl">左の絵（見るだけ）</span></div></div>
      ${lockBar}
      <div class="tap-scroll ${z}" data-scroll-key="R:${esc(q.id)}"><div class="tap-wrap ${lock ? 'cool' : ''}" ${open ? `data-tap="${esc(q.id)}"` : ''}><img src="${esc(q.image2 || q.image)}" alt=""><span class="lbl">右の絵 ・ ここをタップ</span>${spots}${marks}${misses}</div></div>
      <div class="tap-info">${instant ? `<span>見つけた <b>${(taps || []).length}</b> / ${q.maxTaps}</span>` : `<span>丸 <b>${(taps || []).length}</b> / ${q.maxTaps}</span>${open ? '<span class="muted" style="font-size:12px">丸をもう一度タップで消せます</span>' : ''}`}</div>
      ${legend ? `<div class="tap-legend">${legend}</div>` : ''}`;
  }

  // ---- rush（連続回答） ----
  function rushView(g, play, head) {
    const r = play.rush;
    if (g.phase === 'play' && (!r || !r.question)) {
      if (r && r.finished) return `<div class="card center">${head}<div class="wait-anim">🏁</div><div class="big">全問クリア！</div><p>正解 ${r.correct} 問</p></div>`;
      // スタート前（会場の「3・2・1・スタート！」まで）は問題を出さない
      const ts = Z.timerState(V.timer);
      if ((r && r.waiting) || (ts && ts.countdown > 0)) {
        return `<div class="card center">${head}<div class="wait-anim">🏁</div><div class="big">スタートまで あと <b class="gold rush-lead">${ts ? Math.max(1, Math.ceil(ts.countdown)) : ''}</b> 秒</div>
          <p>会場の「3・2・1・スタート！」で問題が出ます。<br>スマホを持って待とう！</p></div>`;
      }
      return `<div class="card center">${head}<div class="wait-anim">❓</div><div class="big">スタート！</div></div>`;
    }
    if (g.phase !== 'play') {
      return `<div class="card center">${head}<div class="wait-anim">🏁</div><div class="big">TIME UP!</div>
        <div class="rush-stats"><div><b>${r ? r.correct : 0}</b><small>正解</small></div><div><b>${r ? r.answered : 0}</b><small>回答</small></div></div><p class="muted">結果発表を待て…</p></div>`;
    }
    const q = r.question;
    const spinning = r.lockUntil && Z.now() < r.lockUntil;
    if (spinning) setTimeout(renderAll, Math.max(50, r.lockUntil - Z.now() + 30));
    return `<div class="card">${head}
      <div class="rush-stats" style="margin-top:10px"><div><b>${r.correct}</b><small>正解</small></div><div><b>${r.answered}</b><small>回答</small></div><div><b>${(r.correct || 0) * (Number(g.pointsPerCorrect) || 0) || '-'}</b><small>COIN</small></div></div>
      <div class="code">❓ ハテナボックス #${r.idx + 1}</div><div class="q-prompt">${esc(q.prompt)}</div>
      ${optionsHTML(q, { act: 'rush' })}</div>
      ${spinning ? '<div class="spin"><div class="car">🏎️</div>スピン中…</div>' : ''}`;
  }

  // ---------------------------------------------------------
  // 他タブ
  // ---------------------------------------------------------
  function evidenceCard(all, ids) {
    const list = ids ? V.evidence.filter((e) => ids.includes(e.id)) : V.evidence;
    if (!list.length) return all ? '<div class="card center muted">まだ証拠はありません</div>' : '';
    return `<div class="card"><h3>EVIDENCE ${ids ? 'ACQUIRED' : `${V.evidence.length}/${V.evidenceIds.length}`}</h3>${list.map((e) => `<div class="ev"><b>${esc(e.id)}</b><strong>${esc(e.title)}</strong>${e.imageUrl ? `<img src="${esc(e.imageUrl)}" alt="">` : ''}<p>${esc(e.detail)}</p></div>`).join('')}</div>`;
  }

  function missionsView() {
    const ms = ME.missions || [];
    if (!ms.length) return evidenceCard(true);
    return `<div class="card"><h3>PERSONAL MISSIONS</h3>${ms.length ? ms.map((m) => `<div style="padding:12px 0;border-bottom:1px solid rgba(255,255,255,.08)">
        <div style="display:flex;gap:8px;align-items:center"><b style="flex:1">${esc(m.title)}</b><span class="pill ${m.done ? 'ok' : 'gold'}">${m.done ? '達成 ✓' : '+' + m.coin + ' COIN'}</span></div>
        <div class="muted" style="font-size:14px;margin-top:6px;line-height:1.5">${esc(m.description || '')}</div></div>`).join('') : '<p class="muted">現在あなたへの秘密ミッションはありません</p>'}
      <p class="muted" style="font-size:12px">※ 達成したら運営に申告してください。運営が確認すると COIN が加算されます。</p></div>
      ${evidenceCard(true)}`;
  }

  function passportView() {
    const m = ME.me;
    const t = ME.team;
    const stamps = V.gamesSummary.map((g) => {
      const got = (ME.stamps || []).includes(g.id);
      return `<div class="stamp ${got ? 'got' : ''}">${got ? `<b>${esc(g.code)}</b>CLEAR` : esc(g.code)}<span style="font-size:9px">${esc(g.title)}</span></div>`;
    }).join('');
    const caps = ME.captures || [];
    const mons = V.monsters.filter((x) => !(ME.partner && ME.partner.chain.includes(x.id)));
    const partner = ME.partner ? M(ME.partner.chain[ME.partner.stage] || ME.partner.chain[0]) : null;
    return `<div class="passport"${t && t.logo ? ` style="--pp-emblem:url('${esc(t.logo)}')"` : ''}><div class="code" style="margin-bottom:10px">LIVANT AGENT PASSPORT</div>
        <div class="row">${Z.avatar(m)}<div><div class="nm">${esc(m.name)}</div>
          <div class="meta">ID ${esc(m.agentId || '')}<br>${t ? `UNIT ${esc(t.unit || '-')} ／ ${esc(t.name)}` : ''}${m.title ? `<br>${esc(m.title)}` : ''}<br>${m.role === 'child' ? 'JUNIOR AGENT' : 'AGENT'}</div></div></div>
        <button class="btn secondary" style="margin-top:14px;padding:8px;font-size:13px" data-act="logoutAsk">名前を選び直す（ログアウト）</button></div>
      <div class="card" style="margin-top:14px"><h3>MISSION STAMPS</h3><div class="stamps">${stamps}</div></div>
      ${partner ? `<div class="card"><h3>PARTNER</h3><div class="partner"><div class="pic">${Z.monsterSVG(partner)}</div><div><div class="big">${esc(partner.name)}</div><div class="muted">${esc(partner.type)}タイプ ・ 進化段階 ${ME.partner.stage + 1}/${ME.partner.chain.length}</div>${partner.ability ? `<div style="margin-top:6px;font-size:14px">${esc(partner.ability)}</div>` : ''}</div></div></div>` : ''}
      <div class="card"><h3>MONSTER DEX ${caps.length}/${mons.length}</h3><div class="dex-grid">${mons.map((x) => `<div class="dex-cell ${caps.includes(x.id) ? '' : 'no'}"><div class="pic">${Z.monsterSVG(x)}</div><span>${caps.includes(x.id) ? esc(x.name) : '？？？'}</span></div>`).join('')}</div></div>`;
  }

  function coinView() {
    const hist = ME.ledger || [];
    return `<div class="card coin-big"><div class="code">TOTAL</div><div class="n">${Z.fmtNum(ME.coins)}</div><div class="muted">COIN</div>
        <div class="bounty">WANTED ${esc(Z.fmtBounty(ME.coins, V.meta.wantedRate, V.meta.wantedUnit))}</div>
        ${ME.me.competing ? `<p style="margin:12px 0 0">${ME.me.role === 'child' ? 'ジュニア' : '個人'}ランキング <b class="gold">${ME.rank || '-'}位</b> / ${ME.rankTotal}</p>` : ''}
        ${ME.team ? `<p class="muted" style="margin:4px 0 0">${esc(ME.team.name)}：${ME.team.score} pt（${ME.team.rank || '-'}位）</p>` : ''}</div>
      <div class="card"><h3>HISTORY</h3><ul class="hist">${hist.length ? hist.map((e) => `<li><span class="tm">${Z.clock(e.at)}</span><span>${esc(e.reason)}${e.kind === 't' ? ' <span class="pill">チーム</span>' : ''}</span><span class="amt ${e.amount < 0 ? 'neg' : ''}">${e.amount > 0 ? '+' : ''}${e.amount}</span></li>`).join('') : '<li class="muted">まだ COIN はありません</li>'}</ul></div>`;
  }

  function teamView() {
    const t = ME.team;
    const members = t ? V.participants.filter((p) => p.teamId === t.id) : [];
    return `${t ? `<div class="card"><div class="t-head">${Z.emblem(t)}<div><div class="t-un">UNIT ${esc(t.unit || '')}</div><div class="t-nm">${esc(t.name)}</div></div></div>
        <p>チームスコア <b class="gold">${t.score}</b> ・ ${t.rank || '-'}位</p>
        ${members.map((p) => `<div class="rank-row ${p.id === ME.me.id ? 'me' : ''}">${Z.avatar(p)}<span>${esc(p.name)}${t.leaderId === p.id ? ' 👑' : ''}</span><span class="sc" style="font-size:12px;color:${p.online ? 'var(--ok)' : 'var(--muted)'}">${p.online ? '● ONLINE' : p.joined ? '○ OFFLINE' : '未ログイン'}</span></div>`).join('')}</div>` : '<div class="card">チーム未設定</div>'}
      <div class="card"><h3>UNIT RANKING</h3>${V.scores.teams.map((r) => { const tt = T(r.tid) || {}; return `<div class="rank-row ${t && r.tid === t.id ? 'me' : ''}"><span class="rk">${r.rank}</span>${Z.emblem(tt)}${esc(tt.name)}<span class="sc">${r.score}</span></div>`; }).join('')}</div>`;
  }

  // ---------------------------------------------------------
  // 通知・演出
  // ---------------------------------------------------------
  function onMe(prev, m) {
    // 新着通知
    for (const n of m.notifications || []) {
      if (seenNotes.has(n.id)) continue;
      seenNotes.add(n.id);
      if (notesInit) { unread += 1; Z.toast(n.text, n.kind === 'coin' || n.kind === 'mission' ? 'ok' : ''); vibrate(80); }
    }
    notesInit = true;
    // 正解・不正解の演出
    const g = V && V.game;
    const play = m.play || {};
    if (g && g.mode === 'host' && play.result && g.phase === 'reveal') {
      const k = `${g.id}:${play.qId}`;
      if (lastResultKey !== k) {
        lastResultKey = k;
        if (prev) flashFx(play.result.correct || play.result.score > 0 ? '◯' : '×', play.result.correct || play.result.score > 0 ? 'ok' : 'ng');
      }
    }
    // FINAL MISSION（チーム戦）：チームのだれかが謎を解いたら、みんなのスマホにお知らせ
    if (g && g.mode === 'hunt' && play.hunt && play.hunt.team) {
      const k = `${g.id}`;
      const ids = Object.keys(play.hunt.solved || {});
      if (huntSolvedSeen.key !== k) { huntSolvedSeen.key = k; huntSolvedSeen.ids = new Set(ids); }
      for (const id of ids) {
        if (huntSolvedSeen.ids.has(id)) continue;
        huntSolvedSeen.ids.add(id);
        const sv = play.hunt.solved[id];
        const q = ((g.hunt && g.hunt.puzzles) || []).find((x) => x.id === id);
        if (prev && sv && sv.by && m.me && sv.by !== m.me.id) { Z.toast(`◯ ${sv.byName || 'チームの仲間'} さんが 謎 ${q ? q.no : ''}「${q ? q.title : ''}」を解いた！`, 'ok'); vibrate([40, 30, 40]); }
      }
    }
    // 進化
    if (m.partner) {
      if (lastStage !== null && m.partner.stage > lastStage) {
        const mon = M(m.partner.chain[m.partner.stage]);
        const el = $('#fxLayer');
        el.innerHTML = `<div class="fx evo"><div class="pic">${Z.monsterSVG(mon)}</div><b>おめでとう！</b><br>${esc(mon ? mon.name : '')} に進化した！</div>`;
        el.classList.remove('hidden');
        vibrate([100, 60, 100, 60, 200]);
        setTimeout(() => el.classList.add('hidden'), 3200);
      }
      lastStage = m.partner.stage;
    }
  }

  function flashFx(text, cls) {
    const el = $('#fxLayer');
    el.innerHTML = `<div class="fx ${cls}">${esc(text)}</div>`;
    el.classList.remove('hidden');
    vibrate(cls === 'ok' ? 60 : [60, 40, 60]);
    clearTimeout(flashFx._t);
    flashFx._t = setTimeout(() => el.classList.add('hidden'), 800);
  }

  function autoTab() {
    const g = V.game;
    const k = `${V.scene ? V.scene.id : ''}:${V.phase}:${V.qIndex}`;
    if (k === lastPhaseKey) return;
    lastPhaseKey = k;
    if (g && ['memory', 'question', 'play', 'reveal', 'result'].includes(g.phase)) tab = 'play';
    if (V.scene && ['story', 'vs', 'lobby'].includes(V.scene.type)) tab = tab === 'play' ? 'play' : tab;
  }

  function openOverlay(html, kind = '') {
    const o = $('#overlay');
    o.dataset.kind = kind;
    o.innerHTML = `<div class="sheet">${html}</div>`;
    o.classList.remove('hidden');
  }
  function closeOverlay() { const o = $('#overlay'); o.classList.add('hidden'); o.innerHTML = ''; o.dataset.kind = ''; }
  $('#overlay').addEventListener('click', (e) => { if (e.target.id === 'overlay') closeOverlay(); });

  // ---------------------------------------------------------
  // 操作
  // ---------------------------------------------------------
  document.addEventListener('click', async (e) => {
    const tabBtn = e.target.closest('#tabs button');
    if (tabBtn) { tab = tabBtn.dataset.tab; lastKey = ''; renderAll(); window.scrollTo(0, 0); return; }
    const tapEl = e.target.closest('[data-tap]');
    if (tapEl) return onTap(e, tapEl);
    const el = e.target.closest('[data-act]');
    if (!el) return;
    const act = el.dataset.act;
    const g = V && V.game;
    const play = (ME && ME.play) || {};
    Z.audioUnlock();
    switch (act) {
      case 'cheer': return sendCheer(el);
      case 'zoom': local.zoom = !local.zoom; lastKey = ''; renderAll(); return;
      case 'claim': {
        const p = P(el.dataset.pid);
        if (!p) return;
        openOverlay(`<div class="center"><div style="font-size:40px">${Z.avatar(p)}</div><p class="big">${esc(p.name)}</p><p class="muted">この名前でログインしますか？</p>
          ${p.online ? '<p style="color:var(--danger);font-size:14px">※ 別の端末でログイン中です。本人であればそのまま進めてOKです。</p>' : ''}
          <button class="btn" data-act="claimOk" data-pid="${esc(p.id)}">ログインする</button><button class="btn secondary" data-act="close">戻る</button></div>`);
        return;
      }
      case 'claimOk': {
        const r = await Z.emit(socket, 'player:claim', { pid: el.dataset.pid });
        closeOverlay();
        if (!r.ok) return Z.toast(r.error || 'ログインできませんでした', 'error');
        token = r.token;
        tokenInvalid = false;
        localStorage.setItem(LS_KEY, token);
        socket.auth.token = token;
        return;
      }
      case 'close': return closeOverlay();
      case 'logoutAsk':
        openOverlay(`<div class="center"><p class="big">${esc(ME && ME.me ? ME.me.name : '')}</p><p class="muted">ログアウトして、名前の一覧に戻りますか？<br>（ポイントや回答は消えません）</p>
          <button class="btn" data-act="logoutOk">ログアウトする</button><button class="btn secondary" data-act="close">戻る</button></div>`);
        return;
      case 'logoutOk': {
        const r = await Z.emit(socket, 'player:logout');
        if (!r.ok) { closeOverlay(); return Z.toast(r.error || 'ログアウトできませんでした', 'error'); }
        return forgetMe();
      }
      case 'notes': {
        unread = 0;
        renderTop();
        const notes = ME.notifications || [];
        openOverlay(`<h3 class="code">NOTIFICATIONS</h3>${notes.length ? notes.map((n) => `<div class="note">${n.characterId ? Z.character(C(n.characterId)) : '<span style="font-size:22px">📡</span>'}<div><span class="tm mono muted" style="font-size:11px">${Z.clock(n.at)}</span><br>${esc(n.text)}</div></div>`).join('') : '<p class="muted">通知はありません</p>'}
          <button class="btn secondary" style="margin-top:14px" data-act="close">閉じる</button>`);
        return;
      }
      case 'pick': local.sel[el.dataset.q] = Number(el.dataset.i); lastKey = ''; return renderAll();
      case 'draft': {
        const q = findQ(el.dataset.q);
        if (!q || !g) return;
        const r = await Z.emit(socket, 'player:draft', { gameId: g.id, qId: q.id, value: Number(el.dataset.i) });
        if (!r.ok) Z.toast(r.error, 'error');
        return;
      }
      case 'submit': {
        if (!g || busy) return;
        const q = g.question;
        let value;
        if (q.type === 'text') value = local.text[q.id] || '';
        else if (g.scope === 'team') value = play.draft ? play.draft.value : null;
        else value = local.sel[q.id];
        if (value === null || value === undefined || String(value).trim() === '') return Z.toast(q.type === 'text' ? '答えを入力してください' : '答えを選んでください', 'error');
        if (q.type === 'text') {
          openOverlay(`<div class="center"><p class="muted">この答えで決定しますか？</p><p class="big gold" style="word-break:break-all">${esc(value)}</p><p class="muted">決定後は変更できません</p>
            <button class="btn" data-act="submitTextOk">決定する</button><button class="btn secondary" data-act="close">戻る</button></div>`);
          return;
        }
        busy = true;
        const r = await Z.emit(socket, 'player:answer', { gameId: g.id, qId: q.id, value });
        busy = false;
        if (!r.ok) Z.toast(r.error, 'error'); else vibrate(40);
        return;
      }
      case 'sheetSubmit': {
        if (!g || busy) return;
        const qs = sheetQs(g);
        const missing = qs.filter((q) => !(play.drafts && play.drafts[q.id] && play.drafts[q.id].value !== null && !(Array.isArray(play.drafts[q.id].value) && !play.drafts[q.id].value.length))).length;
        openOverlay(`<div class="center"><p class="big">回答を提出しますか？</p>${missing ? `<p style="color:var(--danger)">未回答が ${missing} 問あります</p>` : ''}<p class="muted">提出後は変更できません</p>
          <button class="btn" data-act="sheetSubmitOk">提出する</button><button class="btn secondary" data-act="close">戻る</button></div>`);
        return;
      }
      case 'submitTextOk': {
        closeOverlay();
        const q = g && g.question;
        if (!q || busy) return;
        busy = true;
        const r = await Z.emit(socket, 'player:answer', { gameId: g.id, qId: q.id, value: local.text[q.id] || '' });
        busy = false;
        if (!r.ok) Z.toast(r.error, 'error'); else { vibrate(60); Z.toast('回答しました！', 'ok'); }
        return;
      }
      case 'sheetSubmitOk': {
        closeOverlay();
        busy = true;
        // テキスト回答の下書きを送ってから提出
        for (const q of sheetQs(g).filter((x) => x.type === 'text')) {
          if (local.text[q.id] != null) await Z.emit(socket, 'player:draft', { gameId: g.id, qId: q.id, value: local.text[q.id] });
        }
        const r = await Z.emit(socket, 'player:submitSheet', { gameId: g.id });
        busy = false;
        if (!r.ok) Z.toast(r.error, 'error'); else { vibrate(60); Z.toast('提出しました！', 'ok'); }
        return;
      }
      case 'quick': {
        const q = g && g.question;
        if (!q || busy || play.answer || q.id !== el.dataset.q) return;
        busy = true;
        local.sel[q.id] = Number(el.dataset.i);
        const r = await Z.emit(socket, 'player:answer', { gameId: g.id, qId: q.id, value: Number(el.dataset.i) });
        busy = false;
        if (!r.ok) Z.toast(r.error, 'error'); else vibrate(40);
        return;
      }
      case 'huntTab': local.huntTab = el.dataset.tab || 'puzzles'; lastKey = ''; renderAll(); window.scrollTo(0, 0); return;
      case 'pin': {
        local.huntPin = el.dataset.pin || '';
        if (local.huntPin) local.huntSeen.add(local.huntPin);
        lastKey = ''; renderAll();
        const pc = document.getElementById('huntPin');
        if (pc && pc.scrollIntoView) pc.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        return;
      }
      case 'huntAnswer': {
        const qId = el.dataset.q;
        const inp = document.querySelector(`input.txt[data-q="${CSS.escape(qId)}"]`);
        const value = String((inp ? inp.value : local.text[qId]) || '').trim();
        if (!g || g.mode !== 'hunt' || busy) return;
        if (!value) { Z.toast('答えを入力してね', 'error'); return; }
        busy = true;
        const r = await Z.emit(socket, 'player:hunt', { gameId: g.id, qId, value });
        busy = false;
        if (!r.ok) { Z.toast(r.error, 'error'); return; }
        if (r.correct) {
          local.text[qId] = '';
          flashFx('◯', 'ok');
          const hp = (ME && ME.play && ME.play.hunt) || {};
          if (r.already) Z.toast('この謎は、もうチームのだれかが解いたよ', 'ok');
          else Z.toast(r.solved >= r.total ? `正解！ +${r.score} COIN　謎を全部解いた！ ${hp.team && !hp.canSubmit ? '代表者に黒幕を伝えよう' : '告発しよう'}` : `正解！ +${r.score} COIN`, 'ok');
          if (r.solved >= r.total) { local.huntTab = 'accuse'; lastKey = ''; }
        } else flashFx('×', 'ng');
        return;
      }
      case 'huntAccuse': {
        const inp = document.querySelector('input.txt[data-q="case_final"]');
        const value = String((inp ? inp.value : local.text.case_final) || '').trim();
        if (!value) { Z.toast('黒幕の名前を入力してね', 'error'); return; }
        local.text.case_final = value;
        openOverlay(`<h3>告発は1回だけ</h3><p class="big center">「<b class="gold">${esc(value)}</b>」</p><p class="center">この名前で告発する？</p>
          <button class="btn" data-act="huntAccuseOk">告発する</button><button class="btn secondary" data-act="close">戻る</button>`);
        return;
      }
      case 'huntAccuseOk': {
        if (!g || g.mode !== 'hunt' || busy) return;
        busy = true;
        const r = await Z.emit(socket, 'player:accuse', { gameId: g.id, value: local.text.case_final || '' });
        busy = false;
        closeOverlay();
        if (!r.ok) { Z.toast(r.error, 'error'); return; }
        vibrate([80, 40, 160]);
        Z.toast(`${(ME && ME.play && ME.play.hunt && ME.play.hunt.team) ? 'チームで' : ''}告発しました（${r.order}番目）。答えは Vol.6 で！`, 'ok');
        lastKey = ''; renderAll();
        return;
      }
      case 'rush': {
        if (!g || busy || !play.rush || !play.rush.question) return;
        busy = true;
        const r = await Z.emit(socket, 'player:rush', { gameId: g.id, qId: play.rush.question.id, value: Number(el.dataset.i) });
        busy = false;
        if (r.ok) flashFx(r.correct ? '◯' : '×', r.correct ? 'ok' : 'ng');
        else if (r.error && !/スピン/.test(r.error)) Z.toast(r.error, 'error');
        return;
      }
      default:
    }
  });

  // 拡大中：左右の絵をいっしょにスクロール
  let syncing = false;
  document.addEventListener('scroll', (e) => {
    const el = e.target;
    if (syncing || !el.dataset || !el.dataset.scrollKey) return;
    const id = el.dataset.scrollKey.slice(2);
    const other = document.querySelector(`[data-scroll-key="${el.dataset.scrollKey[0] === 'L' ? 'R' : 'L'}:${CSS.escape(id)}"]`);
    if (!other) return;
    syncing = true;
    other.scrollLeft = el.scrollLeft;
    other.scrollTop = el.scrollTop;
    requestAnimationFrame(() => { syncing = false; });
  }, true);

  // 盤面うめ：選んだらすぐ保存（盤面ごと送る）
  document.addEventListener('change', async (e) => {
    const el = e.target;
    if (!el.classList || !el.classList.contains('gsel')) return;
    const g = V && V.game;
    const q = g && g.question;
    if (!q || q.id !== el.dataset.q || !local.grid[q.id]) return;
    local.grid[q.id][Number(el.dataset.cell)] = el.value;
    el.blur();
    lastKey = '';
    renderAll();
    vibrate(20);
    const r = await Z.emit(socket, 'player:answer', { gameId: g.id, qId: q.id, value: local.grid[q.id].slice() });
    if (!r.ok) Z.toast(r.error, 'error');
  });
  document.addEventListener('focusout', (e) => {
    if (e.target && e.target.classList && e.target.classList.contains('gsel')) setTimeout(() => { lastKey = ''; renderAll(); }, 0);
  });

  document.addEventListener('input', (e) => {
    const el = e.target;
    if (!el.classList.contains('txt')) return;
    local.text[el.dataset.q] = el.value;
    const g = V && V.game;
    if (g && g.mode === 'sheet') {
      clearTimeout(el._t);
      el._t = setTimeout(() => Z.emit(socket, 'player:draft', { gameId: g.id, qId: el.dataset.q, value: el.value }), 500);
    }
  });

  // FINAL MISSION：入力欄で Enter（変換中は除く）→ 解答／告発
  document.addEventListener('keydown', (e) => {
    const el = e.target;
    if (e.key !== 'Enter' || e.isComposing || !el.classList || !el.classList.contains('txt')) return;
    const g = V && V.game;
    if (!g || g.mode !== 'hunt') return;
    e.preventDefault();
    const btn = el.dataset.q === 'case_final' ? document.querySelector('[data-act="huntAccuse"]') : document.querySelector(`[data-act="huntAnswer"][data-q="${CSS.escape(el.dataset.q)}"]`);
    if (btn && !btn.disabled) btn.click();
  });

  function findQ(qId) {
    const g = V && V.game;
    if (!g) return null;
    if (g.question && g.question.id === qId) return g.question;
    return sheetQs(g).find((q) => q.id === qId) || null;
  }

  // 丸を付ける／消す。位置は「絵が実際に表示されている部分」に対する割合（%）。
  // 見えている丸の上をタップしたときだけ「消す」、それ以外は「付ける」。サーバーで1つずつ足し引きするので、
  // チームの何人かが同じ違いを同時に押しても丸は消えない
  async function onTap(e, wrap) {
    const g = V && V.game;
    const q = findQ(wrap.dataset.tap);
    const img = wrap.querySelector('img');
    if (!g || !q || !img) return;
    const rect = img.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    if (ME && ME.play && ME.play.tapInstant) return onTapInstant(e, wrap, g, q, rect);
    let hitMark = null;
    let best = 22; // 丸（直径32px）の上か、そのすぐ近く
    wrap.querySelectorAll('.tap-mark:not(.pending)').forEach((m) => {
      const r = m.getBoundingClientRect();
      const d = Math.hypot(r.left + r.width / 2 - e.clientX, r.top + r.height / 2 - e.clientY);
      if (d <= best) { best = d; hitMark = m; }
    });
    if (hitMark) {
      vibrate(15);
      hitMark.classList.add('pending');
      const r = await Z.emit(socket, 'player:tap', { gameId: g.id, qId: q.id, x: Number(hitMark.dataset.mx), y: Number(hitMark.dataset.my), remove: true });
      hitMark.classList.remove('pending');
      if (!r.ok) Z.toast(r.error, 'error');
      return;
    }
    const x = ((e.clientX - rect.left) / rect.width) * 100;
    const y = ((e.clientY - rect.top) / rect.height) * 100;
    if (x < 0 || x > 100 || y < 0 || y > 100) return;
    // 待ち時間中は付けられない（サーバーでも同じ判定をする）
    const lock = tapLockOf(ME && ME.play, q.id);
    if (lock) {
      vibrate([30, 40, 30]);
      Z.toast(`次の丸は あと${Math.max(1, Math.ceil((lock.until - Z.now()) / 1000))}秒 で付けられます`, 'error');
      return;
    }
    vibrate(20);
    // 押した場所にすぐ仮の丸を出す（サーバーから全員の丸が届いたら置き換わる）
    const tmp = document.createElement('span');
    tmp.className = 'tap-mark pending';
    tmp.style.left = x + '%';
    tmp.style.top = y + '%';
    wrap.appendChild(tmp);
    const r = await Z.emit(socket, 'player:tap', { gameId: g.id, qId: q.id, x: Math.round(x * 100) / 100, y: Math.round(y * 100) / 100 });
    tmp.remove();
    if (!r.ok) Z.toast(r.error, 'error');
  }

  // その場で判定：当たり → ○（その違いの場所に。チーム全員に共有）、はずれ → ×（チーム全員が少しのあいだ押せない）
  async function onTapInstant(e, wrap, g, q, rect) {
    const x = ((e.clientX - rect.left) / rect.width) * 100;
    const y = ((e.clientY - rect.top) / rect.height) * 100;
    if (x < 0 || x > 100 || y < 0 || y > 100) return;
    const lock = tapLockOf(ME && ME.play, q.id);
    if (lock) {
      vibrate([30, 40, 30]);
      Z.toast(`はずれのあとなので、あと${Math.max(1, Math.ceil((lock.until - Z.now()) / 1000))}秒 待ってね`, 'error');
      return;
    }
    if (wrap.dataset.busy) return;
    wrap.dataset.busy = '1';
    vibrate(15);
    const tmp = document.createElement('span');
    tmp.className = 'tap-mark pending';
    tmp.style.left = x + '%';
    tmp.style.top = y + '%';
    wrap.appendChild(tmp);
    const r = await Z.emit(socket, 'player:tap', { gameId: g.id, qId: q.id, x: Math.round(x * 100) / 100, y: Math.round(y * 100) / 100 });
    delete wrap.dataset.busy;
    tmp.remove();
    if (!r.ok) { Z.toast(r.error, 'error'); return; }
    if (r.hit) {
      vibrate([40, 30, 60]);
      Z.toast(r.done ? '🎉 全部見つけた！' : `⭕ 当たり！（${r.count} / ${r.total}）`, 'ok');
    } else if (r.miss) {
      vibrate([120, 60, 120]);
      const xm = document.createElement('span');
      xm.className = 'tap-x';
      xm.textContent = '×';
      xm.style.left = x + '%';
      xm.style.top = y + '%';
      wrap.appendChild(xm);
      setTimeout(() => xm.remove(), 2600);
      Z.toast(r.wait ? `❌ はずれ… チーム全員 ${r.wait}秒 ストップ` : '❌ はずれ…', 'error');
    } else if (r.dup) {
      Z.toast('そこはもう見つけた場所だよ！', 'info');
    }
  }

  // 間違い探しの待ち時間の表示（残り秒数）。0 になったら描き直して、また丸を付けられるようにする
  function tickTapLock() {
    const els = document.querySelectorAll('.tap-lock[data-lock-until]');
    if (!els.length) return;
    let done = false;
    els.forEach((el) => {
      const left = Number(el.dataset.lockUntil) - Z.now();
      if (left <= 0) { done = true; el.removeAttribute('data-lock-until'); return; }
      const b = el.querySelector('b');
      const n = String(Math.max(1, Math.ceil(left / 1000)));
      if (b && b.textContent !== n) b.textContent = n;
    });
    if (done) renderAll();
  }

  // ---------------------------------------------------------
  // タイマーバー
  // ---------------------------------------------------------
  function tick() {
    requestAnimationFrame(tick);
    tickTapLock();
    const bar = $('#timebar');
    if (!V || !ME || tab !== 'play') { bar.classList.add('hidden'); return; }
    const ts = Z.timerState(V.timer);
    if (!ts) { bar.classList.add('hidden'); return; }
    bar.classList.remove('hidden');
    const frac = ts.total ? ts.remaining / ts.total : 0;
    bar.querySelector('i').style.width = (ts.countdown > 0 ? 100 : frac * 100) + '%';
    bar.querySelector('span').textContent = ts.paused ? '一時停止中' : ts.countdown > 0 ? `まもなく開始… ${Math.ceil(ts.countdown)}` : `残り ${Z.fmtTime(ts.remaining)}`;
    const lead = document.querySelector('.rush-lead');
    if (lead && ts.countdown > 0) { const n = String(Math.ceil(ts.countdown)); if (lead.textContent !== n) lead.textContent = n; }
    bar.classList.toggle('danger', ts.remaining <= 10);
  }
  requestAnimationFrame(tick);
})();
