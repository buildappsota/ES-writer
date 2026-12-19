#!/usr/bin/env python3
"""Builds assets/hair_atlas.png (hair-card alpha atlas) from the CC0 pack "Hair Alphas For Days" by OwlishMedia.

Source (CC0): https://opengameart.org/content/hair-alphas-for-days  ->  OwlishMedia_HairGalore.zip
Usage:  python3 -I tools/make_hair_atlas.py <dir with the extracted hairNN.png files> assets/hair_atlas.png

Each chosen alpha is cropped to its content, stretched to one atlas cell (root at the top, tip at the bottom) and the
alpha is stored as an 8-bit greyscale image; the renderer reads it from the red channel.
"""
import sys, os
import numpy as np
from PIL import Image

CELL_W, CELL_H, COLS, ROWS = 320, 640, 4, 2
# transparent border inside every cell, so mip-mapping / filtering never bleeds a neighbouring cell into a card.
# Keep in sync with ATLAS in js/hairRender.js (padU = PAD_X / CELL_W, padV = PAD_Y / CELL_H)
PAD_X, PAD_Y = 8, 6

# cell index -> source number in the pack.  Keep in sync with CARD_KINDS in js/hairStyles.js
PICKS = [
    3,   # 0 straight sheet, fine parallel strands
    4,   # 1 straight sheet, clumped
    7,   # 2 fuzzy sheet with flyaways
    1,   # 3 wavy sheet
    35,  # 4 straight lock, tapered
    38,  # 5 slightly curved lock
    33,  # 6 wavy lock
    36,  # 7 curly lock
]


def load_alpha(path):
    a = np.asarray(Image.open(path).convert('RGBA'), dtype=np.float32)[..., 3] / 255.0
    ys, xs = np.where(a > 0.03)
    y0, y1, x0, x1 = ys.min(), ys.max() + 1, xs.min(), xs.max() + 1
    padx = max(2, int((x1 - x0) * 0.02))
    x0, x1 = max(0, x0 - padx), min(a.shape[1], x1 + padx)
    crop = a[y0:y1, x0:x1]
    # box-filter down to the cell (keeps the average strand density); then lift so fine strands stay visible
    img = Image.fromarray((crop * 255).astype(np.uint8), 'L').resize((CELL_W - 2 * PAD_X, CELL_H - 2 * PAD_Y), Image.BOX)
    v = np.asarray(img, dtype=np.float32) / 255.0
    v = np.clip(v * 2.4, 0, 1) ** 0.85
    return v


def main(src, out):
    atlas = np.zeros((ROWS * CELL_H, COLS * CELL_W), np.float32)
    for i, n in enumerate(PICKS):
        v = load_alpha(os.path.join(src, f'hair{n:02d}.png'))
        r, c = divmod(i, COLS)
        y0, x0 = r * CELL_H + PAD_Y, c * CELL_W + PAD_X
        atlas[y0:y0 + v.shape[0], x0:x0 + v.shape[1]] = v
        print(f'cell {i}: hair{n:02d}.png  mean alpha {v.mean():.3f}')
    os.makedirs(os.path.dirname(out) or '.', exist_ok=True)
    Image.fromarray((atlas * 255 + 0.5).astype(np.uint8), 'L').save(out, optimize=True)
    print('wrote', out, os.path.getsize(out), 'bytes')


if __name__ == '__main__':
    main(sys.argv[1], sys.argv[2])
