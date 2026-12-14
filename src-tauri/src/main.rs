// IHatePDF desktop shell (Tauri): serves dist/, owns the work folder, saving, and memory info.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod native;
mod heic;
mod cad;
mod share;
mod watchdog;
mod output;

use std::path::PathBuf;
use tauri::{Emitter, Manager, WebviewWindowBuilder};

pub fn save_dir(app: &tauri::AppHandle) -> PathBuf {
    let base = app.path().download_dir().unwrap_or_else(|_| std::env::temp_dir());
    let dir = base.join("IHatePDF");
    let _ = std::fs::create_dir_all(&dir);
    dir
}

/// Only files that really are inside Downloads/IHatePDF (resolved, so `..` or links can't point elsewhere).
#[tauri::command]
fn show_in_folder(app: tauri::AppHandle, file: String) {
    let (Ok(p), Ok(dir)) = (std::fs::canonicalize(&file), std::fs::canonicalize(save_dir(&app))) else { return };
    if p.is_file() && p.starts_with(&dir) {
        // canonicalize gives a \\?\ path, which Explorer doesn't take: strip it back to C:\...
        let plain = p.to_string_lossy().trim_start_matches(r"\\?\").to_string();
        // Explorer wants /select,"path" (quoting the whole argument, as .arg() does for paths with spaces, opens
        // Documents instead). Windows file names can't contain ", so the quoted path can't break out.
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            let _ = std::process::Command::new("explorer").raw_arg(format!("/select,\"{plain}\"")).spawn();
        }
    }
}

#[tauri::command]
fn mem_info(wd: tauri::State<watchdog::Watchdog>) -> serde_json::Value {
    wd.state()
}
#[tauri::command]
fn mem_ack(wd: tauri::State<watchdog::Watchdog>) {
    wd.ack();
}
#[tauri::command]
fn mem_jobs(wd: tauri::State<watchdog::Watchdog>, n: u32) {
    wd.set_jobs(n, watchdog::current_app_memory());
}

// Usage log / memory watchdog commands: ported next; no-ops keep the page working meanwhile.
#[tauri::command]
fn noop() {}
#[tauri::command]
fn log_info() -> serde_json::Value {
    serde_json::json!({ "enabled": false, "dir": null })
}
#[tauri::command]
fn log_set(_on: bool) -> bool {
    false
}

// The command list; builds with PDF to CAD add its commands.
macro_rules! handlers {
    ($($extra:path),*) => {
        tauri::generate_handler![
            show_in_folder,
            noop,
            log_info,
            log_set,
            mem_info,
            mem_ack,
            mem_jobs,
            output::out_create,
            output::out_write,
            output::out_close,
            output::out_save,
            output::out_discard,
            output::out_read,
            native::compress_pdf,
            native::run_tool,
            native::render_pdf,
            native::pdf_info,
            native::render_thumb,
            native::redact_pdf,
            native::pdf_probe,
            native::repair_pdf,
            native::strip_pdf_text,
            native::pdf_text_boxes,
            native::pdf_runs,
            native::pdf_texts,
            native::build_pptx,
            native::edit_apply,
            share::share_pick,
            share::share_describe,
            share::share_start,
            share::share_stop,
            share::share_set_minutes,
            heic::heic_to_jpeg,
            $($extra),*
        ]
    };
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.unminimize();
                let _ = w.set_focus();
            }
        }))
        .plugin(tauri_plugin_opener::init())
        .manage(share::Share::default())
        .manage(output::Outputs::default())
        .invoke_handler(handlers!(cad::cad_convert, cad::cad_preview, cad::cad_render, cad::cad_delete, cad::cad_cancel, cad::cad_save, cad::cad_open))
        .setup(|app| {
            output::clean_work_dir();
            let wd = watchdog::Watchdog::start(app.handle().clone());
            app.manage(wd.clone());
            let handle = app.handle().clone();
            let cfg = app.config().app.windows[0].clone();
            let win = WebviewWindowBuilder::from_config(app.handle(), &cfg)?
                .on_download(move |_wv, event| {
                    use tauri::webview::DownloadEvent::*;
                    match event {
                        Requested { url, destination } => {
                            let fallback = url.path_segments().and_then(|s| s.last()).unwrap_or("document").to_string();
                            let name = destination.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or(fallback);
                            *destination = output::unique_path(&save_dir(&handle), &name);
                            true
                        }
                        Finished { path, success, .. } => {
                            if let (true, Some(p)) = (success, path) {
                                let _ = handle.emit(
                                    "ihp:saved",
                                    serde_json::json!({ "name": p.file_name().map(|n| n.to_string_lossy().to_string()), "path": p }),
                                );
                            }
                            true
                        }
                        _ => true,
                    }
                })
                .on_page_load(move |_w, payload| {
                    if let tauri::webview::PageLoadEvent::Finished = payload.event() {
                        wd.page_loaded();
                    }
                })
                .build()?;
            win.show()?;
            Ok(())
        })
        .on_window_event(|w, e| {
            if let tauri::WindowEvent::CloseRequested { .. } = e {
                output::clean_work_dir();
                w.app_handle().exit(0);
            }
        })
        .run(tauri::generate_context!())
        .expect("IHatePDF failed to start");
}
