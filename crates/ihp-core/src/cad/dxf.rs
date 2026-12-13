//! R2000 DXF writer (byte-for-byte the layout ezdxf wrote in the verified reference, on the same
//! LibreDWG-safe skeleton) and a small DXF reader for the preview and the round-trip check.

use super::geom::Pt;
use std::collections::HashMap;
use std::fmt::Write as _;

/// ezdxf's empty R2000 document made from the DraftBridge `r2000_clean.dxf` template (handles 1F/B safe).
const SKELETON: &str = include_str!("skeleton_r2000.dxf");

/// Python `repr(float)`-style number (shortest round-trip, always with a decimal point or exponent).
pub fn num(v: f64) -> String {
    let v = if v == 0.0 { 0.0 } else { v }; // no "-0.0"
    let s = format!("{v:?}");
    s
}

pub struct Attribs<'a> {
    pub layer: &'a str,
    pub aci: i32,
    pub linetype: Option<&'a str>,
    pub lineweight: Option<i32>,
    pub ltscale: Option<f64>,
}

pub struct Writer {
    ents: String,
    next: u64,
    layers: Vec<(String, u64)>,
    known: Vec<String>, // case-insensitive table names, like ezdxf
    colors: HashMap<String, Vec<(i32, usize)>>,
    insunits: i32,
    /// Drawing extents ($EXTMIN/$EXTMAX) and the sheet ($LIMMAX), in drawing units.
    ext: Option<(f64, f64, f64, f64)>,
    limits: (f64, f64),
    /// Entities refused as degenerate (NaN, zero length/radius/area, empty text).
    pub skipped: usize,
    /// Entities written, by type.
    pub counts: Vec<(&'static str, usize)>,
}

fn ok(p: Pt) -> bool {
    p.0.is_finite() && p.1.is_finite() && p.0.abs() < 1e12 && p.1.abs() < 1e12
}

impl Writer {
    pub fn new(insunits: i32) -> Writer {
        let seed = header_value(SKELETON, "$HANDSEED").and_then(|h| u64::from_str_radix(&h, 16).ok()).unwrap_or(0x40);
        Writer {
            ents: String::new(),
            next: seed,
            layers: vec![],
            known: vec!["0".into(), "defpoints".into()],
            colors: HashMap::new(),
            insunits,
            ext: None,
            limits: (420.0, 297.0),
            skipped: 0,
            counts: vec![],
        }
    }

    /// Sheet size in drawing units, written as the drawing limits.
    pub fn set_limits(&mut self, w: f64, h: f64) {
        if w.is_finite() && h.is_finite() && w > 0.0 && h > 0.0 {
            self.limits = (w, h);
        }
    }

    fn grow(&mut self, p: Pt) {
        self.ext = Some(match self.ext {
            None => (p.0, p.1, p.0, p.1),
            Some(e) => (e.0.min(p.0), e.1.min(p.1), e.2.max(p.0), e.3.max(p.1)),
        });
    }

    fn refuse(&mut self) -> bool {
        self.skipped += 1;
        false
    }

    fn handle(&mut self) -> String {
        let h = format!("{:X}", self.next);
        self.next += 1;
        h
    }

    /// Records the colour use and creates the layer record on first use.
    pub fn ensure_layer(&mut self, name: &str, aci: i32) {
        let c = self.colors.entry(name.to_string()).or_default();
        match c.iter_mut().find(|(a, _)| *a == aci) {
            Some(e) => e.1 += 1,
            None => c.push((aci, 1)),
        }
        let low = name.to_lowercase();
        if !self.known.contains(&low) {
            self.known.push(low);
            let h = self.next;
            self.next += 1;
            self.layers.push((name.to_string(), h));
        }
    }

    fn head(&mut self, kind: &'static str, a: &Attribs) {
        match self.counts.iter_mut().find(|c| c.0 == kind) {
            Some(c) => c.1 += 1,
            None => self.counts.push((kind, 1)),
        }
        let h = self.handle();
        let _ = write!(self.ents, "  0\r\n{kind}\r\n  5\r\n{h}\r\n330\r\n1F\r\n100\r\nAcDbEntity\r\n  8\r\n{}\r\n", enc(a.layer));
        if let Some(lt) = a.linetype {
            let _ = write!(self.ents, "  6\r\n{lt}\r\n");
        }
        let _ = write!(self.ents, " 62\r\n{}\r\n", a.aci);
        if let Some(lw) = a.lineweight {
            let _ = write!(self.ents, "370\r\n{lw}\r\n");
        }
        if let Some(s) = a.ltscale {
            let _ = write!(self.ents, " 48\r\n{}\r\n", num(s));
        }
    }

