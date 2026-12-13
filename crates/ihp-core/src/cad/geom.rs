//! Geometry and colour helpers, ported 1:1 from the reference DraftBridge `converter.py`.

pub type Pt = (f64, f64);

pub const PT_TO_MM: f64 = 25.4 / 72.0;

const VALID_LW: [i32; 24] = [0, 5, 9, 13, 15, 18, 20, 25, 30, 35, 40, 50, 53, 60, 70, 80, 90, 100, 106, 120, 140, 158, 200, 211];

/// AutoCAD Color Index palette (ezdxf DXF_DEFAULT_COLORS), index 0..255 -> 0xRRGGBB.
pub const ACI: [u32; 256] = [
    0, 16711680, 16776960, 65280, 65535, 255, 16711935, 16777215, 8421504, 12632256, 16711680, 16744319, 10813440,
    10834514, 8323072, 8339263, 4980736, 4990502, 2490368, 2495251, 16727808, 16752511, 10823936, 10839890, 8331008,
    8343359, 4985600, 4992806, 2492672, 2496275, 16744192, 16760703, 10834432, 10845266, 8339200, 8347455, 4990464,
    4995366, 2495232, 2497555, 16760576, 16768895, 10845184, 10850642, 8347392, 8351551, 4995328, 4997670, 2497536,
    2498835, 16776960, 16777087, 10855680, 10855762, 8355584, 8355647, 5000192, 5000230, 2500096, 2500115, 12582656,
    14679935, 8168704, 9545042, 6258432, 7307071, 3755008, 4344870, 1844736, 2172435, 8388352, 12582783, 5416192,
    8168786, 4161280, 6258495, 2509824, 3755046, 1254912, 1844755, 4194048, 10485631, 2729216, 6792530, 2064128,
    5209919, 1264640, 3099686, 599552, 1517075, 65280, 8388479, 42240, 5416274, 32512, 4161343, 19456, 2509862, 9728,
    1254931, 65343, 8388511, 42281, 5416295, 32543, 4161359, 19475, 2509871, 9737, 1267735, 65407, 8388543, 42322,
    5416316, 32575, 4161375, 19494, 2509881, 9747, 1267740, 65471, 8388575, 42364, 5416337, 32607, 4161391, 19513,
    2509890, 9756, 1267800, 65535, 8388607, 42405, 5416357, 32639, 4161407, 19532, 2509900, 9766, 1267800, 49151,
    8380415, 31909, 5411237, 24447, 4157311, 14668, 2507390, 7206, 1267800, 32767, 8372223, 21157, 5405861, 16255,
    4153215, 9804, 2505086, 4902, 1252440, 16383, 8364031, 10661, 5400485, 8063, 4149119, 4940, 2502526, 2342, 1251160,
    255, 8355839, 165, 5395109, 127, 4145023, 76, 2500222, 38, 1250136, 4129023, 10452991, 2687141, 6771365, 2031743,
    5193599, 1245260, 3090046, 589862, 1512280, 8323327, 12550143, 5374117, 8147621, 4128895, 6242175, 2490444,
    3745406, 1245222, 1839960, 12517631, 14647295, 8126629, 9523877, 6226047, 7290751, 3735628, 4335180, 1835046,
    5772120, 16711935, 16744447, 10813605, 10834597, 8323199, 8339327, 4980812, 4990540, 2490406, 5772120, 16711871,
    16744415, 10813564, 10834577, 8323167, 8339311, 4980793, 4990530, 2490396, 5772120, 16711807, 16744383, 10813522,
    10834556, 8323135, 8339295, 4980774, 4990521, 2490387, 5772060, 16711743, 16744351, 10813481, 10834535, 8323103,
    8339279, 4980755, 4990511, 2490377, 5772055, 0, 6645093, 6710886, 10066329, 13421772, 16777215,
];

