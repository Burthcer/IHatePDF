//! PDF to CAD commands. Converted files live in the app's own data
//! folder (cad/<id>/) so the history, preview and share keep working after a restart; the phone's
//! Downloads get a copy only when the user saves one.

use ihp_core::cad;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Emitter, Manager};

fn root(app: &AppHandle) -> Result<PathBuf, String> {
    let d = app.path().app_data_dir().map_err(|e| e.to_string())?.join("cad");
    std::fs::create_dir_all(&d).map_err(|e| e.to_string())?;
    Ok(d)
}

/// Only files inside the CAD folder (or inputs the app staged in its cache) are read or deleted.
fn inside(app: &AppHandle, p: &Path) -> Result<PathBuf, String> {
    let p = p.canonicalize().map_err(|_| "That file is no longer on this phone.".to_string())?;
    let mut ok = vec![root(app)?.canonicalize().map_err(|e| e.to_string())?];
    if let Ok(w) = crate::output::work_dir().canonicalize() {
        ok.push(w);
    }
    if let Ok(c) = app.path().app_cache_dir().and_then(|c| c.canonicalize().map_err(Into::into)) {
        ok.push(c);
    }
    if ok.iter().any(|r| p.starts_with(r)) {
        Ok(p)
    } else {
        Err("That file is outside the app.".into())
    }
}

/// PDFium and the LibreDWG programs: inside the APK on Android, next to the app on Windows.
#[cfg(target_os = "android")]
fn tools(_app: &AppHandle, lib_dir: &str) -> Result<cad::Tools, String> {
    let d = Path::new(lib_dir);
    let exe = |n: &str| Some(d.join(n)).filter(|p| p.exists());
    Ok(cad::Tools { pdfium: PathBuf::from("libpdfium.so"), dxf2dwg: exe("libdxf2dwg.so"), dwg2dxf: exe("libdwg2dxf.so") })
}
#[cfg(not(target_os = "android"))]
fn tools(app: &AppHandle, _lib_dir: &str) -> Result<cad::Tools, String> {
    let mut dirs: Vec<PathBuf> = app.path().resource_dir().map(|r| vec![r.join("resources").join("cad"), r.join("cad")]).unwrap_or_default();
    if let Some(d) = std::env::current_exe().ok().and_then(|e| e.parent().map(Path::to_path_buf)) {
        dirs.push(d.join("resources").join("cad"));
        dirs.push(d.join("../../resources/cad"));
    }
    let exe = |n: &str| dirs.iter().map(|d| d.join(n)).find(|p| p.exists());
    Ok(cad::Tools { pdfium: crate::native::pdfium_path(app)?, dxf2dwg: exe("dxf2dwg.exe"), dwg2dxf: exe("dwg2dxf.exe") })
}

/// Converts one PDF. `pdf` is a staged input; `name` the original file name. Emits `ihp:cad-progress`.
#[tauri::command]
pub async fn cad_convert(app: AppHandle, job: String, pdf: String, name: String, options: Value, lib_dir: String) -> Result<Value, String> {
    let src = inside(&app, Path::new(&pdf))?;
    let id = uuid::Uuid::new_v4().to_string();
    let dir = root(&app)?.join(&id);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let stem = Path::new(&name).file_stem().map(|s| s.to_string_lossy().to_string()).filter(|s| !s.trim().is_empty()).unwrap_or_else(|| "drawing".into());
    let opts = cad::Options::from_json(&options);
    let t = tools(&app, &lib_dir)?;
    let (d2, app2) = (dir.clone(), app.clone());
    let r = tauri::async_runtime::spawn_blocking(move || {
        // Kept next to the results for the "Original" side of the viewer.
        let _ = std::fs::copy(&src, d2.join("source.pdf"));
        cad::convert(&src, &d2, &stem, &opts, &t, &mut |p, n| {
            let _ = app2.emit("ihp:cad-progress", json!({ "job": job, "page": p, "pages": n }));
        })
    })
    .await
    .map_err(|e| e.to_string())?;
    let mut r = r;
    if r["status"] == "cancelled" {
        // Nothing half-made is kept.
        let _ = std::fs::remove_dir_all(&dir);
    }
    r["id"] = json!(id);
    r["dir"] = json!(dir.to_string_lossy());
    Ok(r)
}

