#!/usr/bin/env python3
"""秘密兵器カード10種（MISSION 03 秘密兵器ジェスチャー）のイラストを SVG で書き出す。

すべてこのスクリプトで描いたオリジナルなので、外部素材のライセンスは関係ない。
出力先: media-default/card_*.svg（media/ に同名ファイルを置けば差し替え可能）

    python3 tools/art/make_cards.py
"""
import os

OUT = os.path.join(os.path.dirname(__file__), '..', '..', 'media-default')
INK = '#23283a'

# (ファイル名, 表示名, 背景の丸の色, 中身)
CARDS = []


def card(name, label, tint):
    def deco(fn):
        CARDS.append((name, label, tint, fn()))
        return fn
    return deco


def frame(no, label, tint, body):
    return f'''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 600" width="600" height="600">
<title>{label}</title>
<defs>
  <radialGradient id="bg" cx="50%" cy="45%" r="60%"><stop offset="0" stop-color="#ffffff"/><stop offset="1" stop-color="#fff1d6"/></radialGradient>
</defs>
<rect x="6" y="6" width="588" height="588" rx="54" fill="url(#bg)" stroke="#c9a45c" stroke-width="12"/>
<circle cx="300" cy="300" r="225" fill="{tint}"/>
<g fill="#ffffff" opacity=".9"><path d="M110 470 l8 20 20 8 -20 8 -8 20 -8 -20 -20 -8 20 -8z"/><path d="M500 110 l6 15 15 6 -15 6 -6 15 -6 -15 -15 -6 15 -6z"/></g>
{body}
<circle cx="66" cy="66" r="38" fill="#c9a45c" stroke="{INK}" stroke-width="6"/>
<text x="66" y="79" font-family="Arial Black,Arial,sans-serif" font-weight="900" font-size="34" text-anchor="middle" fill="{INK}">{no:02d}</text>
</svg>
'''


G = f'stroke="{INK}" stroke-width="10" stroke-linejoin="round" stroke-linecap="round"'


@card('card_jetboots.svg', 'ジェットブーツ', '#ffd9d2')
def jetboots():
    return f'''<g stroke="#3fa7ff" stroke-width="12" stroke-linecap="round" opacity=".8">
  <line x1="70" y1="215" x2="150" y2="215"/><line x1="55" y1="275" x2="160" y2="275"/><line x1="80" y1="335" x2="150" y2="335"/></g>
<g {G}>
  <path d="M205 452 Q215 560 238 478 Q252 575 268 476 Q290 560 292 452 Z" fill="#ffb02e"/>
  <path d="M222 455 Q232 515 241 478 Q250 525 262 458 Z" fill="#ffe14d" stroke-width="0"/>
  <path d="M200 418 L298 418 L284 458 L214 458 Z" fill="#b8c2d0"/>
  <path d="M212 140 L340 140 L340 292 Q430 300 462 352 Q478 380 462 404 L188 404 L188 300 Q186 200 212 140 Z" fill="#e8463c"/>
  <path d="M182 398 L470 398 Q480 426 456 432 L182 432 Z" fill="#f6f6f6"/>
  <rect x="198" y="120" width="156" height="40" rx="14" fill="#ffd23f"/>
  <path d="M340 205 L298 222 M340 240 L298 257 M340 275 L305 288" fill="none" stroke="#ffffff" stroke-width="10"/>
  <path d="M262 222 L236 290 L266 290 L248 346 L300 268 L270 268 L290 222 Z" fill="#ffd23f" stroke-width="7"/>
</g>'''


@card('card_warpdoor.svg', 'ワープドア', '#e4dcff')
def warpdoor():
    spiral = 'M300 300 a12 12 0 0 1 24 0 a24 24 0 0 1 -48 0 a36 36 0 0 1 72 0 a48 48 0 0 1 -96 0 a60 60 0 0 1 120 0 a72 72 0 0 1 -144 0'
    return f'''<g {G}>
  <rect x="190" y="100" width="220" height="380" rx="16" fill="#8a5a33"/>
  <rect x="214" y="124" width="172" height="356" rx="8" fill="#3b1d7a"/>
  <path d="{spiral}" fill="none" stroke="#9fd3ff" stroke-width="12"/>
  <circle cx="300" cy="300" r="10" fill="#ffffff" stroke-width="0"/>
  <path d="M386 124 L470 92 L470 512 L386 480 Z" fill="#c98b4e"/>
  <circle cx="452" cy="300" r="13" fill="#ffd23f" stroke-width="7"/>
  <rect x="172" y="474" width="256" height="26" rx="8" fill="#6b4224"/>
</g>
<g fill="#ffd23f" stroke="{INK}" stroke-width="6" stroke-linejoin="round">
  <path d="M120 170 l12 28 28 12 -28 12 -12 28 -12 -28 -28 -12 28 -12z"/>
  <path d="M150 380 l8 18 18 8 -18 8 -8 18 -8 -18 -18 -8 18 -8z"/>
</g>'''


