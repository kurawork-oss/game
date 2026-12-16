/* 時間管理（進行表の予定時刻・押し／巻き・終了見込み）
 * 運営画面・進行タイマー画面（ブラウザ）とテスト（Node）で共有する。
 * 時刻の計算はブラウザのローカル時刻で行う（会場の端末は日本時間なので、サーバーのタイムゾーンに左右されない）。
 */
(function (root, factory) {
  const m = factory();
  if (typeof module === 'object' && module.exports) module.exports = m;
  else (root.Z = root.Z || {}).sched = m;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // "18:30" → 1110（分）。不正な値は null
  const parseHM = (s) => {
    const m = /^\s*(\d{1,2})[:：](\d{2})\s*$/.exec(String(s == null ? '' : s));
    if (!m) return null;
    const h = Number(m[1]);
    const mi = Number(m[2]);
    if (h > 47 || mi > 59) return null;
    return h * 60 + mi;
  };

  // 予定（開始時刻からの秒数）を計算する。
  // fixedStart（"19:00" など）を持つシーンはその時刻に開始する予定とし、前のシーンとの間に空き（gap>0）や重なり（gap<0）があれば記録する。
  function plan(meta, scenes) {
    const startMin = parseHM(meta && meta.startTime);
    const base = startMin == null ? 18 * 60 : startMin;
    let cur = 0;
    const rows = (scenes || []).map((s, i) => {
      const dur = Math.max(0, Number(s.duration) || 0);
      let start = cur;
      let gap = 0;
      const f = parseHM(s.fixedStart);
      const fixed = f != null;
      if (fixed) {
        let off = (f - base) * 60;
        if (off < -12 * 3600) off += 24 * 3600; // 日付をまたぐ場合（23:00 開始 → 0:30 など）
        gap = off - cur;
        start = off;
      }
      cur = start + dur;
      return { i, id: s.id, start, dur, end: cur, fixed, gap };
    });
    return { startMin: base, rows, end: cur };
  }

  // 予定の開始日時（ミリ秒）。eventDate（YYYY-MM-DD）が無ければ当日。
  function clockBase(meta, now = Date.now()) {
    const startMin = parseHM(meta && meta.startTime);
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String((meta && meta.eventDate) || '').trim());
    const d = m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : new Date(now);
    const min = startMin == null ? 18 * 60 : startMin;
    d.setHours(Math.floor(min / 60), min % 60, 0, 0);
    return d.getTime();
  }

  // 本番の状況：現在のシーンの経過・残り、押し（+）／巻き（−）、終了見込み
  //   live: { sceneIndex, sceneStartedAt, sceneLog, scheduleBase }
  //   base: 予定の開始日時（ミリ秒）。live.scheduleBase（リハーサル用の基準）があればそちらを優先
  function status({ meta, scenes, live, now = Date.now(), base }) {
    const P = plan(meta, scenes);
    const B = (live && live.scheduleBase) || (base != null ? base : clockBase(meta, now));
    const log = (live && live.sceneLog) || {};
    const rows = P.rows.map((r) => {
      const l = log[r.id] || {};
      return {
        ...r,
        plannedAt: B + r.start * 1000,
        plannedEndAt: B + r.end * 1000,
        actualStart: l.startedAt || null,
        actualEnd: l.endedAt || null,
        projectedAt: null,
      };
    });
    const out = { base: B, rows, plannedEnd: B + P.end * 1000, idx: -1, cur: null, delay: 0, projectedEnd: B + P.end * 1000, endDelay: 0, preShow: false, untilStart: 0 };
    if (!rows.length || !live) return out;
    const idx = Math.max(0, Math.min(rows.length - 1, Number(live.sceneIndex) || 0));
    const r = rows[idx];
    let curStart = Number(live.sceneStartedAt) || now;
    // 最初のシーン（ログイン待機など）は開場が早くても「予定開始」から数える
    if (idx === 0) curStart = Math.max(curStart, r.plannedAt);
    const durMs = r.dur * 1000;
    const elapsed = now - curStart;
    const remaining = durMs - Math.max(0, elapsed);
    const projectedCurEnd = Math.max(now, curStart + durMs);
    r.projectedAt = curStart;
    out.idx = idx;
    out.preShow = idx === 0 && now < r.plannedAt;
    out.untilStart = Math.max(0, r.plannedAt - now);
    out.cur = { start: curStart, elapsed, remaining, over: remaining < 0, planned: durMs };
    out.delay = projectedCurEnd - r.plannedEndAt;
    let t = projectedCurEnd;
    for (let j = idx + 1; j < rows.length; j++) {
      const x = rows[j];
      const st = x.fixed ? Math.max(t, x.plannedAt) : t;
      x.projectedAt = st;
      t = st + x.dur * 1000;
    }
    out.projectedEnd = t;
    out.endDelay = t - out.plannedEnd;
    return out;
  }

  // 表示用
  const pad = (n) => String(n).padStart(2, '0');
  const hm = (ms) => { const d = new Date(ms); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
  const hms = (ms) => { const d = new Date(ms); return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`; };
  const dur = (sec) => {
    const neg = sec < 0;
    let s = Math.round(Math.abs(sec));
    const h = Math.floor(s / 3600);
    s %= 3600;
    const txt = h ? `${h}:${pad(Math.floor(s / 60))}:${pad(s % 60)}` : `${Math.floor(s / 60)}:${pad(s % 60)}`;
    return (neg ? '-' : '') + txt;
  };
  // 押し・巻きの表示（30秒未満は定刻扱い）
  const delayLabel = (ms) => {
    const sec = Math.round(ms / 1000);
    if (Math.abs(sec) < 30) return { text: '定刻', cls: 'ontime' };
    return sec > 0 ? { text: `${dur(sec)} 押し`, cls: 'late' } : { text: `${dur(-sec)} 巻き`, cls: 'early' };
  };

  return { parseHM, plan, clockBase, status, hm, hms, dur, delayLabel };
});
