#!/usr/bin/env python3
"""
LIVANT 標準 BGM ジェネレーター（オリジナル曲・権利フリー）

numpy で合成し、ffmpeg で mp3 に書き出す。すべてこのスクリプト内で作曲・合成しているため、
外部素材のライセンスは関係ない。ループ再生（<audio loop>）を前提に、残響の尾を曲頭へ
折り返して継ぎ目なくつながるように作っている。

使い方:
  python3 tools/bgm/make_bgm.py                # media-default/ に全曲を書き出す
  python3 tools/bgm/make_bgm.py --out media    # 出力先を変える
  python3 tools/bgm/make_bgm.py --only bgm_kart
"""
import argparse
import os
import subprocess
import sys
import tempfile
import wave

import numpy as np

SR = 44100
TARGET_LUFS = -16.0
NOTE = {'C': 0, 'C#': 1, 'Db': 1, 'D': 2, 'D#': 3, 'Eb': 3, 'E': 4, 'F': 5, 'F#': 6, 'Gb': 6,
        'G': 7, 'G#': 8, 'Ab': 8, 'A': 9, 'A#': 10, 'Bb': 10, 'B': 11}
MAJOR = [0, 2, 4, 5, 7, 9, 11]
MINOR = [0, 2, 3, 5, 7, 8, 10]


def hz(midi):
    return 440.0 * 2 ** ((midi - 69) / 12)


# ------------------------------------------------------------------ 音源
def env_adsr(n, a=0.005, d=0.1, s=0.6, r=0.05):
    a_n, d_n, r_n = int(a * SR), int(d * SR), int(r * SR)
    a_n = max(1, min(a_n, n))
    d_n = max(1, min(d_n, n - a_n)) if n - a_n > 0 else 0
    s_n = max(0, n - a_n - d_n - r_n)
    parts = [np.linspace(0, 1, a_n, endpoint=False)]
    if d_n:
        parts.append(np.linspace(1, s, d_n, endpoint=False))
    if s_n:
        parts.append(np.full(s_n, s))
    e = np.concatenate(parts)[:n]
    if len(e) < n:
        e = np.concatenate([e, np.full(n - len(e), e[-1] if len(e) else 0)])
    rel = np.linspace(e[-1] if len(e) else 0, 0, r_n)
    return np.concatenate([e, rel])


def osc(kind, f, n, phase=0.0):
    t = np.arange(n) / SR
    ph = (f * t + phase) % 1.0
    if kind == 'sine':
        return np.sin(2 * np.pi * ph)
    if kind == 'tri':
        return 2 * np.abs(2 * ph - 1) - 1
    if kind == 'saw':
        return 2 * ph - 1
    if kind == 'square':
        return np.where(ph < 0.5, 1.0, -1.0)
    if kind == 'pulse':
        return np.where(ph < 0.25, 1.0, -1.0)
    raise ValueError(kind)


def lowpass_fast(x, cutoff):
    """定数カットオフの高速版（scipy なしで lfilter 相当をブロック処理）。"""
    a = 1 - np.exp(-2 * np.pi * cutoff / SR)
    # y[n] = y[n-1] + a (x[n] - y[n-1]) を累積和で解く
    for _ in range(2):
        b = 1 - a
        n = len(x)
        k = np.arange(n)
        # 数値安定のためブロックごとに計算
        y = np.empty(n)
        prev = 0.0
        B = 2048
        for s in range(0, n, B):
            seg = x[s:s + B]
            m = len(seg)
            pw = b ** np.arange(m)
            y[s:s + m] = pw * prev + a * np.convolve(seg, b ** np.arange(m))[:m]
            prev = y[s + m - 1]
        x = y
    return x