@card('card_cloak.svg', '透明マント', '#d6f1ff')
def cloak():
    return f'''<defs><linearGradient id="fade" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#7fc8ff" stop-opacity=".95"/><stop offset="1" stop-color="#7fc8ff" stop-opacity=".15"/></linearGradient></defs>
<g {G}>
  <ellipse cx="262" cy="500" rx="30" ry="16" fill="#e8463c"/>
  <ellipse cx="338" cy="500" rx="30" ry="16" fill="#e8463c"/>
  <path d="M300 92 Q382 96 392 196 Q470 300 482 466 Q450 446 420 474 Q390 446 360 476 Q330 448 300 478 Q270 448 240 476 Q210 446 180 474 Q150 446 118 466 Q130 300 208 196 Q218 96 300 92 Z" fill="url(#fade)" stroke-dasharray="26 18"/>
  <ellipse cx="300" cy="176" rx="58" ry="50" fill="#1d2633"/>
  <circle cx="280" cy="176" r="11" fill="#ffffff" stroke-width="0"/>
  <circle cx="320" cy="176" r="11" fill="#ffffff" stroke-width="0"/>
  <circle cx="300" cy="248" r="20" fill="#ffd23f" stroke-width="8"/>
</g>
<g fill="#ffffff" stroke="{INK}" stroke-width="6" stroke-linejoin="round">
  <path d="M196 312 l10 24 24 10 -24 10 -10 24 -10 -24 -24 -10 24 -10z"/>
  <path d="M398 336 l9 21 21 9 -21 9 -9 21 -9 -21 -21 -9 21 -9z"/>
  <path d="M300 386 l7 16 16 7 -16 7 -7 16 -7 -16 -16 -7 16 -7z"/>
</g>'''


@card('card_shrinklight.svg', '縮小ライト', '#fff0b3')
def shrinklight():
    return f'''<path d="M330 248 L540 170 L540 430 L330 352 Z" fill="#ffe14d" opacity=".75"/>
<g {G}>
  <rect x="76" y="262" width="200" height="76" rx="20" fill="#3fa7ff"/>
  <rect x="120" y="282" width="56" height="36" rx="8" fill="#e8463c" stroke-width="7"/>
  <path d="M276 250 L334 228 L334 372 L276 350 Z" fill="#b8c2d0"/>
  <ellipse cx="334" cy="300" rx="14" ry="72" fill="#fffbe0" stroke-width="7"/>
  <rect x="420" y="240" width="110" height="110" rx="10" fill="none" stroke-dasharray="18 14" stroke-width="7" opacity=".6"/>
  <rect x="452" y="272" width="46" height="46" rx="6" fill="#ff7a59" stroke-width="7"/>
</g>
<g stroke="{INK}" stroke-width="8" stroke-linecap="round" fill="none">
  <path d="M424 244 L446 266 M526 244 L504 266 M424 346 L446 324 M526 346 L504 324"/>
</g>'''


@card('card_timewatch.svg', 'タイムウォッチ', '#d8f5e3')
def timewatch():
    ticks = ''.join(
        f'<line x1="{300 + 92 * c:.1f}" y1="{300 + 92 * s:.1f}" x2="{300 + 108 * c:.1f}" y2="{300 + 108 * s:.1f}"/>'
        for c, s in [(1, 0), (0, 1), (-1, 0), (0, -1)])
    return f'''<g {G}>
  <rect x="244" y="70" width="112" height="460" rx="30" fill="#6b4224"/>
  <rect x="412" y="282" width="34" height="36" rx="8" fill="#c9a45c"/>
  <circle cx="300" cy="300" r="140" fill="#c9a45c"/>
  <circle cx="300" cy="300" r="116" fill="#ffffff" stroke-width="8"/>
  <g stroke-width="9">{ticks}</g>
  <line x1="300" y1="300" x2="300" y2="222" stroke-width="12"/>
  <line x1="300" y1="300" x2="360" y2="330" stroke-width="10"/>
  <circle cx="300" cy="300" r="12" fill="#e8463c" stroke-width="6"/>
</g>
<g fill="none" stroke="#2f9e5b" stroke-width="16" stroke-linecap="round">
  <path d="M150 210 A170 170 0 0 1 300 128"/>
</g>
<path d="M126 196 L174 186 L152 236 Z" fill="#2f9e5b" stroke="{INK}" stroke-width="6" stroke-linejoin="round"/>
<g fill="none" stroke="#2f9e5b" stroke-width="16" stroke-linecap="round">
  <path d="M450 390 A170 170 0 0 1 300 472"/>
</g>
<path d="M474 404 L426 414 L448 364 Z" fill="#2f9e5b" stroke="{INK}" stroke-width="6" stroke-linejoin="round"/>'''