    fn xy(&mut self, code: u32, p: Pt) {
        let _ = write!(self.ents, "{:>3}\r\n{}\r\n{:>3}\r\n{}\r\n{:>3}\r\n0.0\r\n", code, num(p.0), code + 10, num(p.1), code + 20);
    }

    // Every entity writer refuses degenerate input (returns false) so the DWG never carries NaN,
    // zero-length, zero-radius, zero-area or empty entities, which CAD readers treat as corrupt.
    pub fn line(&mut self, a: &Attribs, p: Pt, q: Pt) -> bool {
        if !ok(p) || !ok(q) || (q.0 - p.0).hypot(q.1 - p.1) < 1e-9 {
            return self.refuse();
        }
        self.grow(p);
        self.grow(q);
        self.head("LINE", a);
        self.ents.push_str("100\r\nAcDbLine\r\n");
        self.xy(10, p);
        self.xy(11, q);
        true
    }

    pub fn lwpolyline(&mut self, a: &Attribs, pts: &[Pt], closed: bool) -> bool {
        let mut v: Vec<Pt> = Vec::with_capacity(pts.len());
        for &p in pts {
            if !ok(p) {
                return self.refuse();
            }
            if v.last().is_none_or(|l: &Pt| (p.0 - l.0).hypot(p.1 - l.1) >= 1e-9) {
                v.push(p);
            }
        }
        if v.len() < 2 {
            return self.refuse();
        }
        if v.len() == 2 && !closed {
            return self.line(a, v[0], v[1]);
        }
        let pts = &v[..];
        pts.iter().for_each(|p| self.grow(*p));
        self.head("LWPOLYLINE", a);
        let _ = write!(self.ents, "100\r\nAcDbPolyline\r\n 90\r\n{}\r\n 70\r\n{}\r\n", pts.len(), closed as u8);
        for p in pts {
            let _ = write!(self.ents, " 10\r\n{}\r\n 20\r\n{}\r\n", num(p.0), num(p.1));
        }
        true
    }

    pub fn circle(&mut self, a: &Attribs, c: Pt, r: f64) -> bool {
        if !ok(c) || !r.is_finite() || r < 1e-9 {
            return self.refuse();
        }
        self.grow((c.0 - r, c.1 - r));
        self.grow((c.0 + r, c.1 + r));
        self.head("CIRCLE", a);
        self.ents.push_str("100\r\nAcDbCircle\r\n");
        self.xy(10, c);
        let _ = write!(self.ents, " 40\r\n{}\r\n", num(r));
        true
    }

    pub fn arc(&mut self, a: &Attribs, c: Pt, r: f64, start: f64, end: f64) -> bool {
        if !ok(c) || !r.is_finite() || r < 1e-9 || !start.is_finite() || !end.is_finite() || (start - end).abs() < 1e-9 {
            return self.refuse();
        }
        self.grow((c.0 - r, c.1 - r));
        self.grow((c.0 + r, c.1 + r));
        self.head("ARC", a);
        self.ents.push_str("100\r\nAcDbCircle\r\n");
        self.xy(10, c);
        let _ = write!(self.ents, " 40\r\n{}\r\n100\r\nAcDbArc\r\n 50\r\n{}\r\n 51\r\n{}\r\n", num(r), num(start), num(end));
        true
    }

    /// SOLID in DXF vertex order (for a quad: v0, v1, v3, v2); a triangle repeats its last point.
    pub fn solid(&mut self, a: &Attribs, v: &[Pt]) -> bool {
        if v.len() < 3 || !v.iter().all(|p| ok(*p)) {
            return self.refuse();
        }
        // Twice the area of the outline (DXF order v0, v1, v3, v2 for quads).
        let o: Vec<Pt> = if v.len() >= 4 { vec![v[0], v[1], v[3], v[2]] } else { v.to_vec() };
        let area: f64 = (0..o.len()).map(|i| o[i].0 * o[(i + 1) % o.len()].1 - o[(i + 1) % o.len()].0 * o[i].1).sum();
        if area.abs() < 1e-12 {
            return self.refuse();
        }
        v.iter().for_each(|p| self.grow(*p));
        self.head("SOLID", a);
        self.ents.push_str("100\r\nAcDbTrace\r\n");
        for (i, code) in [10, 11, 12, 13].into_iter().enumerate() {
            self.xy(code, v[i.min(v.len() - 1)]);
        }
        true
    }

