#!/usr/bin/env python3
"""MISSION 01「消えたおもちゃ」間違い探しの「前」「後」イラストを SVG で書き出す。

オリジナルのイラスト（外部素材なし）。違いは 5 か所で、seed.js の正解位置（spots）と同じ場所:
  1. ロボットが消えている   (12.5%, 21%)
  2. ボールの色             (12.5%, 46.7%)
  3. 時計の時刻 20:10→20:16 (60%, 18.5%)
  4. おもちゃ箱が消えている (26.3%, 84.2%)
  5. 移動指示書が落ちている (60.8%, 85.8%)

出力先: media-default/toy_before.svg, media-default/toy_after.svg

    python3 tools/art/make_toyroom.py
"""
import math
import os

OUT = os.path.join(os.path.dirname(__file__), '..', '..', 'media-default')
INK = '#3a3440'
JP = 'Hiragino Sans,Hiragino Kaku Gothic ProN,Noto Sans CJK JP,Noto Sans JP,Meiryo,sans-serif'
MONO = 'Menlo,Consolas,monospace'


def room():
    s = []
    # 壁（ストライプ）と腰板
    s.append('<rect width="800" height="430" fill="#efe3cc"/>')
    for x in range(0, 800, 60):
        s.append(f'<rect x="{x}" y="0" width="22" height="380" fill="#e7d8bb"/>')
    s.append(f'<rect x="0" y="380" width="800" height="50" fill="#d4bf98"/><line x1="0" y1="380" x2="800" y2="380" stroke="#b79f74" stroke-width="4"/>')
    # 床（板張り）
    s.append('<rect y="430" width="800" height="170" fill="#b98d5f"/>')
    for i, y in enumerate((470, 520, 570)):
        s.append(f'<line x1="0" y1="{y}" x2="800" y2="{y}" stroke="#a37a50" stroke-width="2"/>')
        off = 90 if i % 2 else 0
        for x in range(60 + off, 800, 180):
            s.append(f'<line x1="{x}" y1="{y - 40 if y != 470 else 430}" x2="{x}" y2="{y}" stroke="#a37a50" stroke-width="2"/>')
    s.append('<ellipse cx="470" cy="560" rx="230" ry="26" fill="#8f3f3f" opacity=".35"/>')
    return s


def shelf():
    s = []
    s.append(f'<g stroke="{INK}" stroke-width="3"><rect x="30" y="60" width="14" height="380" fill="#7a4d2a"/><rect x="396" y="60" width="14" height="380" fill="#7a4d2a"/>')
    for y in (56, 180, 310, 426):
        s.append(f'<rect x="30" y="{y}" width="380" height="14" fill="#8a5a33"/>')
    s.append('</g>')
    return s


def robot():
    return [f'<g stroke="{INK}" stroke-width="3"><line x1="100" y1="86" x2="100" y2="72" stroke-width="4"/><circle cx="100" cy="70" r="6" fill="#e8463c"/>'
            '<rect x="80" y="86" width="40" height="34" rx="6" fill="#aeb8c6"/><circle cx="92" cy="102" r="5" fill="#2b7de9"/><circle cx="108" cy="102" r="5" fill="#2b7de9"/>'
            '<rect x="72" y="120" width="56" height="58" rx="6" fill="#9aa6b5"/><rect x="86" y="132" width="28" height="18" rx="3" fill="#ffd23f"/>'
            '<rect x="62" y="128" width="10" height="34" rx="4" fill="#7d8796"/><rect x="128" y="128" width="10" height="34" rx="4" fill="#7d8796"/></g>']