def voice(kind, midi, dur, vel=1.0, a=0.005, d=0.12, s=0.5, r=0.08, cutoff=None, detune=0.0):
    n = max(1, int(dur * SR))
    e = env_adsr(n, a, d, s, r)
    m = len(e)
    f = hz(midi)
    t = np.arange(m) / SR
    if kind == 'supersaw':
        w = sum(osc('saw', f * (1 + dt), m, phase=i * 0.37) for i, dt in enumerate([-0.011, -0.004, 0, 0.005, 0.012])) / 3.2
    elif kind == 'bell':  # FM ベル（自然減衰）
        mod = np.sin(2 * np.pi * f * 3.5 * t) * 2.2 * np.exp(-t * 6)
        w = np.sin(2 * np.pi * f * t + mod) * np.exp(-t * 2.5)
        e = np.maximum(e, 0) ** 0.5
    elif kind == 'pluck':  # はじく弦（倍音が先に減衰）
        w = (np.sin(2 * np.pi * f * t) + 0.5 * np.sin(4 * np.pi * f * t) * np.exp(-t * 18)
             + 0.25 * osc('saw', f, m) * np.exp(-t * 30)) * np.exp(-t * 7)
    elif kind == 'organ':
        w = (osc('sine', f, m) + 0.5 * osc('sine', f * 2, m) + 0.25 * osc('sine', f * 3, m)) / 1.6
    else:
        w = osc(kind, f, m)
        if detune:
            w = (w + osc(kind, f * (1 + detune), m, 0.3)) / 2
    if cutoff:
        w = lowpass_fast(w, cutoff)
    return w * e * vel


def kick(vel=1.0):
    n = int(0.35 * SR)
    t = np.arange(n) / SR
    f = 45 + 110 * np.exp(-t * 35)
    ph = 2 * np.pi * np.cumsum(f) / SR
    return np.sin(ph) * np.exp(-t * 9) * vel


def snare(vel=1.0, seed=1):
    n = int(0.22 * SR)
    t = np.arange(n) / SR
    rng = np.random.default_rng(seed)
    noise = rng.uniform(-1, 1, n)
    noise = noise - lowpass_fast(noise, 1500)  # ハイパス
    body = np.sin(2 * np.pi * 190 * t) * np.exp(-t * 30)
    return (noise * np.exp(-t * 18) * 0.8 + body * 0.5) * vel


def hat(vel=1.0, open_=False, seed=2):
    n = int((0.25 if open_ else 0.05) * SR)
    t = np.arange(n) / SR
    rng = np.random.default_rng(seed)
    noise = rng.uniform(-1, 1, n)
    noise = noise - lowpass_fast(noise, 6000)
    return noise * np.exp(-t * (12 if open_ else 80)) * vel * 0.5


def clap(vel=1.0):
    n = int(0.2 * SR)
    t = np.arange(n) / SR
    rng = np.random.default_rng(7)
    noise = rng.uniform(-1, 1, n)
    noise = noise - lowpass_fast(noise, 900)
    env = np.exp(-t * 25)
    for d in (0.0, 0.011, 0.022):
        env = np.maximum(env, np.where(t >= d, np.exp(-(t - d) * 60), 0))
    return noise * env * vel * 0.7


def tick(vel=1.0):
    n = int(0.03 * SR)
    t = np.arange(n) / SR
    return np.sin(2 * np.pi * 2400 * t) * np.exp(-t * 200) * vel


# ------------------------------------------------------------------ ミキサー
class Track:
    def __init__(self, total):
        self.total = total
        self.L = np.zeros(total + SR * 4)
        self.R = np.zeros(total + SR * 4)

    def add(self, sig, at, gain=1.0, pan=0.0):
        i = int(at * SR)
        if i >= self.total:
            return
        lg = gain * np.cos((pan + 1) * np.pi / 4)
        rg = gain * np.sin((pan + 1) * np.pi / 4)
        end = min(i + len(sig), len(self.L))
        self.L[i:end] += sig[:end - i] * lg
        self.R[i:end] += sig[:end - i] * rg

    def bus(self):
        return np.stack([self.L, self.R])


def delay_fx(x, sec, fb=0.35, mix=0.25):
    d = int(sec * SR)
    y = x.copy()
    tap = x.copy()
    for k in range(1, 6):
        tap = np.concatenate([np.zeros((x.shape[0], d)), tap[:, :-d]], axis=1) * fb
        # ピンポン
        if k % 2:
            tap = tap[::-1]
        y += tap * mix / fb
    return y


