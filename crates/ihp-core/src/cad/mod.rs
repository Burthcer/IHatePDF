//! PDF to CAD: vector PDF pages to R2000 DXF, then GNU LibreDWG `dxf2dwg` (GPL v3, a separate program)
//! to R2000 DWG. Port of the verified DraftBridge `converter.py`.
//!
//! Rules kept from the reference: scanned pages are refused (no fake DWG); circles/arcs fitted, other
//! curves flattened to LWPOLYLINE (LibreDWG drops SPLINE in R2000); fills as SOLID (HATCH warns);
//! black -> ACI 7; OCG layers or one layer per colour; real text as TEXT with a width factor; 1:1 paper
//! mm unless the user picks a scale; one file per page, never overwriting.

pub mod dxf;
pub mod extract;
pub mod geom;

use dxf::{Attribs, Writer};
use extract::{PathItem, Seg, TextItem};
use geom::*;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

#[derive(Clone, Debug)]
pub struct Options {
    /// "paper_mm" (default), "ratio" or "calibrate".
    pub scale_mode: String,
    pub scale_ratio: f64,
    pub cal_paper_mm: f64,
    pub cal_real_dist: f64,
    /// "mm" or "m".
    pub units: String,
    /// "auto", "by_color" or "single".
    pub layer_mode: String,
    /// "dwg" or "dxf" (DXF only).
    pub format: String,
    pub keep_dxf: bool,
    pub curve_tolerance_mm: f64,
    pub text_height_factor: f64,
}

impl Default for Options {
    fn default() -> Self {
        Options {
            scale_mode: "paper_mm".into(),
            scale_ratio: 1.0,
            cal_paper_mm: 100.0,
            cal_real_dist: 100.0,
            units: "mm".into(),
            layer_mode: "auto".into(),
            format: "dwg".into(),
            keep_dxf: false,
            curve_tolerance_mm: 0.08,
            text_height_factor: 0.72,
        }
    }
}

impl Options {
    pub fn from_json(v: &Value) -> Options {
        let d = Options::default();
        let s = |k: &str, def: &str| v.get(k).and_then(|x| x.as_str()).unwrap_or(def).to_string();
        let f = |k: &str, def: f64| v.get(k).and_then(|x| x.as_f64()).filter(|x| x.is_finite()).unwrap_or(def);
        Options {
            scale_mode: s("scaleMode", &d.scale_mode),
            scale_ratio: f("scaleRatio", d.scale_ratio),
            cal_paper_mm: f("calPaperMm", d.cal_paper_mm),
            cal_real_dist: f("calRealDist", d.cal_real_dist),
            units: s("units", &d.units),
            layer_mode: s("layerMode", &d.layer_mode),
            format: s("format", &d.format),
            keep_dxf: v.get("keepDxf").and_then(|x| x.as_bool()).unwrap_or(false),
            ..d
        }
    }
}

/// Per-page limit on DWG objects. Measured on desktop: 86,694 objects peak at ~190 MB (converter) +
/// ~130 MB (LibreDWG); 259,319 at 530 + 357 MB. 150,000 keeps a phone well under ~600 MB.
pub const MAX_ENTITIES: usize = 150_000;

static CANCEL: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// Stops the conversion that is running: between objects, between pages, and by killing LibreDWG.
pub fn cancel() {
    CANCEL.store(true, std::sync::atomic::Ordering::SeqCst);
}
pub fn cancelled() -> bool {
    CANCEL.load(std::sync::atomic::Ordering::SeqCst)
}
fn cancelled_page(n: usize) -> Value {
    let mut r = page_json(n, "cancelled", 0.0, 0.0, 0, "cancelled");
    r["error"] = json!("Stopped.");
    r
}

/// Where PDFium and the LibreDWG programs are.
pub struct Tools {
    pub pdfium: PathBuf,
    pub dxf2dwg: Option<PathBuf>,
    pub dwg2dxf: Option<PathBuf>,
}

/// (pt -> drawing units factor, $INSUNITS, plain note).
pub fn scale_factor(o: &Options) -> (f64, i32, String) {
    // Drawing units: mm ($INSUNITS 4), metres (6) or feet (2).
    let (per_mm, ins, unit) = match o.units.as_str() {
        "m" => (1.0 / 1000.0, 6, "metres"),
        "ft" => (1.0 / 304.8, 2, "feet"),
        _ => (1.0, 4, "millimetres"),
    };
    if o.scale_mode == "ratio" && o.scale_ratio > 0.0 {
        let r = o.scale_ratio;
        return (PT_TO_MM * r * per_mm, ins, format!("Drawing scale 1:{} in {unit}.", g(r)));
    }
    if o.scale_mode == "calibrate" && o.cal_paper_mm > 0.0 && o.cal_real_dist > 0.0 {
        // The real length is typed in the chosen unit already.
        let k = o.cal_real_dist / o.cal_paper_mm;
        return (PT_TO_MM * k, ins, format!("Calibrated: {} mm on paper = {} {unit}.", g(o.cal_paper_mm), g(o.cal_real_dist)));
    }
    (PT_TO_MM, 4, "No drawing scale chosen, so it is saved at paper size: 1:1 in millimetres.".into())
}