def top_shelf_rest():
    s = []
    # ロケット
    s.append(f'<g stroke="{INK}" stroke-width="3"><path d="M200 92 C214 110 218 140 216 180 L184 180 C182 140 186 110 200 92Z" fill="#f4f4f4"/>'
             '<circle cx="200" cy="130" r="9" fill="#62b6ff"/><path d="M184 156 L168 180 L184 180Z M216 156 L232 180 L216 180Z" fill="#e8463c"/></g>')
    # くま
    s.append(f'<g fill="#b07443" stroke="{INK}" stroke-width="3"><circle cx="270" cy="106" r="10"/><circle cx="310" cy="106" r="10"/><ellipse cx="290" cy="160" rx="30" ry="20"/><circle cx="290" cy="124" r="24"/></g>'
             '<circle cx="282" cy="120" r="3.5" fill="#222"/><circle cx="298" cy="120" r="3.5" fill="#222"/><ellipse cx="290" cy="131" rx="8" ry="6" fill="#e9c49a"/><circle cx="290" cy="129" r="3" fill="#222"/>'
             '<path d="M278 146 L290 152 L302 146 L302 158 L290 152 L278 158Z" fill="#e8463c" stroke="#3a3440" stroke-width="2"/>')
    # 本
    for x, h, c in ((340, 62, '#3f7fd8'), (356, 54, '#4caf50'), (372, 66, '#ff9800')):
        s.append(f'<rect x="{x}" y="{180 - h}" width="15" height="{h}" fill="{c}" stroke="{INK}" stroke-width="3"/>')
    s.append(f'<rect x="386" y="128" width="15" height="52" fill="#9c27b0" stroke="{INK}" stroke-width="3" transform="rotate(10 393 180)"/>')
    return s


def ball(color):
    return [f'<g><circle cx="100" cy="280" r="28" fill="{color}" stroke="{INK}" stroke-width="3"/><path d="M74 270 Q100 290 126 270" stroke="#fff" stroke-width="5" fill="none"/></g>']


def middle_shelf_rest():
    s = []
    for x, y, c, t in ((160, 270, '#4caf50', 'A'), (205, 270, '#ff9800', 'B'), (182, 230, '#9c27b0', 'C')):
        s.append(f'<rect x="{x}" y="{y}" width="40" height="40" rx="4" fill="{c}" stroke="{INK}" stroke-width="3"/>'
                 f'<text x="{x + 20}" y="{y + 28}" font-family="Arial,sans-serif" font-weight="900" font-size="22" text-anchor="middle" fill="#fff">{t}</text>')
    # あひる
    s.append(f'<g stroke="#c99a00" stroke-width="3"><ellipse cx="335" cy="292" rx="32" ry="18" fill="#ffd23f"/><circle cx="356" cy="264" r="15" fill="#ffd23f"/></g>'
             '<path d="M369 262 L384 266 L369 271Z" fill="#ff8a00"/><circle cx="360" cy="260" r="2.5" fill="#222"/>')
    return s


def bottom_shelf():
    s = []
    # 汽車
    s.append(f'<g stroke="{INK}" stroke-width="3"><rect x="62" y="378" width="64" height="40" rx="4" fill="#e8463c"/><rect x="92" y="352" width="34" height="28" fill="#e8463c"/>'
             '<rect x="98" y="358" width="22" height="16" fill="#bfe3ff"/><rect x="70" y="360" width="14" height="18" fill="#3a3440"/>'
             '<rect x="132" y="386" width="62" height="32" rx="4" fill="#3f7fd8"/>'
             '<circle cx="80" cy="420" r="9" fill="#3a3440"/><circle cx="112" cy="420" r="9" fill="#3a3440"/><circle cx="148" cy="420" r="9" fill="#3a3440"/><circle cx="178" cy="420" r="9" fill="#3a3440"/></g>')
    # わなげ（スタッキング）
    s.append(f'<g stroke="{INK}" stroke-width="3"><rect x="246" y="344" width="8" height="80" fill="#c98b4e"/>')
    for i, (w, c) in enumerate(((64, '#e8463c'), (54, '#ff9800'), (44, '#ffd23f'), (34, '#4caf50'))):
        y = 412 - i * 16
        s.append(f'<ellipse cx="250" cy="{y}" rx="{w / 2}" ry="9" fill="{c}"/>')
    s.append('</g>')
    # たいこ
    s.append(f'<g stroke="{INK}" stroke-width="3"><rect x="300" y="372" width="80" height="50" fill="#3f7fd8"/><ellipse cx="340" cy="372" rx="40" ry="10" fill="#f4f4f4"/>'
             '<path d="M300 380 L320 416 L340 380 L360 416 L380 380" fill="none" stroke="#ffd23f" stroke-width="4"/>'
             '<line x1="352" y1="356" x2="392" y2="326" stroke-width="5"/><circle cx="394" cy="324" r="6" fill="#ffffff"/></g>')
    return s