def reverb(x, size=0.5, mix=0.2):
    """コムフィルタ 4 本の簡易リバーブ（ブロックごとに畳み込み）。"""
    combs = [0.0297, 0.0371, 0.0411, 0.0437]
    out = np.zeros_like(x)
    for ch in range(x.shape[0]):
        acc = np.zeros(x.shape[1])
        for j, c in enumerate(combs):
            d = int((c + ch * 0.0023) * SR * (0.6 + size))
            g = 0.72 + 0.2 * size
            ir_len = int(SR * (1.2 + 2.5 * size))
            ir = np.zeros(ir_len)
            k = np.arange(0, ir_len, d)
            ir[k] = g ** np.arange(len(k))
            acc += fft_conv(x[ch], ir)[:x.shape[1]]
        out[ch] = lowpass_fast(acc / len(combs), 5000)
    return x * (1 - mix * 0.3) + out * mix


def fft_conv(a, b):
    n = len(a) + len(b) - 1
    N = 1 << (n - 1).bit_length()
    return np.fft.irfft(np.fft.rfft(a, N) * np.fft.rfft(b, N), N)[:n]


# ------------------------------------------------------------------ 作曲ユーティリティ
def chord_tones(root_midi, scale, degree, size=3):
    """degree: 0 起点の音階度数。三和音（またはセブンス）の MIDI ノート。"""
    out = []
    for k in range(size):
        idx = degree + 2 * k
        octv, step = divmod(idx, 7)
        out.append(root_midi + scale[step] + 12 * octv)
    return out


def scale_note(root_midi, scale, idx):
    octv, step = divmod(idx, 7)
    return root_midi + scale[step] + 12 * octv


class Song:
    def __init__(self, bpm, bars, beats=4):
        self.bpm = bpm
        self.beat = 60.0 / bpm
        self.bars = bars
        self.beats = beats
        self.length = bars * beats * self.beat
        self.total = int(round(self.length * SR))
        self.tracks = {}

    def t(self, bar, beat=0.0):
        return (bar * self.beats + beat) * self.beat

    def track(self, name):
        if name not in self.tracks:
            self.tracks[name] = Track(self.total)
        return self.tracks[name]

    def render(self, fx=None, master=0.9):
        fx = fx or {}
        mix = np.zeros((2, self.total + SR * 4))
        for name, tr in self.tracks.items():
            b = tr.bus()
            conf = fx.get(name, {})
            if 'delay' in conf:
                b = delay_fx(b, conf['delay'] * self.beat, fb=0.35, mix=conf.get('delay_mix', 0.25))
            if 'reverb' in conf:
                b = reverb(b, conf.get('size', 0.5), conf['reverb'])
            mix += b * conf.get('gain', 1.0)
        # 尾を曲頭に折り返してシームレスループに
        body = mix[:, :self.total].copy()
        tail = mix[:, self.total:]
        body[:, :tail.shape[1]] += tail[:, :self.total]
        # ソフトクリップ & ノーマライズ
        peak = np.max(np.abs(body)) or 1.0
        body = np.tanh(body / peak * 1.3) / np.tanh(1.3) * master
        return body