/// Python's `{:g}`-like short number.
fn g(v: f64) -> String {
    let s = format!("{v}");
    if s.contains('.') { s.trim_end_matches('0').trim_end_matches('.').to_string() } else { s }
}

fn unique(dir: &Path, stem: &str, ext: &str) -> PathBuf {
    let p = dir.join(format!("{stem}{ext}"));
    if !p.exists() {
        return p;
    }
    (1..).map(|i| dir.join(format!("{stem}_{i}{ext}"))).find(|p| !p.exists()).unwrap()
}

fn merge_texts(texts: Vec<TextItem>) -> Vec<TextItem> {
    let mut out: Vec<TextItem> = Vec::new();
    for t in texts {
        if let Some(p) = out.last_mut() {
            let same = p.ocg == t.ocg
                && p.rgb == t.rgb
                && (p.angle - t.angle).abs() < 0.5
                && (p.height - t.height).abs() <= (0.3f64).max(0.15 * p.height);
            if same {
                let r = p.angle.to_radians();
                let (ux, uy) = (r.cos(), r.sin());
                let (dx, dy) = (t.x - p.end_x, t.y - p.end_y);
                let along = dx * ux + dy * uy;
                let perp = (dx * -uy + dy * ux).abs();
                if perp <= (0.5f64).max(0.25 * p.height) && -0.25 * p.height <= along && along <= 0.65 * p.height {
                    let sep = along > 0.20 * p.height && !p.text.ends_with(' ') && !t.text.starts_with(' ');
                    if sep {
                        p.text.push(' ');
                    }
                    p.text.push_str(&t.text);
                    p.end_x = t.end_x;
                    p.end_y = t.end_y;
                    continue;
                }
            }
        }
        out.push(t);
    }
    out
}

/// DXF width factor (code 41) from the PDF run's real advance, so condensed fonts fit their boxes.
fn width_factor(s: &str, adv: f64, h: f64) -> f64 {
    if s.chars().count() < 4 || adv <= 0.1 * h {
        return 1.0;
    }
    let units: f64 = s
        .chars()
        .map(|c| match c {
            'i' | 'l' | 'I' | '1' | '.' | ',' | ':' | ';' | '\'' | '|' | '/' | '!' | '(' | ')' | '[' | ']' => 0.48,
            ' ' => 0.55,
            'M' | 'W' | '@' | '%' => 1.22,
            'A'..='Z' | '0'..='9' => 1.02,
            _ => 0.82,
        })
        .sum();
    let ratio = adv / (units * h).max(1e-6);
    if (0.55..=1.05).contains(&ratio) {
        (ratio * 1000.0).round() / 1000.0
    } else if ratio < 0.55 {
        0.55
    } else {
        1.0
    }
}

struct Layers<'a> {
    opts: &'a Options,
    use_ocg: bool,
    by_rgb: Vec<(Rgb, String)>,
    used: Vec<String>,
    created: Vec<String>,
}

impl Layers<'_> {
    fn color_layer(&mut self, rgb: Rgb) -> String {
        if let Some((_, n)) = self.by_rgb.iter().find(|(c, _)| *c == rgb) {
            return n.clone();
        }
        let base = format!("COLOR_{}", readable_color_name(rgb));
        let mut name = if self.used.contains(&base) { format!("{base}_ACI{}", rgb_to_aci(rgb)) } else { base };
        while self.used.contains(&name) {
            name.push('_');
        }
        self.used.push(name.clone());
        self.by_rgb.push((rgb, name.clone()));
        name
    }

    fn pick(&mut self, w: &mut Writer, ocg: &Option<String>, rgb: Rgb) -> (String, i32) {
        let aci = rgb_to_aci(rgb);
        let raw = if self.opts.layer_mode == "single" {
            "0".to_string()
        } else if self.use_ocg {
            ocg.clone().unwrap_or_else(|| "0".into())
        } else {
            self.color_layer(rgb)
        };
        let name = sanitize_layer_name(&raw);
        w.ensure_layer(&name, aci);
        if !self.created.contains(&name) {
            self.created.push(name.clone());
        }
        (name, aci)
    }
}

/// Runs a program with a time limit; returns (exit code, stderr).
fn run(exe: &Path, args: &[&std::ffi::OsStr], limit: Duration) -> Result<(i32, String), String> {
    let mut child = Command::new(exe)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Could not start {}: {e}", exe.file_name().unwrap_or_default().to_string_lossy()))?;
    let mut err = child.stderr.take();
    let reader = std::thread::spawn(move || {
        let mut s = String::new();
        if let Some(e) = err.as_mut() {
            let _ = std::io::Read::read_to_string(e, &mut s);
        }
        s
    });
    let t0 = Instant::now();
    loop {
        if let Some(st) = child.try_wait().map_err(|e| e.to_string())? {
            return Ok((st.code().unwrap_or(-1), reader.join().unwrap_or_default()));
        }
        if cancelled() {
            let _ = child.kill();
            let _ = child.wait();
            return Err("Stopped.".into());
        }
        if t0.elapsed() > limit {
            let _ = child.kill();
            let _ = child.wait();
            return Err("The DWG step took too long and was stopped.".into());
        }
        std::thread::sleep(Duration::from_millis(30));
    }
}

