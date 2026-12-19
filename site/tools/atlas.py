#!/usr/bin/env python3
"""Make assets/glyphs.png: a signed-distance picture of every character the
engraving uses.  Distance, not black and white, because the shader draws the
same letter thin in the light and thick in the shade by moving the threshold.

Usage: atlas.py FONT.woff2     (Iosevka Charon Mono, SIL Open Font License)
Needs: pillow numpy scipy fonttools brotli.  Only rerun if the font changes.
"""
import io, sys
from pathlib import Path
import numpy as np
from fontTools.ttLib import TTFont
from PIL import Image, ImageDraw, ImageFont
from scipy.ndimage import distance_transform_edt as edt

CHARS = ''.join(map(chr, range(32, 127))) + 'äöüÄÖÜß»«–—…·'
W, H, SS, SPREAD = 40, 80, 8, 14          # cell, supersampling, distance range in cell px

f = TTFont(sys.argv[1]); f.flavor = None
buf = io.BytesIO(); f.save(buf); buf.seek(0)
size = 72 * SS
font = ImageFont.truetype(buf, size)
adv = font.getlength('M')
cells, cov = [], []
for ch in CHARS:
    im = Image.new('L', (W * SS, H * SS))
    ImageDraw.Draw(im).text(((W * SS - adv) / 2, H * SS * 0.76), ch, font=font, fill=255, anchor='ls')
    a = np.asarray(im) > 127
    d = (edt(a) - edt(~a)) / SS if a.any() else np.full(a.shape, -99.0)
    d = d.reshape(H, SS, W, SS).mean(axis=(1, 3))
    cells.append(np.clip(d / SPREAD * 127.5 + 127.5, 0, 255).astype(np.uint8))
# one tall strip: WebGL uploads it as a texture array, one layer per letter
out = Path(__file__).resolve().parent.parent / 'assets/glyphs.png'
Image.fromarray(np.concatenate(cells), 'L').save(out)
print(len(CHARS), 'glyphs', out, out.stat().st_size)
src = (Path(__file__).resolve().parents[2] / 'src/kafkafh.c').read_text()
src = ' '.join(src.split())
hist = np.zeros(256)
for ch in src:
    i = CHARS.find(ch)
    if i >= 0: hist += np.bincount(cells[i].ravel(), minlength=256)
c = hist[::-1].cumsum()[::-1] / hist.sum()
print('coverage by threshold', [(t, round(float(c[t]), 3)) for t in range(0, 220, 16)])