# ------------------------------------------------------------------ 共通パターン
def drums(song, bar0, bars, style, vel=1.0):
    k, s, h = song.track('kick'), song.track('snare'), song.track('hat')
    for b in range(bar0, bar0 + bars):
        for beat in range(song.beats):
            T = song.t(b, beat)
            if style == 'four':
                k.add(kick(vel), T)
                if beat % 2 == 1:
                    s.add(clap(vel * 0.9), T)
                h.add(hat(vel * 0.6, open_=True), T + song.beat / 2, pan=0.3)
                h.add(hat(vel * 0.35), T, pan=-0.2)
            elif style == 'rock':
                if beat in (0, 2):
                    k.add(kick(vel), T)
                if beat == 2 and b % 2:
                    k.add(kick(vel * 0.8), T + song.beat / 2)
                if beat in (1, 3):
                    s.add(snare(vel), T)
                for e in range(2):
                    h.add(hat(vel * (0.5 if e == 0 else 0.3)), T + e * song.beat / 2, pan=0.25)
            elif style == 'fast':
                k.add(kick(vel), T)
                if beat in (1, 3):
                    s.add(snare(vel), T)
                for e in range(4):
                    h.add(hat(vel * (0.45 if e % 2 == 0 else 0.25)), T + e * song.beat / 4, pan=0.25)
            elif style == 'half':
                if beat == 0:
                    k.add(kick(vel), T)
                if beat == 2:
                    s.add(snare(vel * 0.9), T)
                h.add(hat(vel * 0.3), T, pan=0.3)
                h.add(hat(vel * 0.2), T + song.beat / 2, pan=0.3)
            elif style == 'boom':
                if beat == 0 or (beat == 2 and b % 2 == 0):
                    k.add(kick(vel), T)
                if beat == 1 and b % 2 == 1:
                    k.add(kick(vel * 0.7), T + song.beat * 0.75)
                if beat in (1, 3):
                    s.add(snare(vel * 0.8), T)
                for e in range(2):
                    h.add(hat(vel * (0.35 if e == 0 else 0.22)), T + e * song.beat * (0.58 if e else 0), pan=0.3)
            elif style == 'march':
                if beat in (0, 2):
                    k.add(kick(vel), T)
                s.add(snare(vel * (0.9 if beat in (1, 3) else 0.35)), T)
                s.add(snare(vel * 0.25), T + song.beat * 0.5)