#[tauri::command]
pub async fn cad_preview(app: AppHandle, file: String, lib_dir: String) -> Result<Value, String> {
    let f = inside(&app, Path::new(&file))?;
    let t = tools(&app, &lib_dir)?;
    tauri::async_runtime::spawn_blocking(move || cad::preview(&f, t.dwg2dxf.as_deref(), 60000)).await.map_err(|e| e.to_string())
}

/// The page as a JPEG data URL plus its size in pixels.
#[tauri::command]
pub async fn cad_render(app: AppHandle, pdf: String, page: usize, max_px: u32) -> Result<Value, String> {
    use base64::Engine;
    let f = inside(&app, Path::new(&pdf))?;
    let pdfium = tools(&app, "")?.pdfium;
    let (jpg, w, h) = tauri::async_runtime::spawn_blocking(move || cad::render_page_jpeg(&pdfium, &f, page.saturating_sub(1), max_px.clamp(256, 4096)))
        .await
        .map_err(|e| e.to_string())??;
    Ok(json!({ "url": format!("data:image/jpeg;base64,{}", base64::engine::general_purpose::STANDARD.encode(jpg)), "width": w, "height": h }))
}

/// Stops the running conversion (between objects and pages; LibreDWG is killed). The command returns
/// at once; `cad_convert` then finishes with status "cancelled".
#[tauri::command]
pub fn cad_cancel() {
    cad::cancel();
}

/// Deletes one converted item (its folder in cad/).
#[tauri::command]
pub fn cad_delete(app: AppHandle, dir: String) -> Result<(), String> {
    let d = inside(&app, Path::new(&dir))?;
    let history = root(&app)?.canonicalize().map_err(|e| e.to_string())?;
    // `inside` also accepts the work and cache folders (inputs); only one history item may be deleted.
    if d.parent() != Some(history.as_path()) {
        return Err("That is not a converted drawing.".into());
    }
    std::fs::remove_dir_all(d).map_err(|e| e.to_string())
}

/// PC: a copy in Downloads/IHatePDF (the phone does this through Kotlin). Returns the saved path.
#[cfg(not(target_os = "android"))]
#[tauri::command]
pub fn cad_save(app: AppHandle, file: String, name: String) -> Result<String, String> {
    let from = inside(&app, Path::new(&file))?;
    let dir = app.path().download_dir().map_err(|e| e.to_string())?.join("IHatePDF");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let name = Path::new(&name).file_name().ok_or("No file name.")?.to_string_lossy().to_string();
    let (stem, ext) = name.rsplit_once('.').map(|(a, b)| (a.to_string(), format!(".{b}"))).unwrap_or((name.clone(), String::new()));
    // Never overwrites: name, name (1), name (2)…
    let to = std::iter::once(dir.join(&name)).chain((1..).map(|i| dir.join(format!("{stem} ({i}){ext}")))).find(|p| !p.exists()).unwrap();
    std::fs::copy(from, &to).map_err(|e| e.to_string())?;
    Ok(to.to_string_lossy().to_string())
}

/// PC: opens a converted file with the program Windows has for it.
#[cfg(not(target_os = "android"))]
#[tauri::command]
pub fn cad_open(app: AppHandle, file: String) -> Result<(), String> {
    let f = inside(&app, Path::new(&file))?;
    // Windows runs whatever program the file type says, so only drawings and PDFs.
    if !f.extension().is_some_and(|x| ["dwg", "dxf", "pdf"].iter().any(|ok| x.eq_ignore_ascii_case(ok))) {
        return Err("Only DWG, DXF and PDF files can be opened.".into());
    }
    let shown = f.to_string_lossy().trim_start_matches(r"\\?\").to_string();
    std::process::Command::new("explorer").arg(shown).spawn().map(|_| ()).map_err(|e| e.to_string())
}