/// Plain ASCII scratch folder (LibreDWG fails on paths with spaces or non-English letters on some systems).
fn scratch() -> Result<PathBuf, String> {
    use std::sync::atomic::{AtomicUsize, Ordering};
    static N: AtomicUsize = AtomicUsize::new(0);
    let d = std::env::temp_dir().join(format!("cadconv_{}_{}", std::process::id(), N.fetch_add(1, Ordering::Relaxed)));
    std::fs::create_dir_all(&d).map_err(|e| format!("Could not make a work folder: {e}"))?;
    Ok(d)
}

/// DXF -> R2000 DWG with dxf2dwg in an ASCII scratch folder. Returns (errors, warnings).
pub fn dxf_to_dwg(dxf2dwg: &Path, dxf: &[u8], dest: &Path) -> Result<Vec<String>, String> {
    let tmp = scratch()?;
    let (din, dout) = (tmp.join("in.dxf"), tmp.join("out.dwg"));
    let r = (|| {
        std::fs::write(&din, dxf).map_err(|e| e.to_string())?;
        // 3 minutes, plus a second per 200 KB of DXF for very large sheets (at most 15 minutes).
        let limit = Duration::from_secs((180 + dxf.len() as u64 / 200_000).min(900));
        let (code, err) = run(dxf2dwg, &["-y".as_ref(), "--as".as_ref(), "r2000".as_ref(), "-o".as_ref(), dout.as_os_str(), din.as_os_str()], limit)?;
        let lines: Vec<&str> = err.lines().map(str::trim).filter(|l| !l.is_empty()).collect();
        let errors: Vec<String> = lines.iter().filter(|l| l.starts_with("ERROR") || l.contains("ERROR:")).map(|s| s.to_string()).collect();
        // Benign notices about the template's R2007 MATERIAL / MLEADERSTYLE objects are not warnings.
        let warnings: Vec<String> = lines
            .iter()
            .filter(|l| !l.starts_with("ERROR") && !l.contains("ERROR:") && !l.contains("MATERIAL") && !l.contains("MLEADERSTYLE") && **l != "Warning:")
            .filter(|l| !l.starts_with("Reading DXF") && !l.starts_with("Writing DWG"))
            .map(|s| s.to_string())
            .collect();
        let ok = code == 0 && std::fs::metadata(&dout).map(|m| m.len() > 0).unwrap_or(false);
        if !ok {
            let mut e = errors;
            if e.is_empty() {
                e.push(format!("dxf2dwg stopped with code {code} and made no DWG."));
            }
            return Err(e.join("; "));
        }
        std::fs::copy(&dout, dest).map_err(|e| format!("Could not save the DWG: {e}"))?;
        Ok(warnings)
    })();
    let _ = std::fs::remove_dir_all(&tmp);
    r
}

/// DWG -> DXF text with dwg2dxf (for the preview and the round-trip check).
pub fn dwg_to_dxf(dwg2dxf: &Path, dwg: &Path) -> Result<String, String> {
    let tmp = scratch()?;
    let (din, dout) = (tmp.join("in.dwg"), tmp.join("out.dxf"));
    let r = (|| {
        std::fs::copy(dwg, &din).map_err(|e| format!("Could not read the DWG: {e}"))?;
        let (code, _) = run(dwg2dxf, &["-y".as_ref(), "-o".as_ref(), dout.as_os_str(), din.as_os_str()], Duration::from_secs(120))?;
        let bytes = std::fs::read(&dout).map_err(|_| format!("This DWG could not be read back (code {code})."))?;
        Ok(dxf::decode(&bytes))
    })();
    let _ = std::fs::remove_dir_all(&tmp);
    r
}

/// Level 1 check: the DWG read back by LibreDWG has the same entities, texts, layers, colours, units and
/// total length as the DXF that went in. Says nothing about AutoCAD itself.
pub fn level1(src_dxf: &[u8], dwg: &Path, dwg2dxf: &Path) -> Value {
    let back = match dwg_to_dxf(dwg2dxf, dwg) {
        Ok(t) => t,
        Err(e) => return json!({ "passed": false, "error": e }),
    };
    let a = dxf::summarize(&dxf::read(&dxf::decode(src_dxf)));
    let b = dxf::summarize(&dxf::read(&back));
    let diff = (a.total_length - b.total_length).abs();
    let rel = diff / a.total_length.max(1.0);
    let passed = a.counts == b.counts && a.texts == b.texts && a.layers == b.layers && a.colors == b.colors && a.insunits == b.insunits && rel < 1e-4;
    json!({
        "passed": passed,
        "entityMatch": a.counts == b.counts,
        "textMatch": a.texts == b.texts,
        "layerMatch": a.layers == b.layers,
        "colorMatch": a.colors == b.colors,
        "lengthRelError": rel,
        "entities": a.counts.iter().map(|c| c.1).sum::<usize>(),
    })
}

fn page_json(n: usize, status: &str, w_mm: f64, h_mm: f64, rot: i32, class: &str) -> Value {
    json!({ "page": n, "status": status, "widthMm": (w_mm * 100.0).round() / 100.0, "heightMm": (h_mm * 100.0).round() / 100.0,
            "rotation": rot, "classification": class, "warnings": [], "entityCounts": {}, "totalEntities": 0 })
}