const NAMED: [(&str, (i32, i32, i32)); 20] = [
    ("BLACK", (0, 0, 0)),
    ("WHITE", (255, 255, 255)),
    ("RED", (255, 0, 0)),
    ("DARK_RED", (150, 30, 30)),
    ("BROWN", (165, 85, 45)),
    ("ORANGE", (255, 128, 0)),
    ("YELLOW", (245, 230, 30)),
    ("GOLD", (215, 185, 85)),
    ("GREEN", (0, 220, 0)),
    ("DARK_GREEN", (20, 110, 55)),
    ("TEAL", (0, 140, 140)),
    ("CYAN", (0, 240, 240)),
    ("BLUE", (0, 0, 255)),
    ("NAVY", (20, 40, 140)),
    ("PURPLE", (145, 45, 145)),
    ("MAGENTA", (255, 0, 255)),
    ("PINK", (235, 120, 175)),
    ("LIGHT_GRAY", (210, 210, 210)),
    ("GRAY", (145, 145, 145)),
    ("DARK_GRAY", (80, 80, 80)),
];

pub type Rgb = (u8, u8, u8);

fn wdist(r: i32, g: i32, b: i32, c: (i32, i32, i32)) -> i64 {
    let (dr, dg, db) = ((r - c.0) as i64, (g - c.1) as i64, (b - c.2) as i64);
    2 * dr * dr + 4 * dg * dg + 3 * db * db
}

/// Black/near-black and white map to ACI 7 (visible on AutoCAD's dark model space, plots black).
pub fn rgb_to_aci(rgb: Rgb) -> i32 {
    let (r, g, b) = (rgb.0 as i32, rgb.1 as i32, rgb.2 as i32);
    if (r <= 28 && g <= 28 && b <= 28) || (r >= 245 && g >= 245 && b >= 245) {
        return 7;
    }
    let mut best = (7, i64::MAX);
    for (i, v) in ACI.iter().enumerate().skip(1) {
        let d = wdist(r, g, b, ((v >> 16) as i32 & 255, (v >> 8) as i32 & 255, *v as i32 & 255));
        if d < best.1 {
            best = (i as i32, d);
        }
    }
    best.0
}

pub fn readable_color_name(rgb: Rgb) -> &'static str {
    let (r, g, b) = (rgb.0 as i32, rgb.1 as i32, rgb.2 as i32);
    if r <= 28 && g <= 28 && b <= 28 {
        return "BLACK";
    }
    let mut best = ("GRAY", i64::MAX);
    for (n, c) in NAMED {
        let d = wdist(r, g, b, c);
        if d < best.1 {
            best = (n, d);
        }
    }
    best.0
}

pub fn aci_hex(aci: i32, dark_bg: bool) -> String {
    if aci == 7 || aci <= 0 || aci > 255 {
        return if dark_bg { "#F8FAFC".into() } else { "#0F172A".into() };
    }
    format!("#{:06X}", ACI[aci as usize])
}

pub fn sanitize_layer_name(name: &str) -> String {
    let mut out = String::new();
    let mut bad = false;
    for ch in name.trim().chars() {
        if "<>\\/\":;?*|=`\r\n\t".contains(ch) {
            if !bad {
                out.push('_');
            }
            bad = true;
        } else {
            out.push(ch);
            bad = false;
        }
    }
    let collapsed = out.split_whitespace().collect::<Vec<_>>().join(" ");
    if collapsed.is_empty() {
        return "0".into();
    }
    collapsed.chars().take(120).collect()
}

/// Nearest valid DXF lineweight (1/100 mm); -1 = ByLayer for hairlines.
pub fn lineweight(width_mm: f64) -> i32 {
    if width_mm <= 0.01 {
        return -1;
    }
    let v = width_mm * 100.0;
    *VALID_LW.iter().min_by(|a, b| (**a as f64 - v).abs().partial_cmp(&(**b as f64 - v).abs()).unwrap()).unwrap()
}

/// PDF dash array (user units) -> (DXF linetype, ltscale).
pub fn dash_pattern(dash: &[f64], scale_mm: f64) -> (&'static str, f64) {
    let vals: Vec<f64> = dash.iter().map(|v| v.abs() * scale_mm).collect();
    if vals.is_empty() || vals.iter().sum::<f64>() <= 1e-6 {
        return ("Continuous", 1.0);
    }
    if vals.len() >= 4 {
        return ("CENTER", (vals[..4].iter().sum::<f64>() / 2.0).max(0.05));
    }
    let on = vals[0];
    let off = if vals.len() >= 2 { vals[1] } else { vals[0] };
    if on <= 0.35 * off.max(1e-6) {
        return ("DOT", ((on + off) / 0.25).max(0.05));
    }
    ("DASHED", ((on + off) / 0.75).max(0.05))
}