    pub fn text(&mut self, a: &Attribs, at: Pt, height: f64, s: &str, rotation: f64, width: f64) -> bool {
        if !ok(at) || !height.is_finite() || height <= 0.0 || s.trim().is_empty() || !rotation.is_finite() || !width.is_finite() || width <= 0.0 {
            return self.refuse();
        }
        let (len, r) = (s.chars().count() as f64 * height * width * 0.9, rotation.to_radians());
        self.grow(at);
        self.grow((at.0 + len * r.cos(), at.1 + len * r.sin()));
        self.grow((at.0 - height * r.sin(), at.1 + height * r.cos()));
        self.head("TEXT", a);
        self.ents.push_str("100\r\nAcDbText\r\n");
        self.xy(10, at);
        let _ = write!(self.ents, " 40\r\n{}\r\n  1\r\n{}\r\n", num(height), enc(s));
        if rotation != 0.0 {
            let _ = write!(self.ents, " 50\r\n{}\r\n", num(rotation));
        }
        if width != 1.0 {
            let _ = write!(self.ents, " 41\r\n{}\r\n", num(width));
        }
        self.ents.push_str("100\r\nAcDbText\r\n");
        true
    }

    /// The finished file as cp1252 bytes (DXF R2000 is ANSI; other characters as \U+XXXX, like ezdxf).
    pub fn finish(self) -> Vec<u8> {
        let mut out = String::with_capacity(SKELETON.len() + self.ents.len() + 4096);
        let dominant = |name: &str| -> Option<i32> {
            let c = self.colors.get(name)?;
            let max = c.iter().map(|x| x.1).max()?;
            c.iter().find(|x| x.1 == max).map(|x| x.0)
        };
        let lines: Vec<&str> = SKELETON.split("\r\n").collect();
        let mut i = 0;
        let mut table = "";
        while i < lines.len() {
            let l = lines[i];
            // Header values.
            if l == "$INSUNITS" {
                let _ = write!(out, "$INSUNITS\r\n{}\r\n{}\r\n", lines[i + 1], self.insunits);
                i += 3;
                continue;
            }
            // Real extents and sheet limits instead of the template's placeholders.
            if (l == "$EXTMIN" || l == "$EXTMAX" || l == "$LIMMIN" || l == "$LIMMAX") && lines.get(i + 1) == Some(&" 10") {
                let e = self.ext.unwrap_or((0.0, 0.0, self.limits.0, self.limits.1));
                let (x, y) = match l {
                    "$EXTMIN" => (e.0, e.1),
                    "$EXTMAX" => (e.2, e.3),
                    "$LIMMIN" => (0.0, 0.0),
                    _ => self.limits,
                };
                let has_z = lines.get(i + 5) == Some(&" 30");
                let _ = write!(out, "{l}\r\n 10\r\n{}\r\n 20\r\n{}\r\n", num(x), num(y));
                if has_z {
                    let _ = write!(out, " 30\r\n0.0\r\n");
                }
                i += if has_z { 7 } else { 5 };
                continue;
            }
            if l == "$HANDSEED" {
                let _ = write!(out, "$HANDSEED\r\n{}\r\n{:X}\r\n", lines[i + 1], self.next);
                i += 3;
                continue;
            }
            if l == "TABLE" && i + 2 < lines.len() {
                table = lines[i + 2];
            }
            // Table entry count of the LAYER table.
            if table == "LAYER" && l == "AcDbSymbolTable" && lines[i + 1] == " 70" {
                let n: usize = lines[i + 2].trim().parse().unwrap_or(2);
                let _ = write!(out, "AcDbSymbolTable\r\n 70\r\n{}\r\n", n + self.layers.len());
                i += 3;
                continue;
            }
            // Layer "0": its colour becomes the most used one, as the reference does.
            if table == "LAYER" && l == "  2" && lines[i + 1] == "0" {
                if let Some(c) = dominant("0") {
                    let _ = write!(out, "  2\r\n0\r\n{}\r\n{}\r\n{}\r\n{}\r\n", lines[i + 2], lines[i + 3], lines[i + 4], c);
                    i += 6;
                    continue;
                }
            }
            if table == "LAYER" && l == "ENDTAB" {
                // "  0" for ENDTAB is already written; insert the new records before it.
                out.truncate(out.len() - "  0\r\n".len());
                for (name, h) in &self.layers {
                    let _ = write!(
                        out,
                        "  0\r\nLAYER\r\n  5\r\n{h:X}\r\n330\r\n2\r\n100\r\nAcDbSymbolTableRecord\r\n100\r\nAcDbLayerTableRecord\r\n  2\r\n{}\r\n 70\r\n0\r\n 62\r\n{}\r\n  6\r\nContinuous\r\n370\r\n-3\r\n390\r\nF\r\n",
                        enc(name),
                        dominant(name).unwrap_or(7)
                    );
                }
                out.push_str("  0\r\n");
                table = "";
            }
            out.push_str(l);
            if i + 1 < lines.len() {
                out.push_str("\r\n");
            }
            if l == "ENTITIES" && lines[i - 1] == "  2" {
                out.push_str(&self.ents);
            }
            i += 1;
        }
        cp1252(&out)
    }
}

fn header_value(dxf: &str, var: &str) -> Option<String> {
    let mut it = dxf.split("\r\n");
    while let Some(l) = it.next() {
        if l == var {
            it.next();
            return it.next().map(|s| s.trim().to_string());
        }
    }
    None
}

/// Characters outside cp1252 become ezdxf's `\U+XXXX`; the rest is kept (encoded on output).
fn enc(s: &str) -> String {
    s.chars()
        .map(|c| if c as u32 > 0xFF && cp1252_byte(c).is_none() { format!("\\U+{:04X}", c as u32) } else { c.to_string() })
        .collect()
}

const CP1252_HI: [u16; 32] = [
    0x20AC, 0, 0x201A, 0x0192, 0x201E, 0x2026, 0x2020, 0x2021, 0x02C6, 0x2030, 0x0160, 0x2039, 0x0152, 0, 0x017D, 0, 0,
    0x2018, 0x2019, 0x201C, 0x201D, 0x2022, 0x2013, 0x2014, 0x02DC, 0x2122, 0x0161, 0x203A, 0x0153, 0, 0x017E, 0x0178,
];

fn cp1252_byte(c: char) -> Option<u8> {
    let u = c as u32;
    if u < 0x80 || (0xA0..=0xFF).contains(&u) {
        return Some(u as u8);
    }
    CP1252_HI.iter().position(|&x| x as u32 == u && x != 0).map(|i| 0x80 + i as u8)
}

fn cp1252(s: &str) -> Vec<u8> {
    let mut out = Vec::with_capacity(s.len());
    for c in s.chars() {
        match cp1252_byte(c) {
            Some(b) => out.push(b),
            None => out.extend(format!("\\U+{:04X}", c as u32).bytes()),
        }
    }
    out
}

/// Bytes of a DXF (cp1252, or UTF-8 for newer files) to text, with `\U+XXXX` decoded.
pub fn decode(bytes: &[u8]) -> String {
    let s = match std::str::from_utf8(bytes) {
        Ok(s) => s.to_string(),
        Err(_) => bytes
            .iter()
            .map(|&b| if (0x80..0xA0).contains(&b) { char::from_u32(CP1252_HI[(b - 0x80) as usize] as u32).filter(|c| *c != '\0').unwrap_or('?') } else { b as char })
            .collect(),
    };
    if !s.contains("\\U+") {
        return s;
    }
    let mut out = String::with_capacity(s.len());
    let mut rest = s.as_str();
    while let Some(p) = rest.find("\\U+") {
        out.push_str(&rest[..p]);
        let hex = rest.get(p + 3..p + 7).unwrap_or("");
        match u32::from_str_radix(hex, 16).ok().and_then(char::from_u32) {
            Some(c) if hex.len() == 4 => {
                out.push(c);
                rest = &rest[p + 7..];
            }
            _ => {
                out.push_str("\\U+");
                rest = &rest[p + 3..];
            }
        }
    }
    out.push_str(rest);
    out
}

// ---------------------------------------------------------------------------------------------------------
// Reader
// ---------------------------------------------------------------------------------------------------------

#[derive(Clone, Debug, PartialEq)]
pub enum Geo {
    Line(Pt, Pt),
    Poly(Vec<Pt>, bool),
    Circle(Pt, f64),
    Arc(Pt, f64, f64, f64),
    Solid([Pt; 4]),
    Text { at: Pt, h: f64, rot: f64, wf: f64, s: String },
}

#[derive(Clone, Debug)]
pub struct Ent {
    pub layer: String,
    pub color: i32,
    pub linetype: String,
    pub geo: Geo,
}

pub struct Drawing {
    pub insunits: i32,
    pub layers: Vec<(String, i32)>,
    pub ents: Vec<Ent>,
}

/// Reads the parts of a DXF this app writes or LibreDWG's dwg2dxf gives back.
pub fn read(text: &str) -> Drawing {
    let mut pairs: Vec<(i32, &str)> = Vec::new();
    let mut lines = text.lines();
    while let (Some(c), Some(v)) = (lines.next(), lines.next()) {
        if let Ok(c) = c.trim().parse::<i32>() {
            pairs.push((c, v.trim_end_matches('\r')));
        }
    }
    let mut d = Drawing { insunits: 4, layers: vec![], ents: vec![] };
    let mut i = 0;
    let mut section = "";
    while i < pairs.len() {
        let (c, v) = pairs[i];
        if c == 0 && v == "SECTION" {
            section = pairs.get(i + 1).map(|p| p.1).unwrap_or("");
            i += 2;
            continue;
        }
        if section == "HEADER" && c == 9 && v == "$INSUNITS" {
            d.insunits = pairs.get(i + 1).and_then(|p| p.1.trim().parse().ok()).unwrap_or(4);
        }
        if c == 0 && (section == "TABLES" || section == "ENTITIES") && v != "ENDSEC" && v != "TABLE" && v != "ENDTAB" {
            let kind = v;
            let mut j = i + 1;
            while j < pairs.len() && pairs[j].0 != 0 {
                j += 1;
            }
            let body = &pairs[i + 1..j];
            if section == "TABLES" && kind == "LAYER" {
                let name = body.iter().find(|p| p.0 == 2).map(|p| p.1.trim().to_string()).unwrap_or_default();
                let col = body.iter().find(|p| p.0 == 62).and_then(|p| p.1.trim().parse::<i32>().ok()).unwrap_or(7);
                d.layers.push((name, col.abs()));
            } else if section == "ENTITIES" {
                if let Some(e) = entity(kind, body) {
                    d.ents.push(e);
                }
            }
            i = j;
            continue;
        }
        i += 1;
    }
    d
}

fn entity(kind: &str, body: &[(i32, &str)]) -> Option<Ent> {
    if body.iter().any(|p| p.0 == 67 && p.1.trim() == "1") {
        return None; // paper space
    }
    let f = |code: i32| body.iter().find(|p| p.0 == code).and_then(|p| p.1.trim().parse::<f64>().ok());
    let s = |code: i32| body.iter().find(|p| p.0 == code).map(|p| p.1.to_string());
    let layer = s(8).map(|x| x.trim().to_string()).unwrap_or_else(|| "0".into());
    let color = f(62).map(|v| v as i32).unwrap_or(256);
    let linetype = s(6).map(|x| x.trim().to_string()).unwrap_or_else(|| "ByLayer".into());
    let p = |a: i32| Some((f(a)?, f(a + 10)?));
    let geo = match kind {
        "LINE" => Geo::Line(p(10)?, p(11)?),
        "LWPOLYLINE" => {
            let xs: Vec<f64> = body.iter().filter(|p| p.0 == 10).filter_map(|p| p.1.trim().parse().ok()).collect();
            let ys: Vec<f64> = body.iter().filter(|p| p.0 == 20).filter_map(|p| p.1.trim().parse().ok()).collect();
            let closed = f(70).map(|v| v as i32 & 1 == 1).unwrap_or(false);
            Geo::Poly(xs.into_iter().zip(ys).collect(), closed)
        }
        "CIRCLE" => Geo::Circle(p(10)?, f(40)?),
        "ARC" => Geo::Arc(p(10)?, f(40)?, f(50).unwrap_or(0.0), f(51).unwrap_or(360.0)),
        "SOLID" => {
            let a = p(10)?;
            let b = p(11).unwrap_or(a);
            let c = p(12).unwrap_or(b);
            let e = p(13).unwrap_or(c);
            Geo::Solid([a, b, c, e])
        }
        "TEXT" => Geo::Text { at: p(10)?, h: f(40).unwrap_or(2.5), rot: f(50).unwrap_or(0.0), wf: f(41).unwrap_or(1.0), s: s(1).unwrap_or_default() },
        "MTEXT" => {
            let mut t: String = body.iter().filter(|p| p.0 == 3).map(|p| p.1).collect();
            t.push_str(&s(1).unwrap_or_default());
            Geo::Text { at: p(10)?, h: f(40).unwrap_or(2.5), rot: f(50).unwrap_or(0.0), wf: 1.0, s: t.split("\\P").next().unwrap_or("").to_string() }
        }
        _ => return None,
    };
    Some(Ent { layer, color, linetype, geo })
}

/// Entity counts, total drawn length, texts, layers and colours: what the Level 1 check compares.
#[derive(Debug, PartialEq)]
pub struct Summary {
    pub counts: Vec<(String, usize)>,
    pub total_length: f64,
    pub texts: Vec<String>,
    pub layers: Vec<String>,
    pub colors: Vec<i32>,
    pub insunits: i32,
}

pub fn summarize(d: &Drawing) -> Summary {
    let mut counts: Vec<(String, usize)> = Vec::new();
    let mut len = 0.0;
    let mut texts = vec![];
    let mut layers: Vec<String> = vec![];
    let mut colors: Vec<i32> = vec![];
    for e in &d.ents {
        let k = match &e.geo {
            Geo::Line(a, b) => {
                len += (b.0 - a.0).hypot(b.1 - a.1);
                "LINE"
            }
            Geo::Poly(p, cl) => {
                for w in p.windows(2) {
                    len += (w[1].0 - w[0].0).hypot(w[1].1 - w[0].1);
                }
                if *cl && p.len() >= 2 {
                    len += (p[0].0 - p[p.len() - 1].0).hypot(p[0].1 - p[p.len() - 1].1);
                }
                "LWPOLYLINE"
            }
            Geo::Circle(_, r) => {
                len += 2.0 * std::f64::consts::PI * r;
                "CIRCLE"
            }
            Geo::Arc(_, r, s, e) => {
                let mut sw = super::geom::py_mod(e - s, 360.0);
                if sw <= 0.0 {
                    sw = 360.0;
                }
                len += sw.to_radians() * r;
                "ARC"
            }
            Geo::Solid(_) => "SOLID",
            Geo::Text { s, .. } => {
                texts.push(s.clone());
                "TEXT"
            }
        };
        match counts.iter_mut().find(|c| c.0 == k) {
            Some(c) => c.1 += 1,
            None => counts.push((k.to_string(), 1)),
        }
        if !layers.contains(&e.layer) {
            layers.push(e.layer.clone());
        }
        if !colors.contains(&e.color) {
            colors.push(e.color);
        }
    }
    counts.sort();
    texts.sort();
    layers.sort();
    colors.sort();
    Summary { counts, total_length: len, texts, layers, colors, insunits: d.insunits }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn write_then_read() {
        let mut w = Writer::new(6);
        w.ensure_layer("COLOR_RED", 1);
        let a = Attribs { layer: "COLOR_RED", aci: 1, linetype: Some("Continuous"), lineweight: Some(25), ltscale: None };
        w.line(&a, (0.0, 0.0), (10.0, 0.0));
        w.circle(&a, (5.0, 5.0), 2.0);
        let t = Attribs { layer: "COLOR_RED", aci: 1, linetype: None, lineweight: None, ltscale: None };
        w.text(&t, (1.0, 1.0), 2.5, "DWG No. A/12 ° Ω", 90.0, 0.8);
        let bytes = w.finish();
        let d = read(&decode(&bytes));
        assert_eq!(d.insunits, 6);
        assert!(d.layers.iter().any(|l| l == &("COLOR_RED".to_string(), 1)));
        let s = summarize(&d);
        assert_eq!(s.counts, vec![("CIRCLE".into(), 1), ("LINE".into(), 1), ("TEXT".into(), 1)]);
        assert_eq!(s.texts, vec!["DWG No. A/12 ° Ω".to_string()]);
        assert!((s.total_length - (10.0 + 4.0 * std::f64::consts::PI)).abs() < 1e-9);
        assert_eq!(num(0.0), "0.0");
        assert_eq!(num(2.5), "2.5");
    }
}
