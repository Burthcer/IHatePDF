"""Compares the Rust PDF-to-CAD DXFs with the reference DraftBridge DXFs (ezdxf summary per page).
Usage: <python with ezdxf> compare_ref.py <test-fixtures/cad> [rust|phone]"""
import sys, glob, os, math, collections, ezdxf

def summ(p):
    d = ezdxf.readfile(p); msp = d.modelspace(); aud = d.audit()
    c = collections.Counter(); L = 0.0; texts = []; layers = set(); cols = set(); geo = []
    for e in msp:
        t = e.dxftype(); c[t] += 1; layers.add(e.dxf.layer); cols.add(e.dxf.color)
        if t == 'LINE':
            L += e.dxf.start.distance(e.dxf.end); geo.append(('L', round(e.dxf.start.x, 2), round(e.dxf.start.y, 2)))
        elif t == 'LWPOLYLINE':
            pts = list(e.get_points('xy'))
            L += sum(math.dist(pts[i], pts[i+1]) for i in range(len(pts)-1)) + (math.dist(pts[0], pts[-1]) if e.closed else 0)
        elif t == 'CIRCLE': L += 2*math.pi*e.dxf.radius
        elif t == 'ARC': L += math.radians((e.dxf.end_angle-e.dxf.start_angle) % 360 or 360)*e.dxf.radius
        elif t == 'TEXT': texts.append((e.dxf.text, round(e.dxf.insert.x, 1), round(e.dxf.insert.y, 1), round(e.dxf.height, 2), round(e.dxf.rotation, 1), round(e.dxf.get('width', 1), 2)))
    return dict(counts=dict(sorted(c.items())), length=round(L, 2), texts=sorted(texts), layers=sorted(layers), colors=sorted(cols),
                insunits=d.header.get('$INSUNITS'), audit=len(aud.errors), layer_tab=sorted(l.dxf.name for l in d.layers))

root = sys.argv[1]; bad = 0
for ref in sorted(glob.glob(os.path.join(root, 'ref', '*', '*.dxf'))):
    name = os.path.basename(ref); case = os.path.basename(os.path.dirname(ref))
    mine = os.path.join(root, sys.argv[2] if len(sys.argv) > 2 else 'rust', case, name)
    if not os.path.exists(mine): print('MISSING', case, name); bad += 1; continue
    a, b = summ(ref), summ(mine)
    same = [k for k in a if a[k] == b[k]]; diff = [k for k in a if a[k] != b[k]]
    print(f'{case}/{name}: {"SAME" if not diff else "DIFF " + ",".join(diff)}  ents={sum(a["counts"].values())}/{sum(b["counts"].values())} len={a["length"]}/{b["length"]} audit={b["audit"]}')
    for k in diff:
        if k == 'texts':
            ra, rb = set(a[k]), set(b[k])
            for t in sorted(ra - rb)[:6]: print('   ref only :', t)
            for t in sorted(rb - ra)[:6]: print('   rust only:', t)
        else: print(f'   {k}: ref={a[k]}\n   {" "*len(k)}  rust={b[k]}')
    bad += bool(diff)
print('pages differing:', bad)
