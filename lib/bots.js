'use strict';
// リハーサル用のダミー参加者。
// リハーサルで「ダミー参加者が自動で回答」を ON にしたときだけ動く（本番では何もしない）。
// スマホがつながっていない参加者の代わりに、本物と同じ回答の入口（submitAnswer など）を使って答える。
// チーム戦は代表者だけ、子供は個人戦に出ない、などのルールも本番と同じに働く。

class Bots {
  constructor(engine) {
    this.e = engine;
    this._t = null;
    this.done = new Set();
  }

  get on() {
    const r = this.e.L.rehearsal;
    return !!(r && r.on && r.bots);
  }

  reset() { this.done.clear(); }

  poke() {
    if (!this.on || this._t) return;
    this._t = setTimeout(() => {
      this._t = null;
      try { this.tick(); } catch (e) { console.error('[bots]', e.message); }
    }, 30);
  }

  delay(ms) { return Math.max(40, ms / this.e.speed()); }

  // pid の人のスマホがその間につながったら、ダミーは何もしない（本人が操作する）
  later(key, ms, fn, pid = '') {
    if (this.done.has(key)) return;
    this.done.add(key);
    setTimeout(() => {
      if (!this.on || (pid && this.e.online.get(pid))) return;
      try { fn(); } catch (e) { console.error('[bots]', e.message); }
    }, this.delay(ms));
  }
  stillBot(pid) { return this.on && !this.e.online.get(pid); }