pub fn bezier_pt(p0: Pt, p1: Pt, p2: Pt, p3: Pt, t: f64) -> Pt {
    let u = 1.0 - t;
    (
        u * u * u * p0.0 + 3.0 * u * u * t * p1.0 + 3.0 * u * t * t * p2.0 + t * t * t * p3.0,
        u * u * u * p0.1 + 3.0 * u * u * t * p1.1 + 3.0 * u * t * t * p2.1 + t * t * t * p3.1,
    )
}

/// Adaptive subdivision: points excluding p0, including p3.
pub fn flatten_bezier(p0: Pt, p1: Pt, p2: Pt, p3: Pt, tol: f64) -> Vec<Pt> {
    fn sub(a: Pt, b: Pt, c: Pt, d: Pt, depth: u32, tol: f64, out: &mut Vec<Pt>) {
        let (dx, dy) = (d.0 - a.0, d.1 - a.1);
        let chord2 = dx * dx + dy * dy;
        let err = if chord2 < 1e-12 {
            (b.0 - a.0).hypot(b.1 - a.1).max((c.0 - a.0).hypot(c.1 - a.1))
        } else {
            let inv = 1.0 / chord2.sqrt();
            (((b.0 - a.0) * dy - (b.1 - a.1) * dx).abs() * inv).max(((c.0 - a.0) * dy - (c.1 - a.1) * dx).abs() * inv)
        };
        if err <= tol || depth >= 6 {
            out.push(d);
            return;
        }
        let m = |p: Pt, q: Pt| ((p.0 + q.0) * 0.5, (p.1 + q.1) * 0.5);
        let (ab, bc, cd) = (m(a, b), m(b, c), m(c, d));
        let (abc, bcd) = (m(ab, bc), m(bc, cd));
        let mid = m(abc, bcd);
        sub(a, ab, abc, mid, depth + 1, tol, out);
        sub(mid, bcd, cd, d, depth + 1, tol, out);
    }
    let mut out = Vec::new();
    sub(p0, p1, p2, p3, 0, tol, &mut out);
    out
}

fn circle_3pts(a: Pt, b: Pt, c: Pt) -> Option<(f64, f64, f64)> {
    let d = 2.0 * (a.0 * (b.1 - c.1) + b.0 * (c.1 - a.1) + c.0 * (a.1 - b.1));
    if d.abs() < 1e-10 {
        return None;
    }
    let (a2, b2, c2) = (a.0 * a.0 + a.1 * a.1, b.0 * b.0 + b.1 * b.1, c.0 * c.0 + c.1 * c.1);
    let ux = (a2 * (b.1 - c.1) + b2 * (c.1 - a.1) + c2 * (a.1 - b.1)) / d;
    let uy = (a2 * (c.0 - b.0) + b2 * (a.0 - c.0) + c2 * (b.0 - a.0)) / d;
    let r = (a.0 - ux).hypot(a.1 - uy);
    if !(1e-6..=1e8).contains(&r) {
        return None;
    }
    Some((ux, uy, r))
}

pub enum Fit {
    Circle { c: Pt, r: f64 },
    Arc { c: Pt, r: f64, start: f64, end: f64 },
}