def clock(hh, mm):
    s = [f'<g><circle cx="480" cy="90" r="40" fill="#fff" stroke="#555" stroke-width="6"/>']
    for k in range(12):
        a = math.radians(k * 30)
        s.append(f'<circle cx="{480 + 31 * math.sin(a):.1f}" cy="{90 - 31 * math.cos(a):.1f}" r="2.5" fill="#555"/>')
    ah = math.radians(((hh % 12) + mm / 60) * 30)
    am = math.radians(mm * 6)
    s.append(f'<line x1="480" y1="90" x2="{480 + 22 * math.sin(ah):.1f}" y2="{90 - 22 * math.cos(ah):.1f}" stroke="#222" stroke-width="6" stroke-linecap="round"/>')
    s.append(f'<line x1="480" y1="90" x2="{480 + 32 * math.sin(am):.1f}" y2="{90 - 32 * math.cos(am):.1f}" stroke="#222" stroke-width="4" stroke-linecap="round"/>')
    s.append('<circle cx="480" cy="90" r="4" fill="#e8463c"/>')
    s.append(f'<rect x="446" y="136" width="68" height="24" rx="4" fill="#1d2633"/><text x="480" y="154" font-family="{MONO}" font-size="17" font-weight="700" text-anchor="middle" fill="#7dffb0">{hh:02d}:{mm:02d}</text></g>')
    return s


def wall_extras():
    s = []
    # ポスター
    s.append(f'<g stroke="{INK}" stroke-width="3"><rect x="432" y="190" width="96" height="120" fill="#12203a"/>'
             '<circle cx="480" cy="236" r="26" fill="none" stroke="#c9a45c" stroke-width="5"/><path d="M468 236 L478 246 L494 226" fill="none" stroke="#c9a45c" stroke-width="5"/></g>'
             '<text x="480" y="288" font-family="Arial,sans-serif" font-size="15" font-weight="900" text-anchor="middle" fill="#c9a45c" letter-spacing="2">LIVANT</text>'
             '<circle cx="480" cy="194" r="5" fill="#e8463c"/>')
    # 監視カメラ
    s.append(f'<g stroke="{INK}" stroke-width="3"><rect x="740" y="20" width="10" height="26" fill="#7d8898"/><rect x="706" y="36" width="50" height="24" rx="6" fill="#d7dde6" transform="rotate(18 730 48)"/></g>'
             '<circle cx="712" cy="52" r="4" fill="#e8463c"/>')
    return s


