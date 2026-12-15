#!/usr/bin/env python3
"""Generate RoProximity toolbar icons (16/32/48/128 px) with Pillow.

Motif: your account (purple node) connected through one friend (grey node) to a
verified account (blue seal with a check) on a dark rounded tile.
Usage: python3 scripts/generate-icons.py
"""
import math
import os
from PIL import Image, ImageDraw

S = 1024
OUT = os.path.join(os.path.dirname(__file__), '..', 'assets', 'icons')


def lerp(a, b, t):
    return tuple(int(a[i] + (b[i] - a[i]) * t) for i in range(len(a)))


def seal(cx, cy, r_out, r_in, points=12):
    pts = []
    for i in range(points * 2):
        r = r_out if i % 2 == 0 else r_in
        a = -math.pi / 2 + i * math.pi / points
        pts.append((cx + r * math.cos(a), cy + r * math.sin(a)))
    return pts


def draw():
    img = Image.new('RGBA', (S, S), (0, 0, 0, 0))
    # Background gradient tile.
    bg = Image.new('RGBA', (S, S))
    px = bg.load()
    top, bottom = (21, 26, 37), (9, 11, 16)
    for y in range(S):
        c = lerp(top, bottom, y / S)
        for x in range(S):
            px[x, y] = (*c, 255)
    mask = Image.new('L', (S, S), 0)
    ImageDraw.Draw(mask).rounded_rectangle((0, 0, S - 1, S - 1), radius=230, fill=255)
    img.paste(bg, (0, 0), mask)

    d = ImageDraw.Draw(img)
    d.rounded_rectangle((6, 6, S - 7, S - 7), radius=226, outline=(37, 45, 59, 255), width=12)

    me = (290, 720)
    mid = (430, 400)
    ver = (720, 330)
    # Edges with a purple→blue gradient feel.
    d.line([me, mid], fill=(128, 92, 255, 255), width=56)
    d.line([mid, ver], fill=(57, 132, 255, 255), width=56)
    # Nodes.
    d.ellipse((me[0] - 120, me[1] - 120, me[0] + 120, me[1] + 120), fill=(128, 92, 255, 255))
    d.ellipse((mid[0] - 78, mid[1] - 78, mid[0] + 78, mid[1] + 78), fill=(147, 157, 172, 255))
    d.polygon(seal(ver[0], ver[1], 200, 172), fill=(0, 162, 255, 255))
    # Check mark.
    d.line([(ver[0] - 82, ver[1] + 6), (ver[0] - 22, ver[1] + 66), (ver[0] + 92, ver[1] - 60)], fill=(255, 255, 255, 255), width=50, joint='curve')
    for p in [(ver[0] - 82, ver[1] + 6), (ver[0] + 92, ver[1] - 60)]:
        d.ellipse((p[0] - 25, p[1] - 25, p[0] + 25, p[1] + 25), fill=(255, 255, 255, 255))
    return img


def main():
    os.makedirs(OUT, exist_ok=True)
    big = draw()
    for size in (16, 32, 48, 128):
        big.resize((size, size), Image.LANCZOS).save(os.path.join(OUT, f'icon{size}.png'), optimize=True)
    print('Icons written to', os.path.normpath(OUT))


if __name__ == '__main__':
    main()
