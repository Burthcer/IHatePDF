"""Independent check of every .dwg under a folder (each next to the .dxf it was made from):

  1. ezdxf audit of our DXF: 0 errors, R2000 (AC1015), no post-R2000 objects.
  2. LibreDWG dwgread: no ERROR lines.
  3. libdxfrw (LibreCAD's DWG reader, a different code base from LibreDWG) reads the DWG back to DXF;
     entity counts per type, layers, texts and the bounding box must match our DXF.

Usage: <python with ezdxf> validate_dwg.py <folder> <libredwg dir> <dxfrw-dwg2dxf.exe>
Exit code 0 only when every file passes.
"""
import collections, glob, math, os, shutil, subprocess, sys, tempfile
sys.stdout.reconfigure(encoding='utf-8')
import ezdxf
import ezdxf.recover

root, libredwg, dxfrw = sys.argv[1], sys.argv[2], sys.argv[3]
NEW_OBJECTS = {'MATERIAL', 'MLEADERSTYLE', 'VISUALSTYLE', 'TABLESTYLE', 'SCALE', 'SUN'}


def summary(path, tolerant=False):
    # libdxfrw's own DXF writer garbles one header name ($TDUSRTIMER -> "0000004AMER"; its source writes the
    # right name, drw_header.cpp:878), so its read-back file is given that one name back before parsing.
    if tolerant:
        lines = open(path, encoding='cp1252', errors='replace').read().splitlines()
        for i in range(0, len(lines) - 1, 2):  # (group code, value) pairs
            if lines[i].strip() == '9' and not lines[i + 1].startswith('$'):
                lines[i + 1] = '$TDUSRTIMER'
        path = path + '.fixed.dxf'
        open(path, 'w', encoding='cp1252', errors='replace').write('\n'.join(lines) + '\n')
    doc = ezdxf.readfile(path)
    counts, layers, texts = collections.Counter(), set(), []
    x0 = y0 = math.inf
    x1 = y1 = -math.inf

    def grow(x, y):
        nonlocal x0, y0, x1, y1
        x0, y0, x1, y1 = min(x0, x), min(y0, y), max(x1, x), max(y1, y)

    for e in doc.modelspace():
        t = e.dxftype()
        counts[t] += 1
        layers.add(e.dxf.layer)
        if t == 'LINE':
            grow(e.dxf.start.x, e.dxf.start.y)
            grow(e.dxf.end.x, e.dxf.end.y)
        elif t == 'LWPOLYLINE':
            for p in e.get_points('xy'):
                grow(*p)
        elif t in ('CIRCLE', 'ARC'):
            c, r = e.dxf.center, e.dxf.radius
            grow(c.x - r, c.y - r)
            grow(c.x + r, c.y + r)
        elif t == 'SOLID':
            for v in (e.dxf.vtx0, e.dxf.vtx1, e.dxf.vtx2):
                grow(v.x, v.y)
        elif t == 'TEXT':
            texts.append(e.dxf.text)
            grow(e.dxf.insert.x, e.dxf.insert.y)
    return doc, dict(counts), layers, sorted(texts), (x0, y0, x1, y1)


fails = 0
rows = []
for dwg in sorted(glob.glob(os.path.join(root, '**', '*.dwg'), recursive=True)):
    dxf = dwg[:-4] + '.dxf'
    name = os.path.relpath(dwg, root)
    problems = []
    if not os.path.exists(dxf):
        rows.append((name, 'SKIP (no .dxf next to it)'))
        continue
    head = open(dwg, 'rb').read(6)
    if head != b'AC1015':
        problems.append(f'header {head!r}')
    # 1. our DXF
    src_doc, src_counts, src_layers, src_texts, src_box = summary(dxf)
    aud = src_doc.audit()
    if aud.errors:
        problems.append(f'ezdxf audit {len(aud.errors)} error(s): {aud.errors[0].message}')
    raw = open(dxf, 'rb').read()
    bad = [o for o in NEW_OBJECTS if b'  0\r\n' + o.encode() + b'\r\n' in raw]  # object records, not text
    if bad:
        problems.append(f'post-R2000 objects in DXF: {bad}')
    if sum(src_counts.values()) == 0:
        problems.append('empty drawing')
    with tempfile.TemporaryDirectory() as tmp:
        # The Windows command-line readers cannot open non-ASCII paths; the app uses an ASCII scratch folder too.
        plain = os.path.join(tmp, 'in.dwg')
        shutil.copyfile(dwg, plain)
        # 2. LibreDWG reader
        r = subprocess.run([os.path.join(libredwg, 'dwgread.exe'), '-v1', plain], capture_output=True, text=True, errors='replace')
        errs = [l for l in r.stderr.splitlines() if 'ERROR' in l]
        if r.returncode != 0 or errs:
            problems.append(f'dwgread rc={r.returncode} {errs[:1]}')
        # 3. libdxfrw reader
        out = os.path.join(tmp, 'back.dxf')
        r = subprocess.run([dxfrw, plain, '-o', out, '-y'], capture_output=True, text=True, errors='replace')
        if not os.path.exists(out) or os.path.getsize(out) == 0:
            problems.append(f'libdxfrw could not read it (rc={r.returncode}) {r.stderr.strip()[:120]}')
        else:
            _, c2, l2, t2, b2 = summary(out, tolerant=True)
            if c2 != src_counts:
                problems.append(f'libdxfrw entities {c2} != ours {src_counts}')
            if l2 != src_layers:
                problems.append(f'libdxfrw layers differ: {sorted(l2 ^ src_layers)}')
            if t2 != src_texts:
                problems.append(f'libdxfrw texts differ ({len(t2)} vs {len(src_texts)})')
            size = max(src_box[2] - src_box[0], src_box[3] - src_box[1], 1e-9)
            if any(abs(a - b) > 1e-6 * size + 1e-6 for a, b in zip(b2, src_box)):
                problems.append(f'bbox {tuple(round(v, 4) for v in b2)} != {tuple(round(v, 4) for v in src_box)}')
    n = sum(src_counts.values())
    box = f'{src_box[2] - src_box[0]:.2f} x {src_box[3] - src_box[1]:.2f}'
    rows.append((name, ('PASS' if not problems else 'FAIL  ' + '; '.join(problems)) + f'   [{n} entities, extents {box}, {src_doc.header.get("$INSUNITS")} insunits]'))
    fails += bool(problems)

for name, res in rows:
    print(f'{name}: {res}')
print(f'\n{len(rows) - fails}/{len(rows)} passed (ezdxf audit + LibreDWG dwgread + libdxfrw read-back)')
sys.exit(1 if fails else 0)