@card('card_mic.svg', '翻訳マイク', '#ffe0ef')
def mic():
    jp = 'Hiragino Sans,Hiragino Kaku Gothic ProN,Noto Sans CJK JP,Noto Sans JP,Meiryo,sans-serif'
    return f'''<g {G}>
  <path d="M86 120 h150 a24 24 0 0 1 24 24 v80 a24 24 0 0 1 -24 24 h-82 l-40 36 v-36 h-28 a24 24 0 0 1 -24 -24 v-80 a24 24 0 0 1 24 -24z" fill="#3fa7ff"/>
  <path d="M364 120 h150 a24 24 0 0 1 24 24 v80 a24 24 0 0 1 -24 24 h-28 v36 l-40 -36 h-82 a24 24 0 0 1 -24 -24 v-80 a24 24 0 0 1 24 -24z" fill="#ff7ab0"/>
  <path d="M300 520 L300 458 M240 528 L360 528" fill="none"/>
  <path d="M228 360 Q228 456 300 456 Q372 456 372 360" fill="none"/>
  <rect x="244" y="190" width="112" height="210" rx="56" fill="#b8c2d0"/>
  <path d="M244 280 H356 M244 320 H356 M300 196 V398" fill="none" stroke-width="7" opacity=".55"/>
  <rect x="244" y="300" width="112" height="20" fill="#ffd23f" stroke-width="7"/>
</g>
<text x="161" y="212" font-family="Arial Black,Arial,sans-serif" font-weight="900" font-size="82" text-anchor="middle" fill="#ffffff">A</text>
<text x="439" y="212" font-family="{jp}" font-weight="900" font-size="76" text-anchor="middle" fill="#ffffff">あ</text>
<path d="M262 168 Q300 140 338 168" fill="none" stroke="{INK}" stroke-width="8" stroke-linecap="round"/>
<path d="M328 152 L342 172 L318 176" fill="none" stroke="{INK}" stroke-width="8" stroke-linecap="round" stroke-linejoin="round"/>'''


@card('card_robothand.svg', 'ロボットハンド', '#dfe6f0')
def robothand():
    return f'''<g {G}>
  <rect x="80" y="456" width="140" height="44" rx="14" fill="#6b7686"/>
  <path d="M140 462 L240 330" stroke="#6b7686" stroke-width="54"/>
  <path d="M140 462 L240 330" fill="none"/>
  <path d="M240 330 L380 270" stroke="#9aa6b5" stroke-width="54"/>
  <circle cx="140" cy="462" r="30" fill="#3fa7ff"/>
  <circle cx="240" cy="330" r="34" fill="#3fa7ff"/>
  <rect x="368" y="226" width="64" height="92" rx="16" fill="#6b7686" transform="rotate(-23 400 272)"/>
  <path d="M420 228 Q480 150 520 196 Q500 210 476 214 Q458 228 440 250 Z" fill="#b8c2d0"/>
  <path d="M440 312 Q510 380 540 322 Q520 316 500 302 Q480 290 452 282 Z" fill="#b8c2d0"/>
  <circle cx="400" cy="272" r="16" fill="#ffd23f" stroke-width="7"/>
</g>
<circle cx="500" cy="262" r="28" fill="#e8463c" stroke="{INK}" stroke-width="8"/>
<path d="M486 250 Q494 242 504 244" fill="none" stroke="#ffffff" stroke-width="7" stroke-linecap="round"/>'''