def bassline(song, root, scale, prog, pattern, kind='saw', octave=-2, cutoff=900, gain=0.5, bars_per_chord=1):
    tr = song.track('bass')
    for b in range(song.bars):
        deg = prog[(b // bars_per_chord) % len(prog)]
        r = scale_note(root, scale, deg) + 12 * octave
        for (beat, length, off) in pattern:
            n = r + off
            tr.add(voice(kind, n, length * song.beat * 0.95, 1.0, a=0.004, d=0.15, s=0.6, r=0.05, cutoff=cutoff), song.t(b, beat), gain)


def pads(song, root, scale, prog, kind='supersaw', cutoff=1800, gain=0.18, bars_per_chord=1, octave=0, size=3):
    tr = song.track('pad')
    for b in range(0, song.bars, bars_per_chord):
        deg = prog[(b // bars_per_chord) % len(prog)]
        for i, n in enumerate(chord_tones(root + 12 * octave, scale, deg, size)):
            dur = song.beat * song.beats * bars_per_chord
            tr.add(voice(kind, n, dur, 1.0, a=0.15, d=0.3, s=0.8, r=0.4, cutoff=cutoff), song.t(b), gain, pan=(i - 1) * 0.4)


def arp(song, root, scale, prog, kind='pluck', step=0.5, order=(0, 1, 2, 1), octave=1, gain=0.22, cutoff=None, track='arp', bars_per_chord=1, pan=0.0):
    tr = song.track(track)
    steps = int(song.beats / step)
    for b in range(song.bars):
        deg = prog[(b // bars_per_chord) % len(prog)]
        ch = chord_tones(root + 12 * octave, scale, deg, 4)
        for i in range(steps):
            n = ch[order[i % len(order)]]
            tr.add(voice(kind, n, step * song.beat * 0.9, 1.0, a=0.002, d=0.12, s=0.25, r=0.06, cutoff=cutoff), song.t(b, i * step), gain, pan=pan)


def melody(song, root, scale, phrase, kind='square', gain=0.2, octave=1, cutoff=3500, bar0=0, track='lead', a=0.01, s=0.6, pan=0.0):
    """phrase: [(bar, beat, len_beats, scale_idx)]。scale_idx None で休符。"""
    tr = song.track(track)
    for (bar, beat, ln, idx) in phrase:
        if idx is None:
            continue
        n = scale_note(root + 12 * octave, scale, idx)
        tr.add(voice(kind, n, ln * song.beat * 0.92, 1.0, a=a, d=0.1, s=s, r=0.08, cutoff=cutoff), song.t(bar0 + bar, beat), gain, pan=pan)


def phrase_from(rhythm, notes, bars):
    """rhythm: 1 小節ぶんの [(beat, len)]、notes: 小節ごとの音階インデックス配列。"""
    out = []
    for b in range(bars):
        ns = notes[b % len(notes)]
        for i, (beat, ln) in enumerate(rhythm):
            out.append((b, beat, ln, ns[i % len(ns)]))
    return out


# ------------------------------------------------------------------ 各曲
def song_lobby():
    # 待機：落ち着いたスパイ系ローファイ（D マイナー 92BPM）
    s = Song(92, 16)
    root, sc = 62, MINOR
    prog = [0, 5, 3, 4]
    drums(s, 0, 16, 'boom', 0.8)
    bassline(s, root, sc, prog, [(0, 1.5, 0), (1.5, 0.5, 0), (2.5, 1, 7), (3.5, 0.5, 5)], kind='tri', cutoff=700, gain=0.55)
    pads(s, root, sc, prog, kind='organ', cutoff=1400, gain=0.12, size=4)
    arp(s, root, sc, prog, kind='bell', step=1, order=(0, 2, 1, 3), octave=1, gain=0.09)
    mel = phrase_from([(0, 0.5), (0.5, 0.5), (1, 1), (2.5, 1.5)], [[4, 3, 2, None], [2, 0, -1, None], [0, 2, 4, None], [3, 2, 1, 1]], 8)
    melody(s, root, sc, mel, kind='tri', gain=0.16, octave=1, bar0=8, cutoff=2500)
    return s, {'arp': {'delay': 0.75, 'reverb': 0.35}, 'lead': {'reverb': 0.3, 'delay': 0.75}, 'pad': {'reverb': 0.3}}


def song_opening():
    # オープニング：重厚なビルドアップ（C マイナー 120BPM）
    s = Song(120, 16)
    root, sc = 60, MINOR
    prog = [0, 0, 5, 6]
    for b in range(4):
        s.track('kick').add(kick(1.0), s.t(b))
    drums(s, 4, 4, 'half', 0.9)
    drums(s, 8, 8, 'rock', 1.0)
    for b in range(0, 8):  # スネアロール
        if b == 7:
            for i in range(16):
                s.track('snare').add(snare(0.3 + i * 0.04), s.t(b, i * 0.25))
    bassline(s, root, sc, prog, [(i * 0.5, 0.5, 0 if i % 4 else 12) for i in range(8)], kind='saw', cutoff=800, gain=0.5)
    pads(s, root, sc, prog, kind='supersaw', cutoff=1600, gain=0.16)
    arp(s, root, sc, prog, kind='saw', step=0.25, order=(0, 1, 2, 3, 2, 1), octave=1, gain=0.08, cutoff=2500)
    mel = [(0, 0, 1.5, 0), (0, 1.5, 0.5, 2), (0, 2, 2, 4), (1, 0, 1, 5), (1, 1, 1, 4), (1, 2, 2, 2),
           (2, 0, 1.5, 3), (2, 1.5, 0.5, 4), (2, 2, 2, 5), (3, 0, 1, 6), (3, 1, 1, 7), (3, 2, 2, 4)]
    melody(s, root, sc, mel, kind='supersaw', gain=0.2, octave=1, bar0=8, cutoff=3000)
    melody(s, root, sc, mel, kind='supersaw', gain=0.2, octave=1, bar0=12, cutoff=3500)
    return s, {'pad': {'reverb': 0.4, 'size': 0.8}, 'lead': {'reverb': 0.35, 'size': 0.8}, 'arp': {'delay': 0.75, 'delay_mix': 0.2}}


def song_toy():
    # MISSION 01：おもちゃ箱・軽快（C メジャー 128BPM）
    s = Song(128, 16)
    root, sc = 60, MAJOR
    prog = [0, 3, 4, 0, 5, 3, 1, 4]
    drums(s, 0, 16, 'rock', 0.75)
    bassline(s, root, sc, prog, [(0, 0.5, 0), (1, 0.5, 7), (2, 0.5, 0), (3, 0.5, 7)], kind='tri', cutoff=1200, gain=0.6)
    arp(s, root, sc, prog, kind='bell', step=0.5, order=(0, 1, 2, 3, 2, 1, 0, 2), octave=1, gain=0.1)
    pads(s, root, sc, prog, kind='organ', cutoff=2000, gain=0.07)
    mel = phrase_from([(0, 0.5), (0.5, 0.5), (1, 0.5), (1.5, 0.5), (2, 1), (3, 1)],
                      [[4, 4, 5, 4, 2, None], [5, 5, 6, 5, 3, None], [4, 2, 4, 6, 7, None], [6, 5, 4, 3, 1, None],
                       [4, 4, 5, 4, 2, 0], [3, 3, 4, 5, 6, None], [5, 4, 3, 2, 1, None], [2, 3, 4, 5, 4, None]], 16)
    melody(s, root, sc, mel, kind='pulse', gain=0.13, octave=1, cutoff=3000)
    return s, {'arp': {'delay': 0.75, 'delay_mix': 0.2}, 'lead': {'reverb': 0.2}}


def song_kart():
    # MISSION 02：カートチェイス・疾走（E マイナー 160BPM）
    s = Song(160, 16)
    root, sc = 64, MINOR
    prog = [0, 5, 6, 4]
    drums(s, 0, 16, 'fast', 0.9)
    bassline(s, root, sc, prog, [(i * 0.5, 0.5, 0 if i % 2 == 0 else 12) for i in range(8)], kind='saw', cutoff=1100, gain=0.5)
    arp(s, root, sc, prog, kind='square', step=0.25, order=(0, 1, 2, 3), octave=1, gain=0.06, cutoff=2600, pan=-0.3)
    pads(s, root, sc, prog, kind='supersaw', cutoff=1500, gain=0.1)
    mel = phrase_from([(0, 0.75), (0.75, 0.75), (1.5, 0.5), (2, 1), (3, 0.5), (3.5, 0.5)],
                      [[7, 6, 4, 6, 4, 3], [5, 4, 2, 4, 2, 1], [6, 5, 4, 5, 7, 8], [9, 8, 7, 6, 5, 4]], 8)
    melody(s, root, sc, mel, kind='supersaw', gain=0.16, octave=1, bar0=8, cutoff=4000)
    for b in (3, 7, 11, 15):  # ブレイクのタム風フィル
        for i in range(4):
            s.track('snare').add(snare(0.6 + i * 0.1), s.t(b, 3 + i * 0.25))
    return s, {'lead': {'delay': 0.5, 'delay_mix': 0.15, 'reverb': 0.2}, 'pad': {'reverb': 0.25}}


def song_gadget():
    # MISSION 03：秘密兵器・こっそり（A マイナー 108BPM）
    s = Song(108, 16)
    root, sc = 57, MINOR
    prog = [0, 0, 3, 4]
    drums(s, 0, 16, 'boom', 0.7)
    bassline(s, root, sc, prog, [(0, 0.5, 0), (0.75, 0.25, 0), (1.5, 0.5, 3), (2, 0.5, 0), (3, 0.5, 7), (3.5, 0.5, 6)],
             kind='tri', cutoff=900, gain=0.6, octave=-1)
    mel = phrase_from([(0, 0.25), (0.5, 0.25), (1, 0.25), (1.5, 0.25), (2.5, 0.25), (3, 0.5)],
                      [[0, 2, 4, 2, 6, 4], [0, 2, 4, 5, 4, 2], [3, 5, 7, 5, 6, 4], [4, 6, 8, 7, 6, 4]], 16)
    melody(s, root, sc, mel, kind='pluck', gain=0.32, octave=1, track='pizz', s=0.2)
    pads(s, root, sc, prog, kind='organ', cutoff=900, gain=0.06, octave=-1)
    for b in range(8, 16):
        s.track('bell').add(voice('bell', scale_note(root + 24, sc, [4, 3, 2, 1][b % 4]), s.beat * 2), s.t(b, 2), 0.08, pan=0.5)
    return s, {'pizz': {'reverb': 0.25}, 'bell': {'delay': 0.75, 'reverb': 0.4}}


def song_monster():
    # MISSION 04：モンスター研究所・冒険チップチューン（G メジャー 140BPM）
    s = Song(140, 16)
    root, sc = 55, MAJOR
    prog = [0, 4, 5, 3, 0, 4, 3, 4]
    drums(s, 0, 16, 'rock', 0.75)
    bassline(s, root, sc, prog, [(i * 0.5, 0.5, 0 if i % 2 == 0 else 7) for i in range(8)], kind='tri', cutoff=2000, gain=0.6)
    arp(s, root, sc, prog, kind='pulse', step=0.25, order=(0, 1, 2, 1), octave=1, gain=0.05, cutoff=3500, pan=0.3)
    mel = phrase_from([(0, 1), (1, 0.5), (1.5, 0.5), (2, 1.5), (3.5, 0.5)],
                      [[7, 6, 7, 9, 8], [7, 4, 5, 6, None], [5, 7, 8, 9, 10], [11, 10, 9, 8, 7],
                       [7, 6, 7, 9, 11], [12, 11, 9, 7, None], [8, 9, 10, 11, 10], [9, 8, 7, 6, 4]], 16)
    melody(s, root, sc, mel, kind='square', gain=0.11, octave=0, cutoff=4500)
    melody(s, root, sc, [(b, bt, ln, (i - 2) if i is not None else None) for (b, bt, ln, i) in mel],
           kind='tri', gain=0.07, octave=0, track='harm', pan=0.4)
    return s, {'lead': {'delay': 0.75, 'delay_mix': 0.15}}


def song_detective():
    # FINAL MISSION：推理・サスペンス（F# マイナー 88BPM）
    s = Song(88, 16)
    root, sc = 54, MINOR
    prog = [0, 5, 1, 4]
    for b in range(16):
        for i in range(8):
            s.track('tick').add(tick(0.5 if i % 2 == 0 else 0.25), s.t(b, i * 0.5), pan=0.6)
    drums(s, 4, 12, 'half', 0.75)
    bassline(s, root, sc, prog, [(0, 2, 0), (2, 1, 0), (3, 1, 1)], kind='saw', cutoff=500, gain=0.6, octave=-1)
    pads(s, root, sc, prog, kind='supersaw', cutoff=900, gain=0.14, octave=0)
    mel = [(0, 0, 1, 4), (0, 1, 1, 3), (0, 2, 2, 2), (1, 0, 3, 1), (2, 0, 1, 2), (2, 1, 1, 3), (2, 2, 2, 4), (3, 0, 3, 7)]
    melody(s, root, sc, mel, kind='tri', gain=0.18, octave=1, bar0=8, cutoff=2000)
    melody(s, root, sc, mel, kind='tri', gain=0.18, octave=1, bar0=12, cutoff=2400)
    for b in range(0, 16, 2):
        s.track('bell').add(voice('bell', root + 24 + 7, s.beat), s.t(b, 3.5), 0.06, pan=-0.5)
    return s, {'pad': {'reverb': 0.45, 'size': 0.9}, 'lead': {'reverb': 0.4, 'delay': 0.75}, 'bell': {'reverb': 0.5, 'delay': 1.0}}


def song_ranking():
    # ランキング：ドラムロールから華やかに（Bb メジャー 120BPM）
    s = Song(120, 16)
    root, sc = 58, MAJOR
    prog = [0, 4, 5, 3]
    for b in range(4):
        for i in range(16):
            s.track('snare').add(snare(0.25 + 0.15 * b + i * 0.01, seed=i), s.t(b, i * 0.25))
    s.track('kick').add(kick(1.0), s.t(4))
    drums(s, 4, 12, 'march', 0.9)
    bassline(s, root, sc, prog, [(0, 1, 0), (1, 1, 7), (2, 1, 0), (3, 1, 4)], kind='saw', cutoff=900, gain=0.45)
    pads(s, root, sc, prog, kind='supersaw', cutoff=2400, gain=0.13)
    mel = [(0, 0, 1, 4), (0, 1, 1, 4), (0, 2, 1, 4), (0, 3, 1, 7), (1, 0, 3, 6), (2, 0, 1, 5), (2, 1, 1, 6),
           (2, 2, 1, 7), (2, 3, 1, 8), (3, 0, 4, 7)]
    melody(s, root, sc, mel, kind='supersaw', gain=0.18, octave=1, bar0=4, cutoff=3800)
    melody(s, root, sc, mel, kind='supersaw', gain=0.18, octave=1, bar0=8, cutoff=3800)
    melody(s, root, sc, mel, kind='supersaw', gain=0.2, octave=1, bar0=12, cutoff=4500)
    return s, {'pad': {'reverb': 0.35}, 'lead': {'reverb': 0.3, 'size': 0.7}}


def song_ending():
    # エンディング：あたたかく（F メジャー 84BPM）
    s = Song(84, 16)
    root, sc = 53, MAJOR
    prog = [0, 4, 5, 3, 0, 4, 3, 4]
    drums(s, 8, 8, 'half', 0.6)
    bassline(s, root, sc, prog, [(0, 2, 0), (2, 2, 4)], kind='tri', cutoff=700, gain=0.55)
    pads(s, root, sc, prog, kind='organ', cutoff=1800, gain=0.12, size=4)
    arp(s, root, sc, prog, kind='pluck', step=0.5, order=(0, 1, 2, 3, 2, 1, 2, 1), octave=1, gain=0.18)
    mel = phrase_from([(0, 1.5), (1.5, 0.5), (2, 2)],
                      [[4, 5, 4], [3, 2, 1], [2, 3, 5], [4, 3, 4], [4, 5, 7], [8, 7, 6], [5, 4, 3], [2, 1, None]], 8)
    melody(s, root, sc, mel, kind='bell', gain=0.16, octave=2, bar0=8, s=0.4)
    return s, {'arp': {'reverb': 0.4}, 'lead': {'reverb': 0.45, 'delay': 0.75}, 'pad': {'reverb': 0.4}}


# 同じ雰囲気の場面は曲を兼ねる
SONGS = {
    'bgm_lobby': song_lobby,
    'opening': song_opening,
    'bgm_toy': song_toy,
    'bgm_kart': song_kart,
    'bgm_gadget': song_gadget,
    'bgm_monster': song_monster,
    'bgm_detective': song_detective,
    'bgm_ranking': song_ranking,
    'bgm_ending': song_ending,
}


def write_mp3(path, audio, loops=2):
    audio = np.tile(audio, loops)  # 1 ファイルを 2 周ぶんにして、ループの継ぎ目を目立たなくする
    pcm = (np.clip(audio.T, -1, 1) * 32767).astype('<i2')
    with tempfile.NamedTemporaryFile(suffix='.wav', delete=False) as f:
        tmp = f.name
    try:
        with wave.open(tmp, 'wb') as w:
            w.setnchannels(2)
            w.setsampwidth(2)
            w.setframerate(SR)
            w.writeframes(pcm.tobytes())
        # 曲ごとの音量差をなくすため、ラウドネスを測って全曲 TARGET_LUFS にそろえる（ピークは -1 dBFS まで）
        meas = subprocess.run(['ffmpeg', '-hide_banner', '-i', tmp, '-af', 'ebur128', '-f', 'null', '-'],
                              capture_output=True, text=True).stderr
        integ = float(meas.rsplit('I:', 1)[1].split('LUFS')[0])
        peak_db = 20 * np.log10(np.max(np.abs(audio)) or 1.0)
        gain = min(TARGET_LUFS - integ, -1.0 - peak_db)
        subprocess.run(['ffmpeg', '-y', '-loglevel', 'error', '-i', tmp, '-af', f'volume={gain:.2f}dB',
                        '-codec:a', 'libmp3lame', '-b:a', '160k',
                        '-metadata', 'title=' + os.path.basename(path), '-metadata', 'artist=LIVANT ZERO SYSTEM',
                        path], check=True)
    finally:
        os.unlink(tmp)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--out', default=os.path.join(os.path.dirname(__file__), '..', '..', 'media-default'))
    ap.add_argument('--only', default='')
    args = ap.parse_args()
    os.makedirs(args.out, exist_ok=True)
    for name, fn in SONGS.items():
        if args.only and name != args.only:
            continue
        song, fx = fn()
        audio = song.render(fx)
        out = os.path.join(args.out, name + '.mp3')
        write_mp3(out, audio)
        print(f'{name}.mp3  {song.bpm}BPM  {song.length:.1f}s x2', file=sys.stderr)


if __name__ == '__main__':
    main()
