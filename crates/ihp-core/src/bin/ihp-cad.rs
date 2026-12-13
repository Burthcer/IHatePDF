//! Desktop test driver for the PDF to CAD converter.
//!   ihp-cad convert <pdf> <out_dir> [options-json]   -> result JSON
//!   ihp-cad dxf <pdf> <out.dxf> [options-json]       -> first page as DXF only (no LibreDWG)
//!   ihp-cad preview <file.dwg|dxf>                    -> viewer JSON (counts only)
//! Env: IHP_PDFIUM (pdfium.dll), IHP_LIBREDWG (folder with dxf2dwg / dwg2dxf).
use ihp_core::cad;
use std::path::{Path, PathBuf};

fn tools() -> cad::Tools {
    let pdfium = std::env::var("IHP_PDFIUM").map(PathBuf::from).unwrap_or_else(|_| PathBuf::from("pdfium.dll"));
    let dir = std::env::var("IHP_LIBREDWG").ok().map(PathBuf::from);
    let exe = |n: &str| dir.as_ref().map(|d| d.join(format!("{n}{}", std::env::consts::EXE_SUFFIX))).filter(|p| p.exists());
    cad::Tools { pdfium, dxf2dwg: exe("dxf2dwg"), dwg2dxf: exe("dwg2dxf") }
}

fn main() {
    let a: Vec<String> = std::env::args().collect();
    let opts = |i: usize| cad::Options::from_json(&a.get(i).and_then(|s| serde_json::from_str(s).ok()).unwrap_or_default());
    match a.get(1).map(String::as_str) {
        Some("convert") if a.len() >= 4 => {
            let pdf = Path::new(&a[2]);
            let stem = pdf.file_stem().unwrap().to_string_lossy().to_string();
            let r = cad::convert(pdf, Path::new(&a[3]), &stem, &opts(4), &tools(), &mut |_, _| {});
            println!("{}", serde_json::to_string_pretty(&r).unwrap());
            std::process::exit(if r["status"] == "ok" || r["status"] == "partial" { 0 } else { 1 });
        }
        Some("dxf") if a.len() >= 4 => {
            let doc = cad::extract::Doc::open(&tools().pdfium, Path::new(&a[2])).unwrap();
            let (bytes, r) = cad::page_to_dxf(doc.page(0).unwrap(), 1, &opts(4));
            if let Some(b) = bytes {
                std::fs::write(&a[3], b).unwrap();
            }
            println!("{}", serde_json::to_string_pretty(&r).unwrap());
        }
        Some("dump") if a.len() >= 5 => {
            // Paths with a point near (x, y) in paper mm: their segments (mm), clip, colour.
            let (x, y): (f64, f64) = (a[3].parse().unwrap(), a[4].parse().unwrap());
            let k = cad::geom::PT_TO_MM;
            let pg = cad::extract::Doc::open(&tools().pdfium, Path::new(&a[2])).unwrap().page(0).unwrap();
            for t in &pg.texts {
                if (t.x * k - x).abs() < 30.0 && (t.y * k - y).abs() < 1.0 {
                    println!("text {:?} at {:.2},{:.2} end {:.2},{:.2} h={:.3} a={:.1}", t.text, t.x * k, t.y * k, t.end_x * k, t.end_y * k, t.height, t.angle);
                }
            }
            for p in &pg.paths {
                let near = p.subpaths.iter().flatten().any(|s| match s {
                    cad::extract::Seg::M(q) | cad::extract::Seg::L(q) => (q.0 * k - x).abs() < 0.05 && (q.1 * k - y).abs() < 0.05,
                    _ => false,
                });
                if near {
                    let sp: Vec<String> = p.subpaths.iter().map(|s| format!("{:?}", s.iter().map(|g| match g {
                        cad::extract::Seg::M(q) => format!("m{:.3},{:.3}", q.0 * k, q.1 * k),
                        cad::extract::Seg::L(q) => format!("l{:.3},{:.3}", q.0 * k, q.1 * k),
                        cad::extract::Seg::C(_, _, q) => format!("c{:.3},{:.3}", q.0 * k, q.1 * k),
                        cad::extract::Seg::H => "h".into(),
                    }).collect::<Vec<_>>())).collect();
                    println!("stroke={} fill={} clip={:?} {}", p.stroke, p.fill, p.clip.map(|c| (c.0 * k, c.1 * k, c.2 * k, c.3 * k)), sp.join(" | "));
                }
            }
        }
        Some("render") if a.len() >= 4 => {
            let (jpg, w, h) = cad::render_page_jpeg(&tools().pdfium, Path::new(&a[2]), 0, 2400).unwrap();
            std::fs::write(&a[3], jpg).unwrap();
            println!("{w}x{h}");
        }
        Some("preview") if a.len() >= 3 => {
            let t = tools();
            let mut r = cad::preview(Path::new(&a[2]), t.dwg2dxf.as_deref(), 45000);
            r["entities"] = serde_json::json!(r["entities"].as_array().map(|e| e.len()));
            println!("{}", serde_json::to_string_pretty(&r).unwrap());
        }
        _ => eprintln!("usage: ihp-cad convert <pdf> <out_dir> [json] | dxf <pdf> <out.dxf> [json] | preview <file>"),
    }
}