/// Detects a pure-Bezier subpath that is an exact circle or arc.
pub fn fit_circle_or_arc(bz: &[(Pt, Pt, Pt, Pt)], closed: bool) -> Option<Fit> {
    if bz.is_empty() || bz.len() > 8 {
        return None;
    }
    let mut s = vec![bz[0].0];
    for &(p0, p1, p2, p3) in bz {
        for k in [0.25, 0.5, 0.75, 1.0] {
            s.push(bezier_pt(p0, p1, p2, p3, k));
        }
    }
    if s.len() < 5 {
        return None;
    }
    let (cx, cy, r) = circle_3pts(s[0], s[s.len() / 3], s[(2 * s.len()) / 3])?;
    let max_err = s.iter().map(|p| ((p.0 - cx).hypot(p.1 - cy) - r).abs()).fold(0.0, f64::max);
    if max_err > (r * 0.005).max(0.02) {
        return None;
    }
    let ang: Vec<f64> = s.iter().map(|p| (p.1 - cy).atan2(p.0 - cx)).collect();
    let pi = std::f64::consts::PI;
    let mut sweep = 0.0;
    for w in ang.windows(2) {
        let mut da = w[1] - w[0];
        while da > pi {
            da -= 2.0 * pi;
        }
        while da < -pi {
            da += 2.0 * pi;
        }
        sweep += da;
    }
    let first = s[0];
    let last = s[s.len() - 1];
    let geo_closed = closed || (first.0 - last.0).hypot(first.1 - last.1) < (r * 0.01).max(0.05);
    if geo_closed && (sweep.abs() - 2.0 * pi).abs() < 0.15 {
        return Some(Fit::Circle { c: (cx, cy), r });
    }
    if !geo_closed && 0.05 < sweep.abs() && sweep.abs() < 2.0 * pi - 0.02 {
        let mut a0 = py_mod(ang[0].to_degrees(), 360.0);
        let mut a1 = py_mod(ang[ang.len() - 1].to_degrees(), 360.0);
        if sweep < 0.0 {
            std::mem::swap(&mut a0, &mut a1);
        }
        return Some(Fit::Arc { c: (cx, cy), r, start: a0, end: a1 });
    }
    None
}

/// Python's `%` (result has the sign of the divisor).
pub fn py_mod(a: f64, b: f64) -> f64 {
    let r = a % b;
    if r != 0.0 && (r < 0.0) != (b < 0.0) {
        r + b
    } else {
        r
    }
}

pub type BBox = (f64, f64, f64, f64);

/// Cohen-Sutherland clip of a segment against an axis-aligned box.
pub fn clip_segment(p0: Pt, p1: Pt, b: BBox) -> Option<(Pt, Pt)> {
    let (xmin, ymin, xmax, ymax) = b;
    let code = |x: f64, y: f64| {
        let mut c = 0;
        if x < xmin {
            c |= 1;
        } else if x > xmax {
            c |= 2;
        }
        if y < ymin {
            c |= 4;
        } else if y > ymax {
            c |= 8;
        }
        c
    };
    let (mut x0, mut y0, mut x1, mut y1) = (p0.0, p0.1, p1.0, p1.1);
    let (mut c0, mut c1) = (code(x0, y0), code(x1, y1));
    for _ in 0..12 {
        if c0 | c1 == 0 {
            return Some(((x0, y0), (x1, y1)));
        }
        if c0 & c1 != 0 {
            return None;
        }
        let cout = if c0 != 0 { c0 } else { c1 };
        let (dx, dy) = (x1 - x0, y1 - y0);
        let (x, y);
        if cout & 8 != 0 {
            x = if dy.abs() > 1e-12 { x0 + dx * (ymax - y0) / dy } else { x0 };
            y = ymax;
        } else if cout & 4 != 0 {
            x = if dy.abs() > 1e-12 { x0 + dx * (ymin - y0) / dy } else { x0 };
            y = ymin;
        } else if cout & 2 != 0 {
            y = if dx.abs() > 1e-12 { y0 + dy * (xmax - x0) / dx } else { y0 };
            x = xmax;
        } else {
            y = if dx.abs() > 1e-12 { y0 + dy * (xmin - x0) / dx } else { y0 };
            x = xmin;
        }
        if cout == c0 {
            x0 = x;
            y0 = y;
            c0 = code(x0, y0);
        } else {
            x1 = x;
            y1 = y;
            c1 = code(x1, y1);
        }
    }
    None
}

pub fn pt_in_box(p: Pt, b: BBox, pad: f64) -> bool {
    b.0 - pad <= p.0 && p.0 <= b.2 + pad && b.1 - pad <= p.1 && p.1 <= b.3 + pad
}

fn signed_area(p: &[Pt]) -> f64 {
    let n = p.len();
    (0..n).map(|i| p[i].0 * p[(i + 1) % n].1 - p[(i + 1) % n].0 * p[i].1).sum::<f64>() * 0.5
}

