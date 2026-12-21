/* ZERO SYSTEM 共通ライブラリ（会場画面・個人端末・運営画面・子供カードで共有） */
(function () {
  'use strict';
  const Z = (window.Z = {});

  // ---------------------------------------------------------
  // 文字列・書式
  // ---------------------------------------------------------
  Z.esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  Z.$ = (sel, root = document) => root.querySelector(sel);
  Z.$$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
  Z.fmtTime = (sec) => {
    sec = Math.max(0, Math.ceil(sec));
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${m}:${String(s).padStart(2, '0')}`;
  };
  Z.fmtNum = (n) => Number(n || 0).toLocaleString('ja-JP');
  // 1 COIN = 100万 などの WANTED 表示（億・万）
  // 換算レートが 1 のときは「ポイントそのまま」（例：236 COIN）
  Z.bountyIsCoins = (rate) => Number(rate) === 1;
  Z.fmtBounty = (coins, rate = 1, unit = 'COIN') => {
    if (Z.bountyIsCoins(rate)) return `${Z.fmtNum(Math.round(Number(coins || 0)))} ${unit || 'COIN'}`;
    const v = Math.round(Number(coins || 0) * Number(rate || 0));
    if (!v) return '0' + unit;
    const oku = Math.floor(v / 1e8);
    const man = Math.floor((v % 1e8) / 1e4);
    const rest = v % 1e4;
    let s = '';
    if (oku) s += Z.fmtNum(oku) + '億';
    if (man) s += Z.fmtNum(man) + '万';
    if (rest || !s) s += Z.fmtNum(rest);
    return s + unit;
  };
  Z.letter = (i) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'[i] || String(i + 1);
  Z.clock = (ts) => {
    const d = new Date(ts);
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  };

  // ---------------------------------------------------------
  // デザイン設定の反映
  // ---------------------------------------------------------
  Z.applyDesign = (d) => {
    if (!d) return;
    const r = document.documentElement.style;
    const map = { bg: '--bg', panel: '--panel', gold: '--gold', accent: '--accent', danger: '--danger', text: '--text' };
    for (const [k, v] of Object.entries(map)) if (d[k]) r.setProperty(v, d[k]);
    r.setProperty('--bg-image', d.bgImageUrl ? `url("${d.bgImageUrl}")` : 'none');
    const fonts = {
      system: '"Hiragino Kaku Gothic ProN","Hiragino Sans","Noto Sans JP","Yu Gothic","Meiryo",system-ui,sans-serif',
      mincho: '"Hiragino Mincho ProN","Yu Mincho","Noto Serif JP",serif',
      rounded: '"Hiragino Maru Gothic ProN","M PLUS Rounded 1c","Kosugi Maru","Noto Sans JP",sans-serif',
    };
    r.setProperty('--font', fonts[d.font] || fonts.system);
  };

  // ---------------------------------------------------------
  // ソケット接続・サーバー時刻同期
  // ---------------------------------------------------------
  Z.offset = 0;
  Z.now = () => Date.now() + Z.offset;
  Z.connect = (auth) => {
    const socket = io({ auth, transports: ['websocket', 'polling'] });
    const sync = () => {
      const samples = [];
      let n = 0;
      const once = () => {
        const t0 = Date.now();
        socket.emit('time', (server) => {
          const t1 = Date.now();
          samples.push({ rtt: t1 - t0, off: server - (t0 + t1) / 2 });
          if (++n < 5) setTimeout(once, 120);
          else {
            samples.sort((a, b) => a.rtt - b.rtt);
            Z.offset = samples[0].off;
          }
        });
      };
      once();
    };
    socket.on('connect', () => { sync(); document.body.classList.remove('offline'); });
    socket.on('disconnect', () => document.body.classList.add('offline'));
    setInterval(() => socket.connected && sync(), 60000);
    return socket;
  };
  Z.emit = (socket, ev, payload) => new Promise((resolve) => {
    if (!socket.connected) return resolve({ ok: false, error: '通信が切れています。再接続中…' });
    const timer = setTimeout(() => resolve({ ok: false, error: '応答がありません。もう一度お試しください' }), 6000);
    socket.emit(ev, payload, (res) => { clearTimeout(timer); resolve(res || { ok: false }); });
  });

  // タイマー状態
  Z.timerState = (timer) => {
    if (!timer) return null;
    const n = Z.now();
    if (timer.paused) return { remaining: (timer.remaining || 0) / 1000, total: timer.duration, countdown: (timer.startsIn || 0) / 1000, paused: true };
    return {
      remaining: Math.max(0, (timer.endsAt - Math.max(n, timer.startsAt)) / 1000),
      total: timer.duration,
      countdown: Math.max(0, (timer.startsAt - n) / 1000),
      paused: false,
    };
  };

  // ---------------------------------------------------------
  // 表示ヘルパ
  // ---------------------------------------------------------
  Z.avatar = (p, cls = '') => {
    if (!p) return `<span class="avatar ${cls}">?</span>`;
    if (p.photo) return `<span class="avatar photo ${cls}" style="background-image:url('${Z.esc(p.photo)}')"></span>`;
    if (p.avatar) return `<span class="avatar emoji ${cls}">${Z.esc(p.avatar)}</span>`;
    return `<span class="avatar initial ${cls}"><span class="ini">${Z.esc(Z.initial(p))}</span></span>`;
  };
  // チームの紋章（丸い刺繍の画像）。紋章がないチームはチーム色の丸に頭文字
  Z.emblem = (t, cls = '') => {
    if (!t) return '';
    const color = Z.esc(t.color || '#d6b46a');
    if (t.logo) return `<img class="emblem ${cls}" src="${Z.esc(t.logo)}" alt="" style="--team:${color}" decoding="async">`;
    return `<span class="emblem ${cls}" style="--team:${color}">${Z.esc(String(t.name || '').slice(0, 1))}</span>`;
  };
  Z.initial = (p) => String((p && p.name) || '?').replace(/^(エージェント|ジュニア|ベビー)/, '').slice(0, 2) || String((p && p.name) || '?').slice(0, 1);
  Z.character = (ch, cls = '') => {
    if (!ch) return '';
    if (ch.imageUrl) return `<span class="char-face ${cls}" style="background-image:url('${Z.esc(ch.imageUrl)}');border-color:${Z.esc(ch.color || '#fff')}"></span>`;
    return `<span class="char-face emoji ${cls}" style="border-color:${Z.esc(ch.color || '#fff')}">${Z.esc(ch.emoji || '★')}</span>`;
  };

  // オリジナルモンスターの仮イラスト（画像未設定時に自動生成）
  const TYPE_DECOR = {
    'ほのお': '<path d="M50 6 C58 18 66 20 60 32 C70 28 70 18 68 12 C80 24 76 40 62 44 L38 44 C24 40 22 26 32 16 C32 24 36 28 40 30 C36 20 42 12 50 6Z" fill="#ff8a3c"/>',
    'みず': '<path d="M50 4 C58 18 66 26 66 34 a16 16 0 0 1 -32 0 C34 26 42 18 50 4Z" fill="#7cc8ff" opacity=".95"/>',
    'くさ': '<path d="M50 30 C30 26 26 8 34 4 C46 8 52 18 50 30Z M50 30 C70 26 74 8 66 4 C54 8 48 18 50 30Z" fill="#4fbf5d"/>',
    'でんき': '<path d="M56 2 L38 30 L50 30 L42 50 L66 20 L54 20 L62 2Z" fill="#ffe14a" stroke="#c9a400" stroke-width="2"/>',
    'こおり': '<path d="M50 4 L58 24 L50 40 L42 24Z M30 14 L44 28 L36 38Z M70 14 L56 28 L64 38Z" fill="#dff7ff" stroke="#8fd6ee" stroke-width="2"/>',
    'いわ': '<path d="M28 34 L36 14 L52 8 L66 16 L72 34Z" fill="#7a5a3d"/>',
    'かぜ': '<path d="M20 24 C36 10 52 30 70 16 M24 34 C40 22 56 40 78 26" stroke="#fff" stroke-width="5" fill="none" stroke-linecap="round" opacity=".9"/>',
    'はがね': '<rect x="34" y="8" width="32" height="26" rx="4" fill="#c7d0db" stroke="#6b7785" stroke-width="3"/><circle cx="50" cy="21" r="6" fill="#6b7785"/>',
    'ゆめ': '<path d="M50 4 L55 18 L70 18 L58 27 L63 42 L50 33 L37 42 L42 27 L30 18 L45 18Z" fill="#ffd6ff" stroke="#c48bff" stroke-width="2"/>',
    '光': '<g stroke="#fff6b0" stroke-width="4" stroke-linecap="round"><line x1="50" y1="2" x2="50" y2="16"/><line x1="26" y1="10" x2="34" y2="22"/><line x1="74" y1="10" x2="66" y2="22"/></g><circle cx="50" cy="26" r="8" fill="#fff6b0"/>',
  };
  Z.monsterSVG = (m) => {
    if (!m) return '';
    if (m.imageUrl) return `<img class="monster-img" src="${Z.esc(m.imageUrl)}" alt="${Z.esc(m.name)}">`;
    const c = m.color || '#9cf';
    const stage = Number(m.stage) || 0;
    const body = stage >= 3
      ? `<path d="M50 30 C80 30 92 60 86 82 C80 98 20 98 14 82 C8 60 20 30 50 30Z" fill="${c}" stroke="#ffd84a" stroke-width="3"/><path d="M14 60 L-2 44 L10 72Z M86 60 L102 44 L90 72Z" fill="${c}" stroke="#ffd84a" stroke-width="2"/>`
      : stage === 2
        ? `<path d="M50 32 C76 32 88 58 84 80 C80 96 20 96 16 80 C12 58 24 32 50 32Z" fill="${c}"/><path d="M22 46 L10 30 L30 40Z M78 46 L90 30 L70 40Z" fill="${c}"/>`
        : `<ellipse cx="50" cy="66" rx="34" ry="30" fill="${c}"/>`;
    const decor = TYPE_DECOR[m.type] || '';
    return `<svg class="monster-svg" viewBox="-4 0 108 100" xmlns="http://www.w3.org/2000/svg" aria-label="${Z.esc(m.name)}">
      <ellipse cx="50" cy="96" rx="30" ry="4" fill="rgba(0,0,0,.25)"/>
      ${body}
      <g transform="translate(0,${stage >= 2 ? 6 : 14})">${decor}</g>
      <ellipse cx="38" cy="62" rx="7" ry="8" fill="#fff"/><ellipse cx="62" cy="62" rx="7" ry="8" fill="#fff"/>
      <circle cx="39" cy="63" r="4" fill="#1b2233"/><circle cx="61" cy="63" r="4" fill="#1b2233"/>
      <circle cx="40.5" cy="61" r="1.5" fill="#fff"/><circle cx="62.5" cy="61" r="1.5" fill="#fff"/>
      <path d="M44 76 Q50 81 56 76" stroke="#1b2233" stroke-width="2.5" fill="none" stroke-linecap="round"/>
      <ellipse cx="30" cy="72" rx="4" ry="2.5" fill="#ff9db5" opacity=".7"/><ellipse cx="70" cy="72" rx="4" ry="2.5" fill="#ff9db5" opacity=".7"/>
    </svg>`;
  };

  // ---------------------------------------------------------
  // FINAL MISSION の地図（会場フロアマップ）。番号のピンを押すと、その場所の情報が出る（data-act="pin"）
  //   opt.sel：選んでいるピン／opt.seen：見たピン（Set）／opt.big：会場画面用（文字を大きく）
  // ---------------------------------------------------------
  Z.caseMap = (map, opt = {}) => {
    if (!map || !Array.isArray(map.rooms)) return '';
    const e = Z.esc;
    const W = Number(map.w) || 1000;
    const H = Number(map.h) || 640;
    const big = !!opt.big;
    const seen = opt.seen || new Set();
    const fs = big ? 30 : 26;
    const rooms = map.rooms.map((r) => {
      const cls = r.corridor ? 'corr' : r.inner ? 'inner' : r.dim ? 'dim' : 'room';
      const lx = r.inner || r.dim || r.corridor ? r.x + r.w / 2 : r.x + 14;
      const ly = r.corridor ? r.y + r.h / 2 + 9 : r.inner ? r.y + r.h / 2 + 9 : r.dim ? r.y + r.h / 2 : r.y + 34;
      const anchor = r.inner || r.dim || r.corridor ? 'middle' : 'start';
      return `<rect class="cm-${cls}" x="${r.x + 3}" y="${r.y + 3}" width="${Math.max(0, r.w - 6)}" height="${Math.max(0, r.h - 6)}" rx="${r.inner ? 10 : 6}"/>`
        + `<text class="cm-label ${cls}" x="${lx}" y="${ly}" text-anchor="${anchor}" font-size="${r.inner || r.dim ? fs - 4 : fs}">${e(r.label)}</text>`;
    }).join('');
    const marks = (map.marks || []).map((m) => (m.kind === 'pc'
      ? `<text class="cm-mark" x="${m.x}" y="${m.y + 10}" text-anchor="middle" font-size="28">💻</text>`
      : `<g class="cm-cam"><text x="${m.x}" y="${m.y + 8}" text-anchor="middle" font-size="22">📷</text>${m.label ? `<text class="cm-camlb" x="${m.x}" y="${m.y + 30}" text-anchor="middle" font-size="${big ? 17 : 15}">${e(m.label)}</text>` : ''}</g>`)).join('');
    const pins = (map.pins || []).map((p) => {
      const on = opt.sel === p.id;
      const cls = `cm-pin${on ? ' on' : ''}${seen.has(p.id) ? ' seen' : ''}`;
      return `<g class="${cls}" data-act="pin" data-pin="${e(p.id)}" transform="translate(${p.x} ${p.y})"><circle r="${big ? 26 : 30}" class="hit"/><circle r="${big ? 24 : 22}" class="dot"/>`
        + `<text y="${big ? 9 : 8}" text-anchor="middle" font-size="${big ? 26 : 24}">${e(p.no)}</text></g>`;
    }).join('');
    return `<svg class="case-map${big ? ' big' : ''}" viewBox="-6 -6 ${W + 12} ${H + 12}" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="${e(map.title || '地図')}">
      <rect x="-6" y="-6" width="${W + 12}" height="${H + 12}" rx="14" class="cm-bg"/>${rooms}${marks}${pins}</svg>`;
  };
  // 謎の図：アミダくじ（上の機械 → 下の部屋）。rungs は [左の線の番号, 高さ]
  Z.amida = (d) => {
    if (!d || d.kind !== 'amida') return '';
    const e = Z.esc;
    const n = Math.max(2, (d.tops || []).length);
    const gap = 112;
    const x0 = 64;
    const top = 50;
    const levels = Math.max(1, ...(d.rungs || []).map((r) => Number(r[1]) || 0)) + 1;
    const step = 30;
    const bot = top + levels * step;
    const W = x0 * 2 + gap * (n - 1);
    const xs = Array.from({ length: n }, (_, i) => x0 + gap * i);
    const lines = xs.map((x) => `<line x1="${x}" y1="${top}" x2="${x}" y2="${bot}"/>`).join('');
    const rungs = (d.rungs || []).map(([i, h]) => (xs[i] != null && xs[i + 1] != null ? `<line x1="${xs[i]}" y1="${top + h * step}" x2="${xs[i + 1]}" y2="${top + h * step}"/>` : '')).join('');
    const label = (t, x, y) => `<text x="${x}" y="${y}" text-anchor="middle" font-size="${String(t).length > 5 ? 14 : 16}">${e(t)}</text>`;
    return `<svg class="amida" viewBox="0 0 ${W} ${bot + 44}" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="アミダくじ">
      <rect x="0" y="0" width="${W}" height="${bot + 44}" rx="12" class="am-bg"/>
      <g class="am-top">${(d.tops || []).map((t, i) => label(t, xs[i], 30)).join('')}</g>
      <g class="am-lines">${lines}${rungs}</g>
      <g class="am-bot">${(d.bottoms || []).map((t, i) => label(t, xs[i], bot + 30)).join('')}</g></svg>`;
  };

  // ---------------------------------------------------------
  // 効果音（音源なしで鳴る簡易シンセ）
  // ---------------------------------------------------------
  let actx = null;
  Z.audioUnlock = () => {
    try {
      actx = actx || new (window.AudioContext || window.webkitAudioContext)();
      if (actx.state === 'suspended') actx.resume();
    } catch (e) { /* noop */ }
    return actx;
  };
  const tone = (freq, start, dur, type = 'sine', gain = 0.18) => {
    const ctx = actx;
    if (!ctx) return;
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = type;
    o.frequency.setValueAtTime(freq, ctx.currentTime + start);
    g.gain.setValueAtTime(0.0001, ctx.currentTime + start);
    g.gain.exponentialRampToValueAtTime(gain, ctx.currentTime + start + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + start + dur);
    o.connect(g).connect(ctx.destination);
    o.start(ctx.currentTime + start);
    o.stop(ctx.currentTime + start + dur + 0.05);
  };
  const SOUNDS = {
    start: () => { [523, 659, 784, 1046].forEach((f, i) => tone(f, i * 0.09, 0.25, 'square', 0.12)); },
    question: () => { tone(880, 0, 0.12, 'square', 0.12); tone(1320, 0.12, 0.2, 'square', 0.12); },
    close: () => { tone(392, 0, 0.18, 'sawtooth', 0.12); tone(262, 0.18, 0.35, 'sawtooth', 0.12); },
    reveal: () => { [392, 523, 659].forEach((f, i) => tone(f, i * 0.07, 0.3, 'triangle', 0.18)); tone(1046, 0.25, 0.5, 'triangle', 0.15); },
    correct: () => { tone(988, 0, 0.12, 'square', 0.12); tone(1319, 0.1, 0.35, 'square', 0.12); },
    wrong: () => { tone(180, 0, 0.35, 'sawtooth', 0.14); tone(150, 0.08, 0.35, 'sawtooth', 0.14); },
    fanfare: () => { [523, 523, 523, 698, 880, 784, 1046].forEach((f, i) => tone(f, [0, 0.12, 0.24, 0.36, 0.6, 0.78, 0.96][i], i === 6 ? 0.8 : 0.16, 'square', 0.1)); },
    timeup: () => { [880, 660, 440].forEach((f, i) => tone(f, i * 0.16, 0.2, 'square', 0.13)); },
    tick: () => tone(1200, 0, 0.05, 'square', 0.08),
    entry: () => { tone(220, 0, 0.12, 'sawtooth', 0.12); tone(440, 0.08, 0.12, 'sawtooth', 0.12); tone(880, 0.16, 0.4, 'square', 0.12); },
    alarm: () => { for (let i = 0; i < 6; i++) { tone(960, i * 0.36, 0.17, 'square', 0.12); tone(720, i * 0.36 + 0.18, 0.17, 'square', 0.12); } },
    evidence: () => { [660, 990, 1320].forEach((f, i) => tone(f, i * 0.08, 0.25, 'sine', 0.16)); },
    notice: () => { tone(1046, 0, 0.12, 'sine', 0.14); tone(1568, 0.12, 0.2, 'sine', 0.14); },
    // 正解発表の前のドラムロール（約3.9秒・だんだん大きく）。終わると「正解発表」の音が鳴る
    drumroll: () => {
      const ctx = actx;
      if (!ctx) return;
      const n = 70;
      for (let i = 0; i < n; i++) {
        const t = i * 0.055;
        const gain = 0.05 + 0.2 * (i / n);
        tone(150 + (i % 2) * 18, t, 0.05, 'triangle', gain);
        // スネアのざらっとした音（短いノイズ）
        const len = Math.floor(ctx.sampleRate * 0.04);
        const buf = ctx.createBuffer(1, len, ctx.sampleRate);
        const d = buf.getChannelData(0);
        for (let k = 0; k < len; k++) d[k] = (Math.random() * 2 - 1) * (1 - k / len);
        const src = ctx.createBufferSource();
        const g = ctx.createGain();
        g.gain.value = gain * 0.5;
        src.buffer = buf;
        src.connect(g).connect(ctx.destination);
        src.start(ctx.currentTime + t);
      }
    },
    drum: () => { for (let i = 0; i < 16; i++) tone(90 + (i % 2) * 20, i * 0.08, 0.07, 'triangle', 0.2); tone(523, 1.3, 0.6, 'square', 0.12); },
    pop: () => { tone(660 + Math.random() * 500, 0, 0.07, 'sine', 0.07); },
  };
  Z.SFX_NAMES = { start: 'スタート', question: '出題', close: '締切', reveal: '正解発表', correct: '正解', wrong: '不正解', fanfare: 'ファンファーレ', timeup: 'タイムアップ', alarm: '警報', entry: '参戦', evidence: '証拠入手', notice: '通知', drum: 'ドラムロール（短い）', drumroll: 'ドラムロール' };
  // 効果音の差し替え（運営画面で設定した音声ファイル。name → URL）
  Z.SFX_FILES = {};
  Z.playSfx = (name, file) => {
    const url = file ? '/media/' + encodeURIComponent(file) : Z.SFX_FILES[name];
    if (url) {
      const a = new Audio(url);
      a.play().catch(() => {});
      return;
    }
    Z.audioUnlock();
    if (SOUNDS[name]) SOUNDS[name]();
  };

  // ---------------------------------------------------------
  // 1920x1080 固定ステージを画面にフィット（会場画面用）
  // ---------------------------------------------------------
  Z.fitStage = (el, w = 1920, h = 1080) => {
    const fit = () => {
      const s = Math.min(window.innerWidth / w, window.innerHeight / h);
      el.style.transform = `translate(-50%,-50%) scale(${s})`;
    };
    window.addEventListener('resize', fit);
    fit();
  };

  Z.toast = (msg, kind = '') => {
    let box = document.getElementById('toasts');
    if (!box) { box = document.createElement('div'); box.id = 'toasts'; document.body.appendChild(box); }
    const t = document.createElement('div');
    t.className = 'toast ' + kind;
    t.textContent = msg;
    box.appendChild(t);
    setTimeout(() => t.classList.add('hide'), 2800);
    setTimeout(() => t.remove(), 3400);
  };
})();