@card('card_goggles.svg', '望遠ゴーグル', '#d2f4f1')
def goggles():
    def lens(cx):
        return f'''<circle cx="{cx}" cy="300" r="98" fill="#c9a45c"/>
  <circle cx="{cx}" cy="300" r="76" fill="#9aa6b5"/>
  <circle cx="{cx}" cy="300" r="56" fill="#3fa7ff"/>
  <circle cx="{cx}" cy="300" r="36" fill="#1f5fae" stroke-width="7"/>
  <path d="M{cx - 30} 268 Q{cx - 8} 252 {cx + 14} 262" fill="none" stroke="#ffffff" stroke-width="9"/>'''
    return f'''<g {G}>
  <path d="M70 280 Q60 300 70 320 L140 320 L140 280 Z" fill="#6b4224"/>
  <path d="M530 280 Q540 300 530 320 L460 320 L460 280 Z" fill="#6b4224"/>
  <rect x="270" y="282" width="60" height="34" rx="12" fill="#6b4224"/>
  {lens(192)}
  {lens(408)}
</g>
<g stroke="{INK}" stroke-width="8" stroke-linecap="round">
  <line x1="150" y1="150" x2="128" y2="122"/><line x1="192" y1="138" x2="192" y2="104"/><line x1="234" y1="150" x2="256" y2="122"/>
  <line x1="366" y1="150" x2="344" y2="122"/><line x1="408" y1="138" x2="408" y2="104"/><line x1="450" y1="150" x2="472" y2="122"/>
</g>'''


@card('card_drone.svg', 'お手紙ドローン', '#dff0ff')
def drone():
    def rotor(x):
        return f'''<ellipse cx="{x}" cy="150" rx="74" ry="16" fill="#cfe6ff" opacity=".9"/>
  <line x1="{x}" y1="150" x2="{x}" y2="186"/>'''
    return f'''<g {G}>
  <path d="M150 190 L250 236 M450 190 L350 236" fill="none" stroke-width="22"/>
  <path d="M150 190 L250 236 M450 190 L350 236" fill="none" stroke="#9aa6b5" stroke-width="10"/>
  {rotor(150)}
  {rotor(450)}
  <rect x="230" y="210" width="140" height="74" rx="30" fill="#3fa7ff"/>
  <circle cx="300" cy="248" r="18" fill="#1d2633" stroke-width="6"/>
  <circle cx="306" cy="242" r="5" fill="#ffffff" stroke-width="0"/>
  <path d="M262 284 L240 360 M338 284 L360 360" fill="none" stroke-width="7"/>
  <rect x="200" y="350" width="200" height="128" rx="10" fill="#ffffff"/>
  <path d="M202 356 L300 424 L398 356" fill="none"/>
  <path d="M300 430 C282 412 268 430 300 456 C332 430 318 412 300 430 Z" fill="#e8463c" stroke-width="6"/>
</g>
<g stroke="{INK}" stroke-width="7" stroke-linecap="round" opacity=".7">
  <line x1="80" y1="250" x2="120" y2="250"/><line x1="480" y1="250" x2="520" y2="250"/>
</g>'''


@card('card_bubblegum.svg', 'ふくらむ風船ガム', '#ffe3f0')
def bubblegum():
    return f'''<circle cx="330" cy="246" r="190" fill="none" stroke="#ff5ca8" stroke-width="7" stroke-dasharray="16 16" opacity=".7"/>
<g {G}>
  <circle cx="330" cy="246" r="140" fill="#ff8cc6"/>
  <path d="M258 170 Q288 138 330 134" fill="none" stroke="#ffffff" stroke-width="16"/>
  <circle cx="246" cy="204" r="10" fill="#ffffff" stroke-width="0"/>
  <g transform="rotate(-14 175 462)">
    <rect x="96" y="410" width="160" height="104" rx="10" fill="#ffffff"/>
    <rect x="96" y="440" width="160" height="44" fill="#ff5ca8" stroke-width="7"/>
  </g>
</g>
<text x="175" y="478" transform="rotate(-14 175 462)" font-family="Arial Black,Arial,sans-serif" font-weight="900" font-size="36" text-anchor="middle" fill="#ffffff">GUM</text>
<g fill="none" stroke="#c2185b" stroke-width="10" stroke-linecap="round" stroke-linejoin="round">
  <path d="M470 108 L512 66 M482 66 L512 66 L512 96"/>
  <path d="M520 262 L566 262 M548 244 L566 262 L548 280"/>
  <path d="M470 386 L506 422 M506 392 L506 422 L476 422"/>
</g>'''


def main():
    os.makedirs(OUT, exist_ok=True)
    for i, (name, label, tint, body) in enumerate(CARDS, 1):
        with open(os.path.join(OUT, name), 'w', encoding='utf-8') as f:
            f.write(frame(i, label, tint, body))
        print(name, label)


if __name__ == '__main__':
    main()
