"""Makes crates/ihp-core/src/cad/skeleton_r2000.dxf a pure AutoCAD 2000 (AC1015) file.

The skeleton came from ezdxf saving the DraftBridge r2000_clean.dxf template, which added objects that only
exist from AutoCAD 2004/2007 on (MATERIAL, MLEADERSTYLE, VISUALSTYLE, TABLESTYLE, SCALE dictionaries, their
CLASSES) and ezdxf's own EZDXF_META dictionary. A real R2000 drawing has none of them, LibreDWG warns about
them, and they are what an R2000 DWG reader is most likely to choke on. This drops them, idempotently.

Usage: python scripts/cad/make_skeleton.py   (then re-run the converter tests)
"""
import os, sys

PATH = os.path.join(os.path.dirname(__file__), '..', '..', 'crates', 'ihp-core', 'src', 'cad', 'skeleton_r2000.dxf')
DROP_DICTS = {'ACAD_COLOR', 'ACAD_MATERIAL', 'ACAD_MLEADERSTYLE', 'ACAD_SCALELIST', 'ACAD_TABLESTYLE', 'ACAD_VISUALSTYLE', 'EZDXF_META'}
KEEP_CLASSES = {'ACDBDICTIONARYWDFLT', 'ACDBPLACEHOLDER', 'LAYOUT'}

lines = open(PATH, encoding='cp1252', newline='').read().split('\r\n')
trail = lines[-1] == ''
if trail:
    lines.pop()
pairs = [(lines[i], lines[i + 1]) for i in range(0, len(lines), 2)]

# Records: a "0" group and the groups up to the next "0".
recs, cur = [], []
for p in pairs:
    if p[0].strip() == '0' and cur:
        recs.append(cur)
        cur = []
    cur.append(p)
recs.append(cur)

def val(rec, code):
    return [v for c, v in rec if c.strip() == code]

# Handles owned by the dropped root-dictionary entries, then everything they own, transitively.
root = next(r for r in recs if r[0][1] == 'DICTIONARY' and val(r, '5') == ['C'])
drop = set()
pr = root[1:]
for i, (c, v) in enumerate(pr):
    if c.strip() == '3' and v in DROP_DICTS:
        drop.add(pr[i + 1][1].strip())
changed = True
while changed:
    changed = False
    for r in recs:
        h = val(r, '5')
        owners = [v.strip() for v in val(r, '330')]
        if h and h[0] not in drop and any(o in drop for o in owners):
            drop.add(h[0])
            changed = True

out, section = [], None
for r in recs:
    kind = r[0][1]
    if kind == 'SECTION':
        section = val(r, '2')[0]
    if section == 'CLASSES' and kind == 'CLASS' and val(r, '1')[0] not in KEEP_CLASSES:
        continue
    if section == 'OBJECTS' and val(r, '5') and val(r, '5')[0] in drop:
        continue
    if r is root:  # drop the 3/350 pairs of removed entries
        body, i = [r[0]], 1
        while i < len(r):
            c, v = r[i]
            if c.strip() == '3' and v in DROP_DICTS:
                i += 2
                continue
            body.append(r[i])
            i += 1
        r = body
    out.extend(r)

text = '\r\n'.join(x for p in out for x in p) + ('\r\n' if trail else '')
open(PATH, 'w', encoding='cp1252', newline='').write(text)
print(f'dropped handles: {sorted(drop)}; classes kept: {sorted(KEEP_CLASSES)}; {len(lines)} -> {len(out) * 2} lines')