/// One page to DXF bytes (and the result description); None bytes when the page is refused.
pub fn page_to_dxf(pg: extract::PageData, n: usize, o: &Options) -> (Option<Vec<u8>>, Value) {
    let (w_mm, h_mm) = (pg.width_pt * PT_TO_MM, pg.height_pt * PT_TO_MM);
    let page_area = (pg.width_pt * pg.height_pt).max(1.0);
    let img_area: f64 = pg.images.iter().map(|(w, h)| (w * h).max(0.0)).sum();
    let img_cov = (img_area / page_area * 100.0).min(100.0);
    let vec_count: usize = pg.paths.iter().map(|p| p.subpaths.iter().filter(|s| s.len() >= 2).count()).sum();

    let scanned = |n: usize, why: String| {
        let mut r = page_json(n, "rejected_raster", w_mm, h_mm, pg.rotation, "scanned");
        r["error"] = json!(format!(
            "Page {n} is a scanned picture, not a CAD drawing, so there are no real lines in it to convert. No DWG was made for it: it would have to be redrawn."
        ));
        r["detail"] = json!(why);
        r
    };
    // A page that is mostly a picture is a scan, even with a few stamps, borders or signatures drawn on
    // top: converting only those would give a DWG that looks empty. Real drawings over a background image
    // have hundreds of lines or real text.
    let raster_page = !pg.images.is_empty() && img_cov >= 50.0;
    if raster_page && vec_count < 300 && pg.total_chars <= 10 {
        let why = format!("{} picture(s) cover {:.0}% of the page; only {} drawn line(s) and {} characters of text on top.", pg.images.len(), img_cov, vec_count, pg.total_chars);
        return (None, scanned(n, why));
    }
    if vec_count == 0 && pg.texts.is_empty() {
        let mut r = page_json(n, "error", w_mm, h_mm, pg.rotation, "empty");
        r["error"] = json!(format!("Page {n} has no lines or text to convert. No DWG was made for it."));
        return (None, r);
    }
    let class = if pg.images.is_empty() { "vector" } else { "mixed" };
    let mut warnings: Vec<String> = vec![];
    if raster_page {
        warnings.push(format!(
            "Most of page {n} ({img_cov:.0}%) is a scanned picture. Only the {vec_count} lines and the text drawn on top were converted; check the DWG against the PDF."
        ));
    } else if !pg.images.is_empty() {
        warnings.push(format!("Page {n} has {} picture(s) ({img_cov:.1}% of the page). Pictures are left out; only lines and text are converted.", pg.images.len()));
    }

    let (k, insunits, scale_note) = scale_factor(o);
    let mut w = Writer::new(insunits);
    w.set_limits(pg.width_pt * k, pg.height_pt * k);
    let mut layers = Layers { opts: o, use_ocg: o.layer_mode == "auto" && !pg.ocg_seen.is_empty(), by_rgb: vec![], used: vec![], created: vec!["0".into()] };
    let xy = |p: Pt| (p.0 * k, p.1 * k);
    let tol_pt = (o.curve_tolerance_mm / PT_TO_MM).max(0.05);
    let mut add = |_: &'static str| {}; // the writer counts what it really writes
    let mut outlined = 0;

    for (i, ep) in pg.paths.iter().enumerate() {
        if i % 512 == 0 && cancelled() {
            return (None, cancelled_page(n));
        }
        if i % 512 == 0 && w.counts.iter().map(|c| c.1).sum::<usize>() > MAX_ENTITIES {
            let mut r = page_json(n, "error", w_mm, h_mm, pg.rotation, "too_complex");
            r["error"] = json!(format!(
                "Page {n} has more than {MAX_ENTITIES} drawing objects, too many to convert safely on a phone. No DWG was made for it: split the PDF or convert it on a computer."
            ));
            return (None, r);
        }
        emit_path(ep, &mut w, &mut layers, &xy, k, tol_pt, page_area, &mut add, &mut outlined);
    }

    for t in merge_texts(pg.texts) {
        if let Some(c) = t.clip {
            if !pt_in_box((t.x, t.y), c, 1.0) {
                continue;
            }
        }
        let clean: String = t.text.chars().filter(|&c| c >= ' ' || c == '\t').collect::<String>().trim().to_string();
        if clean.is_empty() {
            continue;
        }
        let (layer, aci) = layers.pick(&mut w, &t.ocg, t.rgb);
        let h = (0.1 * k).max(t.height * o.text_height_factor * k);
        let adv = (t.end_x - t.x).hypot(t.end_y - t.y) * k;
        let wf = width_factor(&clean, adv, h);
        let a = Attribs { layer: &layer, aci, linetype: None, lineweight: None, ltscale: None };
        w.text(&a, xy((t.x, t.y)), h, &clean, t.angle, wf);
    }
    let count = |kind: &str| w.counts.iter().find(|c| c.0 == kind).map_or(0, |c| c.1);
    let text_count = count("TEXT");
    let total: usize = w.counts.iter().map(|c| c.1).sum();
    // Never hand out a DWG that is empty or nearly so.
    if total < 3 {
        if !pg.images.is_empty() {
            let why = format!("Only {total} usable object(s) next to {} picture(s).", pg.images.len());
            return (None, scanned(n, why));
        }
        let mut r = page_json(n, "error", w_mm, h_mm, pg.rotation, "empty");
        r["error"] = json!(format!("Page {n} has almost nothing to convert ({total} object). No DWG was made for it."));
        return (None, r);
    }

    if text_count == 0 && vec_count > 50 {
        warnings.push("This page has no real text. Labels you can see are drawn with lines (for example AutoCAD SHX fonts), so they stay as lines.".into());
    }
    if outlined > 0 {
        warnings.push(format!("{outlined} complex filled shape(s) were kept as outlines."));
    }
    let mut created = layers.created.clone();
    created.sort();
    let mut r = page_json(n, "ok", w_mm, h_mm, pg.rotation, class);
    r["warnings"] = json!(warnings);
    r["entityCounts"] = Value::Object(w.counts.iter().map(|(k, v)| (k.to_string(), json!(v))).collect());
    r["totalEntities"] = json!(total);
    r["skippedDegenerate"] = json!(w.skipped);
    r["layers"] = json!(created);
    r["usedPdfLayers"] = json!(layers.use_ocg);
    r["textCount"] = json!(text_count);
    r["scaleNote"] = json!(scale_note);
    (Some(w.finish()), r)
}