/// Ear-clipping triangulation of a simple polygon (fan fallback for degenerate input).
pub fn triangulate(pts: &[Pt]) -> Vec<(Pt, Pt, Pt)> {
    let mut poly: Vec<Pt> = Vec::new();
    for &p in pts {
        if poly.last().is_none_or(|l| (p.0 - l.0).hypot(p.1 - l.1) > 1e-6) {
            poly.push(p);
        }
    }
    if poly.len() >= 2 {
        let (f, l) = (poly[0], poly[poly.len() - 1]);
        if (f.0 - l.0).hypot(f.1 - l.1) <= 1e-6 {
            poly.pop();
        }
    }
    if poly.len() < 3 {
        return vec![];
    }
    if signed_area(&poly) < 0.0 {
        poly.reverse();
    }
    let sign = |p1: Pt, p2: Pt, p3: Pt| (p1.0 - p3.0) * (p2.1 - p3.1) - (p2.0 - p3.0) * (p1.1 - p3.1);
    let in_tri = |p: Pt, a: Pt, b: Pt, c: Pt| {
        let (d1, d2, d3) = (sign(p, a, b), sign(p, b, c), sign(p, c, a));
        let neg = d1 < -1e-9 || d2 < -1e-9 || d3 < -1e-9;
        let pos = d1 > 1e-9 || d2 > 1e-9 || d3 > 1e-9;
        !(neg && pos)
    };
    let mut tris = Vec::new();
    let mut guard = poly.len() * poly.len() + 10;
    while poly.len() > 3 && guard > 0 {
        guard -= 1;
        let n = poly.len();
        let mut found = false;
        for i in 0..n {
            let (ia, ic) = ((i + n - 1) % n, (i + 1) % n);
            let (a, b, c) = (poly[ia], poly[i], poly[ic]);
            if (b.0 - a.0) * (c.1 - a.1) - (b.1 - a.1) * (c.0 - a.0) <= 1e-9 {
                continue;
            }
            if (0..n).any(|j| j != ia && j != i && j != ic && in_tri(poly[j], a, b, c)) {
                continue;
            }
            tris.push((a, b, c));
            poly.remove(i);
            found = true;
            break;
        }
        if !found {
            for k in 1..poly.len() - 1 {
                tris.push((poly[0], poly[k], poly[k + 1]));
            }
            return tris;
        }
    }
    if poly.len() == 3 {
        tris.push((poly[0], poly[1], poly[2]));
    }
    tris
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn colors_and_shapes() {
        assert_eq!(rgb_to_aci((0, 0, 0)), 7);
        assert_eq!(rgb_to_aci((255, 0, 0)), 1);
        assert_eq!(rgb_to_aci((0, 0, 255)), 5);
        assert_eq!(readable_color_name((250, 5, 5)), "RED");
        assert_eq!(sanitize_layer_name("  A/B:C  "), "A_B_C");
        assert_eq!(lineweight(0.25), 25);
        assert_eq!(dash_pattern(&[3.0, 3.0], 1.0).0, "DASHED");
        // A unit circle from four standard Beziers fits as a CIRCLE.
        let k = 0.5522847498;
        let q = [
            ((1.0, 0.0), (1.0, k), (k, 1.0), (0.0, 1.0)),
            ((0.0, 1.0), (-k, 1.0), (-1.0, k), (-1.0, 0.0)),
            ((-1.0, 0.0), (-1.0, -k), (-k, -1.0), (0.0, -1.0)),
            ((0.0, -1.0), (k, -1.0), (1.0, -k), (1.0, 0.0)),
        ];
        assert!(matches!(fit_circle_or_arc(&q, true), Some(Fit::Circle { r, .. }) if (r - 1.0).abs() < 1e-3));
        assert!(matches!(fit_circle_or_arc(&q[..1], false), Some(Fit::Arc { start, end, .. }) if (py_mod(start + 180.0, 360.0) - 180.0).abs() < 0.05 && (end - 90.0).abs() < 0.05));
        assert_eq!(triangulate(&[(0.0, 0.0), (2.0, 0.0), (2.0, 2.0), (1.0, 0.5), (0.0, 2.0)]).len(), 3);
        assert_eq!(clip_segment((-1.0, 0.5), (2.0, 0.5), (0.0, 0.0, 1.0, 1.0)), Some(((0.0, 0.5), (1.0, 0.5))));
    }
}
