"""Compares original PDFs with the converted files rendered back to PDF by Word/PowerPoint.
python score.py <original pdf dir> <rendered pdf dir> <shots dir>
Prints per file: pages (original/converted), words kept %, look-alike % (ink overlap + SSIM), and writes side-by-side PNGs."""
import re, sys
from collections import Counter
from pathlib import Path
import numpy as np
import pypdfium2 as pdfium
from PIL import Image, ImageDraw
from skimage.metrics import structural_similarity as ssim
from scipy.ndimage import uniform_filter

sys.stdout.reconfigure(encoding='utf-8')
orig, conv, shots = map(Path, sys.argv[1:4])
shots.mkdir(parents=True, exist_ok=True)


def pages(path, scale=1.0):
    d = pdfium.PdfDocument(str(path))
    imgs, text = [], []
    for p in d:
        imgs.append(p.render(scale=scale).to_pil().convert('RGB'))
        text.append(p.get_textpage().get_text_bounded())
    d.close()
    return imgs, ' '.join(text)


def words(s):
    return Counter(re.findall(r'\w+', s.lower()))


def look(a, b):
    """SSIM of blurred grey pages: forgiving of a pixel or two, not of moved blocks."""
    size = (306, 396)
    x, y = (np.asarray(i.convert('L').resize(size, Image.LANCZOS), float) for i in (a, b))
    x, y = uniform_filter(x, 3), uniform_filter(y, 3)
    return ssim(x, y, data_range=255)


print(f'{"file":28} pages   words  look')
for f in sorted(orig.glob('*.pdf')):
    g = conv / f.name
    if not g.exists():
        print(f'{f.stem:28} MISSING')
        continue
    a, ta = pages(f)
    b, tb = pages(g)
    wa, wb = words(ta), words(tb)
    kept = sum((wa & wb).values()) / max(1, sum(wa.values()))
    looks = [look(a[i], b[i]) if i < len(b) else 0 for i in range(len(a))]
    print(f'{f.stem:28} {len(a)}/{len(b):<4} {kept:6.1%} {np.mean(looks):6.1%}')
    rows = max(len(a), len(b))
    w, h = a[0].size
    sheet = Image.new('RGB', (w * 2 + 30, rows * (h + 24)), (120, 120, 120))
    d = ImageDraw.Draw(sheet)
    for i in range(rows):
        y = i * (h + 24)
        d.text((4, y + 4), f'ORIGINAL p{i + 1}', fill=(255, 255, 0))
        d.text((w + 34, y + 4), f'CONVERTED p{i + 1}', fill=(255, 255, 0))
        for x, lst in ((0, a), (w + 30, b)):
            if i < len(lst):
                sheet.paste(lst[i].resize((w, h)), (x, y + 24))
    sheet.save(shots / f'{f.stem}.png')