#[allow(clippy::too_many_arguments)]
fn emit_path(
    ep: &PathItem,
    w: &mut Writer,
    layers: &mut Layers,
    xy: &dyn Fn(Pt) -> Pt,
    k: f64,
    tol_pt: f64,
    page_area: f64,
    add: &mut dyn FnMut(&'static str),
    outlined: &mut usize,
) {
    let lw = lineweight(ep.linewidth_pt * PT_TO_MM);
    let (lt, lts) = dash_pattern(&ep.dash, ep.ctm_scale * k);
    let stroke_attrs = |layer: &str, aci: i32| -> (String, i32, Option<i32>, Option<f64>) {
        (layer.to_string(), aci, (lw >= 0).then_some(lw), (lt != "Continuous").then_some(lts))
    };
    for sp in &ep.subpaths {
        if sp.len() < 2 {
            continue;
        }
        let Seg::M(start) = sp[0] else { continue };
        let mut closed = sp.iter().any(|s| matches!(s, Seg::H));
        let has_curve = sp.iter().any(|s| matches!(s, Seg::C(..)));

        if has_curve && ep.stroke && !ep.fill {
            let mut bz = vec![];
            let mut only = true;
            let mut at = start;
            for s in &sp[1..] {
                match *s {
                    Seg::C(a, b, c) => {
                        bz.push((at, a, b, c));
                        at = c;
                    }
                    Seg::H => {}
                    Seg::L(p) if (p.0 - at.0).hypot(p.1 - at.1) <= 1e-4 => {}
                    _ => {
                        only = false;
                        break;
                    }
                }
            }
            if only && !bz.is_empty() {
                if let Some(fit) = fit_circle_or_arc(&bz, closed) {
                    let (c, r) = match fit {
                        Fit::Circle { c, r } | Fit::Arc { c, r, .. } => (c, r),
                    };
                    if ep.clip.is_none_or(|b| pt_in_box(c, b, r + 1.0)) {
                        let (layer, aci) = layers.pick(w, &ep.ocg, ep.stroke_rgb);
                        let (l, a, lwv, ls) = stroke_attrs(&layer, aci);
                        let at = Attribs { layer: &l, aci: a, linetype: Some(lt), lineweight: lwv, ltscale: ls };
                        match fit {
                            Fit::Circle { .. } => {
                                w.circle(&at, xy(c), r * k);
                                add("CIRCLE");
                            }
                            Fit::Arc { start, end, .. } => {
                                w.arc(&at, xy(c), r * k, start, end);
                                add("ARC");
                            }
                        }
                        continue;
                    }
                }
            }
        }

        // Flatten to points (page pt).
        let mut pts: Vec<Pt> = vec![start];
        let mut cur = start;
        for s in &sp[1..] {
            match *s {
                Seg::L(p) => {
                    if (p.0 - cur.0).hypot(p.1 - cur.1) > 1e-5 {
                        pts.push(p);
                    }
                    cur = p;
                }
                Seg::C(a, b, c) => {
                    for fp in flatten_bezier(cur, a, b, c, tol_pt) {
                        let l = pts[pts.len() - 1];
                        if (fp.0 - l.0).hypot(fp.1 - l.1) > 1e-5 {
                            pts.push(fp);
                        }
                    }
                    cur = c;
                }
                Seg::H => closed = true,
                Seg::M(_) => {}
            }
        }
        if pts.len() < 2 {
            continue;
        }
        if pts.len() >= 3 {
            let (f, l) = (pts[0], pts[pts.len() - 1]);
            if (f.0 - l.0).hypot(f.1 - l.1) < 1e-4 {
                closed = true;
                pts.pop();
            }
        }

        if ep.fill && pts.len() >= 3 {
            let (mnx, mxx) = pts.iter().fold((f64::MAX, f64::MIN), |(a, b), p| (a.min(p.0), b.max(p.0)));
            let (mny, mxy) = pts.iter().fold((f64::MAX, f64::MIN), |(a, b), p| (a.min(p.1), b.max(p.1)));
            let white_bg = ep.fill_rgb.0 >= 250 && ep.fill_rgb.1 >= 250 && ep.fill_rgb.2 >= 250 && (mxx - mnx) * (mxy - mny) >= 0.75 * page_area;
            let outside = ep.clip.is_some_and(|c| mxx < c.0 - 0.5 || mnx > c.2 + 0.5 || mxy < c.1 - 0.5 || mny > c.3 + 0.5);
            if !white_bg && !outside {
                let (layer, aci) = layers.pick(w, &ep.ocg, ep.fill_rgb);
                let at = Attribs { layer: &layer, aci, linetype: None, lineweight: None, ltscale: None };
                let tri_out = |w: &mut Writer, add: &mut dyn FnMut(&'static str), tris: Vec<(Pt, Pt, Pt)>| {
                    for (a, b, c) in tris {
                        w.solid(&at, &[xy(a), xy(b), xy(c)]);
                        add("SOLID");
                    }
                };
                if pts.len() == 3 {
                    w.solid(&at, &[xy(pts[0]), xy(pts[1]), xy(pts[2])]);
                    add("SOLID");
                } else if pts.len() == 4 {
                    let tris = triangulate(&pts);
                    if tris.len() == 2 {
                        let q: Vec<Pt> = pts.iter().map(|p| xy(*p)).collect();
                        let crosses: Vec<f64> = (0..4)
                            .map(|i| {
                                let (a, b, c) = (q[i], q[(i + 1) % 4], q[(i + 2) % 4]);
                                (b.0 - a.0) * (c.1 - b.1) - (b.1 - a.1) * (c.0 - b.0)
                            })
                            .collect();
                        if crosses.iter().all(|s| *s >= -1e-9) || crosses.iter().all(|s| *s <= 1e-9) {
                            w.solid(&at, &[q[0], q[1], q[3], q[2]]);
                            add("SOLID");
                        } else {
                            tri_out(w, add, tris);
                        }
                    }
                } else if pts.len() <= 48 {
                    tri_out(w, add, triangulate(&pts));
                } else {
                    let q: Vec<Pt> = pts.iter().map(|p| xy(*p)).collect();
                    w.lwpolyline(&at, &q, true);
                    add("LWPOLYLINE");
                    *outlined += 1;
                }
            }
        }

        if ep.stroke {
            let (layer, aci) = layers.pick(w, &ep.ocg, ep.stroke_rgb);
            let (l, a, lwv, ls) = stroke_attrs(&layer, aci);
            let at = Attribs { layer: &l, aci: a, linetype: Some(lt), lineweight: lwv, ltscale: ls };
            if let Some(cb) = ep.clip {
                // PDFium gives 32-bit coordinates: a line drawn exactly on the clip edge can land a hair
                // outside it, so the box gets 0.001 pt of slack (32-bit error is about 0.0001 pt).
                let cb = (cb.0 - 0.001, cb.1 - 0.001, cb.2 + 0.001, cb.3 + 0.001);
                let mut segs: Vec<(Pt, Pt)> = pts.windows(2).map(|s| (s[0], s[1])).collect();
                if closed && pts.len() >= 3 {
                    segs.push((pts[pts.len() - 1], pts[0]));
                }
                let mut chains: Vec<Vec<Pt>> = vec![];
                for (a0, b0) in segs {
                    let Some((ca, cb2)) = clip_segment(a0, b0, cb) else { continue };
                    match chains.last_mut() {
                        Some(ch) if { let l = ch[ch.len() - 1]; (l.0 - ca.0).hypot(l.1 - ca.1) < 1e-4 } => ch.push(cb2),
                        _ => chains.push(vec![ca, cb2]),
                    }
                }
                for mut ch in chains {
                    if ch.len() == 2 {
                        w.line(&at, xy(ch[0]), xy(ch[1]));
                        add("LINE");
                    } else if ch.len() > 2 {
                        let (f, l) = (ch[0], ch[ch.len() - 1]);
                        let is_cl = (f.0 - l.0).hypot(f.1 - l.1) < 1e-4 && ch.len() >= 4;
                        if is_cl {
                            ch.pop();
                        }
                        let q: Vec<Pt> = ch.iter().map(|p| xy(*p)).collect();
                        w.lwpolyline(&at, &q, is_cl);
                        add("LWPOLYLINE");
                    }
                }
            } else if pts.len() == 2 {
                // A closed two-point path only retraces its line (A-B-A): a LINE, as the reference writes it.
                w.line(&at, xy(pts[0]), xy(pts[1]));
                add("LINE");
            } else {
                let q: Vec<Pt> = pts.iter().map(|p| xy(*p)).collect();
                w.lwpolyline(&at, &q, closed);
                add("LWPOLYLINE");
            }
        }
    }
}

/// Converts every page of a PDF: one .dwg (or .dxf) per page in `out_dir`, never overwriting.
/// `stem` is the name to use (the original file name without .pdf). `progress(page, pages)`.
pub fn convert(pdf: &Path, out_dir: &Path, stem: &str, o: &Options, tools: &Tools, progress: &mut dyn FnMut(usize, usize)) -> Value {
    CANCEL.store(false, std::sync::atomic::Ordering::SeqCst);
    let fail = |msg: String| json!({ "status": "error", "pageCount": 0, "pages": [], "warnings": [], "error": msg });
    let doc = match extract::Doc::open(&tools.pdfium, pdf) {
        Ok(d) => d,
        Err(e) => return fail(e),
    };
    let total = doc.page_count();
    if total == 0 {
        return fail("This PDF has no pages.".into());
    }
    let want_dwg = o.format != "dxf";
    if want_dwg && tools.dxf2dwg.is_none() {
        return fail("The DWG converter is missing from this build.".into());
    }
    if let Err(e) = std::fs::create_dir_all(out_dir) {
        return fail(format!("Could not make the output folder: {e}"));
    }
    let mut pages = vec![];
    for i in 0..total {
        if cancelled() {
            return json!({ "status": "cancelled", "pageCount": total, "pages": pages, "warnings": [], "error": "Stopped." });
        }
        progress(i + 1, total);
        let n = i + 1;
        let pg = match doc.page(i) {
            Ok(p) => p,
            Err(e) => {
                let mut r = page_json(n, "error", 0.0, 0.0, 0, "unreadable");
                r["error"] = json!(e);
                pages.push(r);
                continue;
            }
        };
        let (bytes, mut r) = page_to_dxf(pg, n, o);
        if cancelled() {
            return json!({ "status": "cancelled", "pageCount": total, "pages": pages, "warnings": [], "error": "Stopped." });
        }
        let Some(bytes) = bytes else {
            pages.push(r);
            continue;
        };
        let page_stem = if total == 1 { stem.to_string() } else { format!("{stem}_page{n}") };
        if !want_dwg || o.keep_dxf {
            let p = unique(out_dir, &page_stem, ".dxf");
            match std::fs::write(&p, &bytes) {
                Ok(_) => r["outputDxf"] = json!(p.to_string_lossy()),
                Err(e) => {
                    r["status"] = json!("error");
                    r["error"] = json!(format!("Could not save the DXF: {e}"));
                }
            }
        }
        if want_dwg {
            let dwg = unique(out_dir, &page_stem, ".dwg");
            match dxf_to_dwg(tools.dxf2dwg.as_ref().unwrap(), &bytes, &dwg) {
                Ok(warns) => {
                    if let Some(first) = warns.first() {
                        r["warnings"].as_array_mut().unwrap().push(json!(format!("LibreDWG noted {} warning(s): {first}", warns.len())));
                    }
                    r["outputDwg"] = json!(dwg.to_string_lossy());
                    if let Some(d2d) = &tools.dwg2dxf {
                        r["level1"] = level1(&bytes, &dwg, d2d);
                    }
                }
                Err(e) => {
                    r["status"] = json!("error");
                    r["error"] = json!(format!("The DWG could not be made: {e}"));
                }
            }
        }
        pages.push(r);
    }
    // Stopped while LibreDWG was writing a page: that's a cancel, not a failed page (the caller deletes what was made).
    if cancelled() {
        return json!({ "status": "cancelled", "pageCount": total, "pages": pages, "warnings": [], "error": "Stopped." });
    }
    let count = |s: &str| pages.iter().filter(|p| p["status"] == s).count();
    let (ok, raster) = (count("ok"), count("rejected_raster"));
    let status = if ok == total {
        "ok"
    } else if raster == total {
        "rejected_raster"
    } else if ok > 0 {
        "partial"
    } else {
        "error"
    };
    let error = pages.iter().find(|p| p["status"] != "ok").and_then(|p| p["error"].as_str()).map(str::to_string);
    let warnings: Vec<Value> = pages.iter().flat_map(|p| p["warnings"].as_array().cloned().unwrap_or_default()).collect();
    json!({ "status": status, "pageCount": total, "pages": pages, "warnings": warnings, "error": if status == "ok" { Value::Null } else { json!(error) } })
}

/// The PDF page as a JPEG (for the viewer's "Original" side), at most `max_px` on its long side.
pub fn render_page_jpeg(pdfium: &Path, pdf: &Path, index: usize, max_px: u32) -> Result<(Vec<u8>, usize, usize), String> {
    let doc = extract::Doc::open(pdfium, pdf)?;
    let (w, h, bgr, stride) = doc.render(index, max_px)?;
    drop(doc);
    let mut rgb = Vec::with_capacity(w * h * 3);
    for row in bgr.chunks(stride).take(h) {
        for px in row[..w * 4].chunks(4) {
            rgb.extend_from_slice(&[px[2], px[1], px[0]]);
        }
    }
    let mut out = Vec::new();
    jpeg_encoder::Encoder::new(&mut out, 88)
        .encode(&rgb, w as u16, h as u16, jpeg_encoder::ColorType::Rgb)
        .map_err(|e| e.to_string())?;
    Ok((out, w, h))
}

/// Light JSON for the in-app CAD viewer from a .dwg (read back with dwg2dxf) or a .dxf.
pub fn preview(file: &Path, dwg2dxf: Option<&Path>, max_entities: usize) -> Value {
    let is_dwg = file.extension().is_some_and(|e| e.eq_ignore_ascii_case("dwg"));
    let text = if is_dwg {
        let Some(t) = dwg2dxf else { return json!({ "ok": false, "error": "The DWG reader is missing from this build." }) };
        match dwg_to_dxf(t, file) {
            Ok(s) => s,
            Err(e) => return json!({ "ok": false, "error": e }),
        }
    } else {
        match std::fs::read(file) {
            Ok(b) => dxf::decode(&b),
            Err(e) => return json!({ "ok": false, "error": format!("Could not read the file: {e}") }),
        }
    };
    let d = dxf::read(&text);
    let lc = |n: &str| d.layers.iter().find(|l| l.0 == n).map(|l| l.1).unwrap_or(7);
    let (mut x0, mut y0, mut x1, mut y1) = (f64::MAX, f64::MAX, f64::MIN, f64::MIN);
    let mut grow = |x: f64, y: f64| {
        if x.is_finite() && y.is_finite() {
            x0 = x0.min(x);
            y0 = y0.min(y);
            x1 = x1.max(x);
            y1 = y1.max(y);
        }
    };
    let r3 = |v: f64| (v * 1000.0).round() / 1000.0;
    let mut ents = vec![];
    let mut per_layer: Vec<(String, usize)> = vec![];
    for e in d.ents.iter().take(max_entities) {
        let c = if e.color == 0 || e.color == 256 { lc(&e.layer) } else { e.color.abs() };
        let lt = e.linetype.to_uppercase();
        let dashed = matches!(lt.as_str(), "DASHED" | "HIDDEN" | "CENTER" | "CENTER2" | "DOT");
        let v = match &e.geo {
            dxf::Geo::Line(a, b) => {
                grow(a.0, a.1);
                grow(b.0, b.1);
                json!({ "t": "L", "l": e.layer, "c": c, "d": dashed, "p": [r3(a.0), r3(a.1), r3(b.0), r3(b.1)] })
            }
            dxf::Geo::Poly(p, cl) => {
                if p.len() < 2 {
                    continue;
                }
                p.iter().for_each(|q| grow(q.0, q.1));
                json!({ "t": "P", "l": e.layer, "c": c, "d": dashed, "cl": cl, "p": p.iter().flat_map(|q| [r3(q.0), r3(q.1)]).collect::<Vec<_>>() })
            }
            dxf::Geo::Circle(m, r) => {
                grow(m.0 - r, m.1 - r);
                grow(m.0 + r, m.1 + r);
                json!({ "t": "C", "l": e.layer, "c": c, "d": dashed, "p": [r3(m.0), r3(m.1), r3(*r)] })
            }
            dxf::Geo::Arc(m, r, s, en) => {
                grow(m.0 - r, m.1 - r);
                grow(m.0 + r, m.1 + r);
                json!({ "t": "A", "l": e.layer, "c": c, "d": dashed, "p": [r3(m.0), r3(m.1), r3(*r), (s * 100.0).round() / 100.0, (en * 100.0).round() / 100.0] })
            }
            dxf::Geo::Solid(v) => {
                // DXF SOLID vertex order 0,1,3,2 is the outline.
                let o = [v[0], v[1], v[3], v[2]];
                o.iter().for_each(|q| grow(q.0, q.1));
                json!({ "t": "S", "l": e.layer, "c": c, "p": o.iter().flat_map(|q| [r3(q.0), r3(q.1)]).collect::<Vec<_>>() })
            }
            dxf::Geo::Text { at, h, rot, wf, s } => {
                if s.is_empty() {
                    continue;
                }
                // Fit must include the whole label, not just its insertion point.
                let (len, r) = (s.chars().count() as f64 * h * wf * 0.9, rot.to_radians());
                grow(at.0, at.1);
                grow(at.0 + len * r.cos(), at.1 + len * r.sin());
                grow(at.0 - h * r.sin(), at.1 + h * r.cos());
                json!({ "t": "T", "l": e.layer, "c": c, "p": [r3(at.0), r3(at.1), r3(*h), (rot * 100.0).round() / 100.0, r3(*wf)], "s": s })
            }
        };
        match per_layer.iter_mut().find(|l| l.0 == e.layer) {
            Some(l) => l.1 += 1,
            None => per_layer.push((e.layer.clone(), 1)),
        }
        ents.push(v);
    }
    if x0 > x1 {
        (x0, y0, x1, y1) = (0.0, 0.0, 100.0, 100.0);
    }
    per_layer.sort();
    let mut used: Vec<i32> = ents.iter().filter_map(|e| e["c"].as_i64()).map(|c| c as i32).collect();
    used.extend(d.layers.iter().map(|l| l.1));
    used.push(7);
    used.sort();
    used.dedup();
    let pal = |dark: bool| -> Value { Value::Object(used.iter().map(|a| (a.to_string(), json!(aci_hex(*a, dark)))).collect()) };
    let unit = match d.insunits {
        1 => "in",
        2 => "ft",
        4 => "mm",
        5 => "cm",
        6 => "m",
        _ => "units",
    };
    json!({
        "ok": true,
        "source": if is_dwg { "DWG read back with LibreDWG" } else { "DXF" },
        "unit": unit,
        "bbox": [r3(x0), r3(y0), r3(x1), r3(y1)],
        "totalEntities": d.ents.len(),
        "shownEntities": ents.len(),
        "truncated": d.ents.len() > max_entities,
        "layers": per_layer.iter().map(|(n, c)| json!({ "name": n, "count": c, "aci": lc(n) })).collect::<Vec<_>>(),
        "paletteDark": pal(true),
        "paletteLight": pal(false),
        "entities": ents,
    })
}
