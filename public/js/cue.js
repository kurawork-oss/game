/* 進行タイマー（司会・スタッフ用）：現在のシーンの残り時間・押し／巻き・終了見込み・カンペ */
(function () {
  'use strict';
  const { esc, $ } = Z;
  const S = Z.sched;
  const KEY = 'livant_staff_pw';
  let pw = localStorage.getItem(KEY) || localStorage.getItem('livant_admin_pw') || '';
  let socket = null;
  let V = null;
  let lastCueId = null;
  let sound = false;
  let wake = null;
  const app = $('#app');

  function login(msg) {
    app.innerHTML = `<form id="f"><div style="font-size:28px;font-weight:900;letter-spacing:.25em;color:var(--gold)">LIVANT</div>
      <div class="muted">進行タイマー（司会・スタッフ用）</div>
      ${msg ? `<div style="color:var(--danger)">${esc(msg)}</div>` : ''}
      <input type="password" id="pw" placeholder="スタッフ用パスワード" autocomplete="current-password">
      <button>開く</button>
      <small class="muted">パスワードは運営画面「設定・デザイン」に表示されています</small></form>`;
    $('#f').onsubmit = (e) => { e.preventDefault(); pw = $('#pw').value.trim(); localStorage.setItem(KEY, pw); start(); };
  }

  function start() {
    if (socket) socket.close();
    socket = Z.connect({ role: 'staff', password: pw });
    socket.on('auth_error', (m) => { socket.close(); login(m); });
    socket.on('staff', (v) => { V = v; render(); });
  }

  // 画面が消えないようにする（対応ブラウザのみ）
  async function keepAwake() {
    try { if ('wakeLock' in navigator && !wake && document.visibilityState === 'visible') { wake = await navigator.wakeLock.request('screen'); wake.addEventListener('release', () => { wake = null; }); } } catch (e) { /* noop */ }
  }
  document.addEventListener('visibilitychange', keepAwake);
  document.addEventListener('click', (e) => {
    keepAwake();
    if (e.target.closest('[data-sound]')) { sound = !sound; if (sound) Z.audioUnlock(); render(); }
  });

  const fmtDur = (sec) => S.dur(Math.max(0, Number(sec) || 0));
  const status = () => S.status({ meta: V.meta, scenes: V.scenes, live: V.live, now: Z.now() });

  function render() {
    if (!V) return;
    const i = V.live.sceneIndex;
    const s = V.scenes[i];
    const nx = V.scenes[i + 1];
    if (!s) { app.innerHTML = '<div class="wrap"><div class="card">シーンがありません</div></div>'; return; }
    const cue = V.cue;
    app.innerHTML = `<div class="wrap">
      <header><span class="conn" title="接続状態"></span><div class="brand">LIVANT<small>進行タイマー</small></div>${V.rehearsal ? `<span class="tag red">リハーサル中${V.rehearsal.speed > 1 ? ' ・ ' + V.rehearsal.speed + '倍速' : ''}</span>` : ''}
        <button class="tag" data-sound style="border:0;cursor:pointer">${sound ? '🔔 通知音ON' : '🔕 通知音OFF'}</button>
        <div class="now" data-now>--:--:--</div></header>
      ${cue ? `<div class="card" id="cue"><div class="lbl">📢 カンペ ・ ${S.hm(cue.at)}</div><div class="txt">${esc(cue.text)}</div></div>` : ''}
      <div class="grid2">
        <div class="card now-card" data-nowcard>
          <div class="meta"><span class="lbl">NOW ${i + 1}/${V.scenes.length}</span>${s.code ? `<span class="tag gold">${esc(s.code)}</span>` : ''}
            ${s.type === 'game' ? `<span class="tag">${esc(V.phaseLabel)}</span>` : ''}${V.live.paused ? '<span class="tag red">一時停止中</span>' : ''}</div>
          <h1>${esc(s.game || s.title)}</h1>
          <div class="remain"><span class="big" data-remain>-:--</span><span class="cap" data-remaincap></span></div>
          <div class="bar"><i data-bar></i></div>
          <div class="sub"><span>開始 <b data-startat>-</b></span><span>予定尺 <b>${fmtDur(s.duration)}</b></span><span>予定終了 <b data-plannedend>-</b></span></div>
          <div class="gtimer hidden" data-gtimer>ゲームタイマー <b></b></div>
          ${s.staff ? `<div class="staff">担当：${esc(s.staff)}</div>` : ''}
          ${s.note ? `<div class="note">${esc(s.note)}</div>` : ''}
          ${V.autoPilot && V.auto ? `<div class="nextop" style="margin-top:10px">🤖 自動進行：${V.auto.at ? `<b data-autonext>-</b> 後に「${esc(V.auto.label)}」` : `<b>${esc(V.auto.label)}</b>`}</div>`
            : V.nextAction ? `<div class="nextop" style="margin-top:10px">運営の次の操作：<b>${esc(V.nextAction)}</b></div>` : ''}
        </div>
        <div style="display:flex;flex-direction:column;gap:12px">
          <div class="stats">
            <div class="card stat"><div class="lbl">予定との差</div><div class="v" data-delay>-</div><div class="s">今のシーンを予定尺で終えた場合</div></div>
            <div class="card stat"><div class="lbl">終了見込み</div><div class="v" data-end>-</div><div class="s" data-endsub></div></div>
          </div>
          ${nx ? `<div class="card next"><div class="lbl">NEXT</div><h2>${esc(nx.game || nx.title)}</h2>
            <div class="sub"><span>予定 <b data-nextplanned>-</b></span><span>見込み <b data-nextproj>-</b></span><span>尺 <b>${fmtDur(nx.duration)}</b></span></div>
            ${nx.staff ? `<div class="staff">担当：${esc(nx.staff)}</div>` : ''}${nx.note ? `<div class="note" style="font-size:14px">${esc(nx.note)}</div>` : ''}</div>`
            : '<div class="card next"><div class="lbl">NEXT</div><h2>（最後のシーンです）</h2></div>'}
        </div>
      </div>
      <div class="card"><div class="lbl">進行表 ${V.live.scheduleBase ? '<span class="tag gold">リハーサル基準</span>' : ''}</div><table class="list" data-list></table></div>
    </div>`;
    if (cue && lastCueId !== null && cue.id !== lastCueId) {
      if (navigator.vibrate) navigator.vibrate([200, 100, 200]);
      if (sound) Z.playSfx('notice');
    }
    lastCueId = cue ? cue.id : 0;
    tick(true);
  }

  const setText = (sel, text) => { const el = app.querySelector(sel); if (el && el.textContent !== text) el.textContent = text; };
  let listAt = 0;

  function tick(force) {
    if (!V || !app.querySelector('[data-nowcard]')) return;
    const n = Z.now();
    const x = status();
    const row = x.rows[x.idx];
    const c = x.cur;
    setText('[data-now]', S.hms(n));
    const card = app.querySelector('[data-nowcard]');
    if (x.preShow) {
      setText('[data-remain]', S.dur(Math.ceil(x.untilStart / 1000)));
      setText('[data-remaincap]', '開演まで');
      card.className = 'card now-card pre';
      app.querySelector('[data-bar]').style.width = '0%';
    } else {
      const rem = c.remaining / 1000;
      setText('[data-remain]', rem >= 0 ? S.dur(Math.ceil(rem)) : '+' + S.dur(Math.floor(-rem)));
      setText('[data-remaincap]', rem >= 0 ? '残り' : '予定超過');
      card.className = 'card now-card' + (rem < 0 ? ' over' : rem <= 60 && row.dur > 0 ? ' warn' : '');
      app.querySelector('[data-bar]').style.width = (row.dur ? Math.min(100, (Math.max(0, c.elapsed) / (row.dur * 1000)) * 100) : 0) + '%';
    }
    setText('[data-startat]', S.hm(c.start));
    setText('[data-plannedend]', S.hm(row.plannedEndAt));
    const ts = Z.timerState(V.timer);
    const gt = app.querySelector('[data-gtimer]');
    gt.classList.toggle('hidden', !ts);
    if (ts) gt.querySelector('b').textContent = ts.countdown > 0 ? `開始まで ${Math.ceil(ts.countdown)}` : Z.fmtTime(ts.remaining) + (ts.paused ? '（停止中）' : '');
    const an = app.querySelector('[data-autonext]');
    if (an && V.auto && V.auto.at) an.textContent = Z.fmtTime(Math.max(0, (V.auto.paused ? V.auto.remaining : V.auto.at - n) / 1000)) + (V.auto.paused ? '（一時停止中）' : '');
    const d = S.delayLabel(x.delay);
    const del = app.querySelector('[data-delay]');
    del.textContent = d.text;
    del.className = 'v ' + d.cls;
    setText('[data-end]', S.hm(x.projectedEnd));
    const ed = S.delayLabel(x.endDelay);
    setText('[data-endsub]', `予定 ${S.hm(x.plannedEnd)}（${ed.text}）`);
    const nr = x.rows[x.idx + 1];
    if (nr) { setText('[data-nextplanned]', S.hm(nr.plannedAt)); setText('[data-nextproj]', S.hm(nr.projectedAt)); }
    if (force || n - listAt > 1000) { listAt = n; renderList(x); }
  }

  function renderList(x) {
    const el = app.querySelector('[data-list]');
    if (!el) return;
    const html = x.rows.map((r, j) => {
      const s = V.scenes[j];
      const done = j < x.idx;
      const cur = j === x.idx;
      let t;
      if (done) t = `${r.actualStart ? S.hm(r.actualStart) : '--:--'}<small>予定 ${S.hm(r.plannedAt)}</small>`;
      else if (cur) t = `${S.hm(x.cur.start)}<small>予定 ${S.hm(r.plannedAt)}</small>`;
      else t = `${S.hm(r.projectedAt)}<small>予定 ${S.hm(r.plannedAt)}</small>`;
      const actualDur = done && r.actualStart && r.actualEnd ? Math.round((r.actualEnd - r.actualStart) / 1000) : null;
      return `<tr class="${done ? 'done' : ''} ${cur ? 'cur' : ''}"><td class="t">${t}</td>
        <td>${r.fixed ? '<span class="pin">📌</span> ' : ''}${esc(s.game || s.title)}${s.staff ? ` <span class="muted" style="font-size:12px">／${esc(s.staff)}</span>` : ''}</td>
        <td class="d">${actualDur != null ? `${S.dur(actualDur)}<br><small>予定 ${S.dur(r.dur)}</small>` : S.dur(r.dur)}</td></tr>`;
    }).join('');
    if (el._h !== html) { el.innerHTML = html; el._h = html; }
  }

  setInterval(() => tick(false), 250);
  if (pw) start(); else login();
})();