def vault():
    s = [f'<g><rect x="560" y="80" width="210" height="350" rx="8" fill="#7d8898" stroke="#4f5866" stroke-width="6"/>'
         '<rect x="580" y="150" width="170" height="260" rx="6" fill="none" stroke="#5f6b7a" stroke-width="4"/>'
         '<circle cx="665" cy="275" r="48" fill="none" stroke="#3e4653" stroke-width="8"/>']
    for k in range(6):
        a = math.radians(k * 60)
        s.append(f'<line x1="665" y1="275" x2="{665 + 48 * math.cos(a):.1f}" y2="{275 + 48 * math.sin(a):.1f}" stroke="#3e4653" stroke-width="6"/>')
    s.append('<circle cx="665" cy="275" r="12" fill="#c9a45c" stroke="#3e4653" stroke-width="4"/>')
    for x in (575, 755):
        for y in (100, 200, 300, 410):
            s.append(f'<circle cx="{x}" cy="{y}" r="5" fill="#4f5866"/>')
    s.append(f'<rect x="610" y="96" width="110" height="36" rx="4" fill="#1d2633"/><text x="665" y="122" font-family="{MONO}" font-size="22" font-weight="900" text-anchor="middle" fill="#fff">H-01</text>'
             '<text x="665" y="72" font-family="Arial,sans-serif" font-size="18" font-weight="900" text-anchor="middle" fill="#4f5866" letter-spacing="4">VAULT</text></g>')
    # 足元の注意テープ
    s.append('<g><rect x="560" y="440" width="210" height="18" fill="#ffd23f" stroke="#3a3440" stroke-width="3"/>')
    for x in range(566, 770, 26):
        s.append(f'<path d="M{x} 441 L{x + 12} 441 L{x + 4} 457 L{x - 8} 457Z" fill="#3a3440"/>')
    s.append('</g>')
    return s


def plant():
    return [f'<g stroke="{INK}" stroke-width="3"><path d="M728 470 Q706 420 724 380 Q742 420 734 470Z" fill="#4caf50"/><path d="M740 470 Q760 410 786 400 Q776 440 748 470Z" fill="#3e9a46"/>'
            '<path d="M732 470 Q700 446 690 418 Q722 430 740 470Z" fill="#57c76a"/><path d="M706 468 L770 468 L760 530 L716 530Z" fill="#c9673d"/></g>']


def toybox():
    return [f'<g><rect x="120" y="462" width="180" height="98" rx="6" fill="#d9534f" stroke="#8e2f2c" stroke-width="4"/>'
            '<rect x="112" y="450" width="196" height="22" rx="5" fill="#e8746f" stroke="#8e2f2c" stroke-width="4"/>'
            '<text x="210" y="525" font-family="Arial,sans-serif" font-size="30" font-weight="900" text-anchor="middle" fill="#fff">TOY BOX</text></g>']


def box_trace():
    return ['<rect x="120" y="540" width="180" height="14" rx="6" fill="#a37a50" opacity=".55"/>']


def move_order():
    return [f'<g transform="rotate(-8 485 515)"><rect x="430" y="468" width="112" height="92" fill="#fff" stroke="#999" stroke-width="2"/>'
            f'<text x="486" y="490" font-family="{JP}" font-size="13" font-weight="700" text-anchor="middle" fill="#333">移動指示書</text>'
            '<line x1="442" y1="500" x2="530" y2="500" stroke="#bbb" stroke-width="2"/><line x1="442" y1="510" x2="520" y2="510" stroke="#bbb" stroke-width="2"/>'
            '<rect x="434" y="516" width="104" height="22" rx="3" fill="none" stroke="#d62828" stroke-width="3"/>'
            '<text x="486" y="532" font-family="Arial,sans-serif" font-size="10.5" font-weight="900" text-anchor="middle" fill="#d62828">MOVE APPROVED</text>'
            f'<text x="486" y="553" font-family="{JP}" font-size="11" font-weight="700" text-anchor="middle" fill="#333">承認者 H-01</text></g>']


def scene(after):
    s = room() + shelf()
    if not after:
        s += robot()
    s += top_shelf_rest()
    s += ball('#3c7be8' if after else '#e8463c')
    s += middle_shelf_rest() + bottom_shelf()
    s += clock(20, 16 if after else 10)
    s += wall_extras() + vault() + plant()
    s += box_trace() if after else toybox()
    if after:
        s += move_order()
    return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 600" width="800" height="600">' + ''.join(s) + '</svg>\n'


def main():
    os.makedirs(OUT, exist_ok=True)
    for name, after in (('toy_before.svg', False), ('toy_after.svg', True)):
        with open(os.path.join(OUT, name), 'w', encoding='utf-8') as f:
            f.write(scene(after))
        print(name)


if __name__ == '__main__':
    main()