  // 正解しやすさ（人ごとに 50〜90%。毎回同じ）
  skill(p) {
    let h = 0;
    for (const ch of String(p.id)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    return 0.5 + (h % 41) / 100;
  }

  players() {
    return this.e.c.participants.filter((p) => this.e.usesPhone(p) && !this.e.online.get(p.id));
  }

  pick(q, p) {
    const ok = Math.random() < this.skill(p);
    if (q.type === 'tap') return (q.spots || []).filter(() => Math.random() < this.skill(p)).map((s) => ({ x: s.x, y: s.y }));
    if (q.type === 'text') return ok ? String(q.answer || '').split(/[\n,、|／/]/)[0] : '-';
    const n = (q.options || []).length;
    if (!n) return null;
    const ans = Number(q.answer);
    if (ok || n === 1) return ans;
    let w = Math.floor(Math.random() * n);
    if (w === ans) w = (w + 1) % n;
    return w;
  }

  // ロビー：つながっていない人を順番に「ログイン」させる（参戦演出・ロビーの人数の確認用）。
  // リハーサルを終えると bot のログインだけ消える（本物のスマホのログインは残る）
  lobby() {
    const e = this.e;
    const AV = ['🦁', '🐯', '🦊', '🐼', '🐸', '🐙', '🦄', '🐲', '🤖', '👽', '🦅', '🐬'];
    e.c.participants.filter((p) => p.competing !== false && !e.online.get(p.id) && !e.L.logins[p.id]).forEach((p, i) => {
      this.later(`login:${p.id}`, 1500 + i * 1800, () => {
        const L = e.L;
        if (L.logins[p.id]) return;
        L.logins[p.id] = { firstAt: Date.now(), avatar: AV[i % AV.length], bot: true, lastSeen: Date.now() };
        L.loginOrder.push(p.id);
        e.fx('entry', { pid: p.id });
        e.changed();
      }, p.id);
    });
  }

  tick() {
    const e = this.e;
    const L = e.L;
    const s = e.scene();
    // 開始前の待機（standby）ではログインさせない（本番と同じく Vol.1 のあとのログイン待機でログインする）
    if (s && s.type === 'lobby') { if (!s.standby) this.lobby(); return; }
    const g = e.currentGame();
    if (!g) return;
    const gs = e.gstate(g.id);
    const round = `${L.sceneIndex}:${gs.startedAt || 0}`;
    // チーム戦：本物のスマホの人がいるチームの回答はその人に任せる。ダミーだけのチームは代表者のダミー（代表者なしなら全員）が答える
    const realMate = (teamId) => e.c.participants.some((x) => x.teamId === teamId && e.online.get(x.id));
    const botAnswers = (p) => {
      if (g.scope !== 'team') return true;
      if (realMate(p.teamId)) return false;
      const lead = e.teamLeader(p.teamId);
      return !lead || lead.id === p.id;
    };
    for (const p of this.players()) {
      if (!e.subjectOf(g, p.id)) continue;
      // 間違い探し（チーム全員が丸を付けられる）：みんなで少しずつ丸を付け、代表者が提出
      if (g.mode === 'sheet' && L.phase === 'play' && g.scope === 'team' && g.teamDraft === 'all' && e.canDraft(g, p.id)) {
        this.later(`${round}:t:${p.id}`, 2000 + Math.random() * 5000, () => {
          if (e.L.phase !== 'play' || !e.timerOpen()) return;
          for (const q of e.questionsFor(g, p.id).filter((x) => x.type === 'tap')) {
            const mine = (q.spots || []).filter(() => Math.random() < this.skill(p) * 0.45);
            // 1つずつ付ける。チームの待ち時間（丸を付けたら全員が少し待つ）の最中なら、待ち終わってからもう一度
            const next = (tries) => {
              if (!mine.length || tries > 60 || e.L.phase !== 'play' || !e.timerOpen() || !this.stillBot(p.id)) return;
              const sp = mine[0];
              // その場で判定のときは、ときどき はずれ（×）も押す（はずれのあとはチーム全員が少し待つ）
              const guess = g.tapInstant && Math.random() < 0.2;
              const at = guess ? { x: 5 + Math.random() * 90, y: 5 + Math.random() * 90 } : { x: sp.x + (Math.random() - 0.5) * 3, y: sp.y + (Math.random() - 0.5) * 3 };
              const r = e.tapMark(p.id, { gameId: g.id, qId: q.id, ...at });
              if (r && r.locked) { setTimeout(() => next(tries + 1), Math.max(40, r.lockUntil - Date.now()) + this.delay(300 + Math.random() * 2500)); return; }
              if (guess) { setTimeout(() => next(tries + 1), this.delay(600)); return; }
              mine.shift();
              setTimeout(() => next(tries + 1), this.delay(400));
            };
            setTimeout(() => next(0), this.delay(400));
          }
        }, p.id);
        // 代表者のダミーが提出（チームに本物のスマホの人がいるときは提出せず、時間切れの自動提出に任せる）
        if (e.canSubmitForTeam(p.id) && botAnswers(p)) {
          this.later(`${round}:ts:${p.id}`, 60000 + Math.random() * 30000, () => {
            if (!realMate(p.teamId) && e.L.phase === 'play' && e.timerOpen()) e.submitSheet(p.id, { gameId: g.id });
          }, p.id);
        }
        continue;
      }
      if (!e.canOperate(g, p.id) || !botAnswers(p)) continue;
      if (g.mode === 'host' && L.phase === 'question') {
        const q = e.currentQuestion();
        if (!q) continue;
        this.later(`${round}:h:${q.id}:${p.id}`, 800 + Math.random() * 3500, () => {
          const cur = e.currentQuestion();
          if (e.L.phase !== 'question' || !cur || cur.id !== q.id) return;
          e.submitAnswer(p.id, { gameId: g.id, qId: q.id, value: this.pick(q, p) });
        }, p.id);
      } else if (g.mode === 'sheet' && L.phase === 'play') {
        this.later(`${round}:s:${p.id}`, 4000 + Math.random() * 8000, () => {
          if (e.L.phase !== 'play' || !e.timerOpen()) return;
          for (const q of e.questionsFor(g, p.id)) e.setDraft(p.id, { gameId: g.id, qId: q.id, value: this.pick(q, p) });
          e.submitSheet(p.id, { gameId: g.id });
        }, p.id);
      } else if (g.mode === 'rush' && L.phase === 'play') {
        this.later(`${round}:r:${p.id}`, 500, () => this.rushLoop(g, p), p.id);
      } else if (g.mode === 'hunt' && L.phase === 'play') {
        this.later(`${round}:hu:${p.id}`, 4000 + Math.random() * 20000, () => this.huntLoop(g, p), p.id);
      }
    }
  }

  // 謎解き捜査：謎を1つずつ（ときどき まちがえる）。告発できるようになったら黒幕の名前を入力（たまに はずす）。
  // チーム戦は、チームのだれかが解いた謎はとばす。告発は代表者（代表者がいないときはチームの大人）だけ
  huntLoop(g, p) {
    const e = this.e;
    const cur = e.currentGame();
    if (!this.stillBot(p.id) || !cur || cur.id !== g.id || e.L.phase !== 'play') return;
    const again = (ms) => setTimeout(() => this.huntLoop(g, p), this.delay(ms));
    if (!e.timerOpen()) { again(500); return; }
    const sid = e.subjectOf(g, p.id);
    if (!sid) return;
    const hs = e.huntState(g, sid);
    if (hs.accused) return;
    if (e.huntCanAccuse(g, sid)) {
      if (!e.huntCanSubmit(g, p.id)) { again(8000); return; }
      const fq = e.huntFinal(g);
      const right = String((fq && fq.answer) || 'AIハヤト').split('\n')[0];
      e.huntAccuse(p.id, { gameId: g.id, value: Math.random() < 0.85 ? right : 'はやと' });
      return;
    }
    const locked = Math.max(0, e.huntLockOf(hs, p.id) - Date.now());
    if (locked) { setTimeout(() => this.huntLoop(g, p), locked + 30); return; }
    const open = e.huntPuzzles(g).filter((q) => !hs.solved[q.id]);
    const q = open[Math.floor(Math.random() * open.length)];
    if (q) {
      const ok = Math.random() < this.skill(p);
      e.huntAnswer(p.id, { gameId: g.id, qId: q.id, value: ok ? String(q.answer || '').split('\n')[0] : 'わからない' });
    }
    again(25000 + Math.random() * 50000);
  }

  rushLoop(g, p) {
    const e = this.e;
    const cur = e.currentGame();
    if (!this.stillBot(p.id) || !cur || cur.id !== g.id || e.L.phase !== 'play') return;
    if (!e.playStarted() || !e.timerOpen()) { setTimeout(() => this.rushLoop(g, p), this.delay(500)); return; }
    const rs = e.rushState(g, p.id);
    if (rs.finishedAt || !rs.order.length) return;
    const locked = Math.max(0, rs.lockUntil - Date.now());
    if (!locked) {
      const q = e.findQuestion(g, rs.order[rs.idx]);
      if (q) e.rushAnswer(p.id, { gameId: g.id, qId: q.id, value: this.pick(q, p) });
    }
    setTimeout(() => this.rushLoop(g, p), locked ? locked + 30 : this.delay(2000 + Math.random() * 4000));
  }
}

module.exports = { Bots };
