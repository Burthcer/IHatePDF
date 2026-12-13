//! Reads a PDF page's vector paths, text runs and images with PDFium (page objects, the same data the
//! reference pdfminer device captured): object matrices and Form XObjects composed, /Rotate applied,
//! rectangular clips as boxes, OCG layer names from `/OC` marked content.
//!
//! pdfium-render does not expose marked content, so this binds the PDFium library directly.
// ponytail: own lock, not pdfium-render's; the CAD screen must not render with pdfium-render while converting.

use super::geom::{BBox, Pt, Rgb};
use libloading::Library;
use std::ffi::{c_char, c_double, c_float, c_int, c_uint, c_ulong, c_void};
use std::path::Path;
use std::sync::{Mutex, OnceLock};

type H = *mut c_void;

#[repr(C)]
#[derive(Default, Clone, Copy)]
struct FsMatrix {
    a: f32,
    b: f32,
    c: f32,
    d: f32,
    e: f32,
    f: f32,
}
#[repr(C)]
#[derive(Default)]
struct FsQuad {
    p: [f32; 8],
}
#[repr(C)]
#[derive(Default)]
struct FsRect {
    left: f32,
    top: f32,
    right: f32,
    bottom: f32,
}

macro_rules! api {
    ($($name:ident: fn($($a:ty),*) -> $r:ty;)*) => {
        #[allow(non_snake_case)]
        struct Api { _lib: Library, $($name: unsafe extern "C" fn($($a),*) -> $r,)* }
        impl Api {
            #[allow(non_snake_case)]
            fn load(path: &Path) -> Result<Api, String> {
                unsafe {
                    let lib = Library::new(path).map_err(|e| format!("PDFium not found: {e}"))?;
                    $(let $name = *lib.get::<unsafe extern "C" fn($($a),*) -> $r>(concat!(stringify!($name), "\0").as_bytes())
                        .map_err(|e| format!("PDFium is missing {}: {e}", stringify!($name)))?;)*
                    Ok(Api { _lib: lib, $($name,)* })
                }
            }
        }
    };
}

api! {
    FPDF_InitLibrary: fn() -> ();
    FPDF_LoadMemDocument64: fn(*const c_void, usize, *const c_char) -> H;
    FPDF_CloseDocument: fn(H) -> ();
    FPDF_GetPageCount: fn(H) -> c_int;
    FPDF_GetLastError: fn() -> c_ulong;
    FPDF_LoadPage: fn(H, c_int) -> H;
    FPDF_ClosePage: fn(H) -> ();
    FPDFPage_GetRotation: fn(H) -> c_int;
    FPDFPage_GetMediaBox: fn(H, *mut c_float, *mut c_float, *mut c_float, *mut c_float) -> c_int;
    FPDFPage_GetCropBox: fn(H, *mut c_float, *mut c_float, *mut c_float, *mut c_float) -> c_int;
    FPDFPage_CountObjects: fn(H) -> c_int;
    FPDFPage_GetObject: fn(H, c_int) -> H;
    FPDFPageObj_GetType: fn(H) -> c_int;
    FPDFPageObj_GetMatrix: fn(H, *mut FsMatrix) -> c_int;
    FPDFFormObj_CountObjects: fn(H) -> c_int;
    FPDFFormObj_GetObject: fn(H, c_ulong) -> H;
    FPDFPath_CountSegments: fn(H) -> c_int;
    FPDFPath_GetPathSegment: fn(H, c_int) -> H;
    FPDFPathSegment_GetPoint: fn(H, *mut c_float, *mut c_float) -> c_int;
    FPDFPathSegment_GetType: fn(H) -> c_int;
    FPDFPathSegment_GetClose: fn(H) -> c_int;
    FPDFPath_GetDrawMode: fn(H, *mut c_int, *mut c_int) -> c_int;
    FPDFPageObj_GetStrokeColor: fn(H, *mut c_uint, *mut c_uint, *mut c_uint, *mut c_uint) -> c_int;
    FPDFPageObj_GetFillColor: fn(H, *mut c_uint, *mut c_uint, *mut c_uint, *mut c_uint) -> c_int;
    FPDFPageObj_GetStrokeWidth: fn(H, *mut c_float) -> c_int;
    FPDFPageObj_GetDashCount: fn(H) -> c_int;
    FPDFPageObj_GetDashArray: fn(H, *mut c_float, usize) -> c_int;
    FPDFPageObj_GetClipPath: fn(H) -> H;
    FPDFClipPath_CountPaths: fn(H) -> c_int;
    FPDFClipPath_CountPathSegments: fn(H, c_int) -> c_int;
    FPDFClipPath_GetPathSegment: fn(H, c_int, c_int) -> H;
    FPDFPageObj_CountMarks: fn(H) -> c_int;
    FPDFPageObj_GetMark: fn(H, c_ulong) -> H;
    FPDFPageObjMark_GetName: fn(H, *mut u16, c_ulong, *mut c_ulong) -> c_int;
    FPDFPageObjMark_GetParamStringValue: fn(H, *const c_char, *mut u16, c_ulong, *mut c_ulong) -> c_int;
    FPDFTextObj_GetFontSize: fn(H, *mut c_float) -> c_int;
    FPDFPageObj_GetRotatedBounds: fn(H, *mut FsQuad) -> c_int;
    FPDFTextObj_GetTextRenderMode: fn(H) -> c_int;
    FPDFText_LoadPage: fn(H) -> H;
    FPDFText_ClosePage: fn(H) -> ();
    FPDFText_CountChars: fn(H) -> c_int;
    FPDFText_GetUnicode: fn(H, c_int) -> c_uint;
    FPDFText_GetTextObject: fn(H, c_int) -> H;
    FPDFText_IsGenerated: fn(H, c_int) -> c_int;
    FPDFText_GetCharOrigin: fn(H, c_int, *mut c_double, *mut c_double) -> c_int;
    FPDFText_GetLooseCharBox: fn(H, c_int, *mut FsRect) -> c_int;
    FPDF_GetPageWidthF: fn(H) -> c_float;
    FPDF_GetPageHeightF: fn(H) -> c_float;
    FPDFBitmap_Create: fn(c_int, c_int, c_int) -> H;
    FPDFBitmap_FillRect: fn(H, c_int, c_int, c_int, c_int, c_ulong) -> c_int;
    FPDFBitmap_GetBuffer: fn(H) -> *mut c_void;
    FPDFBitmap_GetStride: fn(H) -> c_int;
    FPDFBitmap_Destroy: fn(H) -> ();
    FPDF_RenderPageBitmap: fn(H, H, c_int, c_int, c_int, c_int, c_int, c_int) -> ();
}

unsafe impl Send for Api {}
unsafe impl Sync for Api {}

static API: OnceLock<Result<Api, String>> = OnceLock::new();
static LOCK: Mutex<()> = Mutex::new(());

fn api(dll: &Path) -> Result<&'static Api, String> {
    API.get_or_init(|| {
        let a = Api::load(dll)?;
        unsafe { (a.FPDF_InitLibrary)() }; // no-op when pdfium-render already did it
        Ok(a)
    })
    .as_ref()
    .map_err(|e| e.clone())
}

#[derive(Clone, Debug)]
pub enum Seg {
    M(Pt),
    L(Pt),
    C(Pt, Pt, Pt),
    H,
}

pub struct PathItem {
    pub subpaths: Vec<Vec<Seg>>,
    pub stroke: bool,
    pub fill: bool,
    pub stroke_rgb: Rgb,
    pub fill_rgb: Rgb,
    pub linewidth_pt: f64,
    pub dash: Vec<f64>,
    pub ctm_scale: f64,
    pub ocg: Option<String>,
    pub clip: Option<BBox>,
}

pub struct TextItem {
    pub text: String,
    pub x: f64,
    pub y: f64,
    pub height: f64,
    pub angle: f64,
    pub rgb: Rgb,
    pub ocg: Option<String>,
    pub clip: Option<BBox>,
    pub end_x: f64,
    pub end_y: f64,
}

pub struct PageData {
    pub width_pt: f64,
    pub height_pt: f64,
    pub rotation: i32,
    pub paths: Vec<PathItem>,
    pub texts: Vec<TextItem>,
    /// (width, height) in pt of each raster image's bounding box.
    pub images: Vec<(f64, f64)>,
    pub total_chars: usize,
    pub ocg_seen: Vec<String>,
}

/// 2D affine matrix [a b c d e f] in PDF row-vector convention.
#[derive(Clone, Copy, Debug)]
pub struct M(pub f64, pub f64, pub f64, pub f64, pub f64, pub f64);
impl M {
    pub const ID: M = M(1.0, 0.0, 0.0, 1.0, 0.0, 0.0);
    /// `self` then `o` (p * self * o).
    pub fn then(self, o: M) -> M {
        M(
            self.0 * o.0 + self.1 * o.2,
            self.0 * o.1 + self.1 * o.3,
            self.2 * o.0 + self.3 * o.2,
            self.2 * o.1 + self.3 * o.3,
            self.4 * o.0 + self.5 * o.2 + o.4,
            self.4 * o.1 + self.5 * o.3 + o.5,
        )
    }
    pub fn apply(&self, p: Pt) -> Pt {
        (self.0 * p.0 + self.2 * p.1 + self.4, self.1 * p.0 + self.3 * p.1 + self.5)
    }
}

pub struct Doc {
    api: &'static Api,
    handle: H,
    _data: Vec<u8>,
    _guard: std::sync::MutexGuard<'static, ()>,
}

impl Drop for Doc {
    fn drop(&mut self) {
        unsafe { (self.api.FPDF_CloseDocument)(self.handle) }
    }
}

impl Doc {
    pub fn open(dll: &Path, pdf: &Path) -> Result<Doc, String> {
        let api = api(dll)?;
        let data = std::fs::read(pdf).map_err(|e| format!("Could not read the PDF: {e}"))?;
        let guard = LOCK.lock().unwrap_or_else(|p| p.into_inner());
        let handle = unsafe { (api.FPDF_LoadMemDocument64)(data.as_ptr() as *const c_void, data.len(), std::ptr::null()) };
        if handle.is_null() {
            let code = unsafe { (api.FPDF_GetLastError)() };
            return Err(match code {
                4 => "This PDF is password-protected. Remove the password first, then try again.".into(),
                _ => "This file could not be read as a PDF (it may be damaged).".into(),
            });
        }
        Ok(Doc { api, handle, _data: data, _guard: guard })
    }

    pub fn page_count(&self) -> usize {
        unsafe { (self.api.FPDF_GetPageCount)(self.handle).max(0) as usize }
    }

    /// Page as shown (rotation applied) at most `max_px` on its long side: (width, height, BGRx bytes, stride).
    pub fn render(&self, index: usize, max_px: u32) -> Result<(usize, usize, Vec<u8>, usize), String> {
        let a = self.api;
        unsafe {
            let page = (a.FPDF_LoadPage)(self.handle, index as c_int);
            if page.is_null() {
                return Err(format!("Page {} could not be read.", index + 1));
            }
            let (pw, ph) = ((a.FPDF_GetPageWidthF)(page) as f64, (a.FPDF_GetPageHeightF)(page) as f64);
            let s = max_px as f64 / pw.max(ph).max(1.0);
            let (w, h) = (((pw * s).round() as c_int).max(1), ((ph * s).round() as c_int).max(1));
            let bmp = (a.FPDFBitmap_Create)(w, h, 0);
            if bmp.is_null() {
                (a.FPDF_ClosePage)(page);
                return Err("Not enough memory to draw the page.".into());
            }
            (a.FPDFBitmap_FillRect)(bmp, 0, 0, w, h, 0xFFFF_FFFF);
            (a.FPDF_RenderPageBitmap)(bmp, page, 0, 0, w, h, 0, 0x01); // FPDF_ANNOT
            let stride = (a.FPDFBitmap_GetStride)(bmp) as usize;
            let buf = std::slice::from_raw_parts((a.FPDFBitmap_GetBuffer)(bmp) as *const u8, stride * h as usize).to_vec();
            (a.FPDFBitmap_Destroy)(bmp);
            (a.FPDF_ClosePage)(page);
            Ok((w as usize, h as usize, buf, stride))
        }
    }

    pub fn page(&self, index: usize) -> Result<PageData, String> {
        let a = self.api;
        unsafe {
            let page = (a.FPDF_LoadPage)(self.handle, index as c_int);
            if page.is_null() {
                return Err(format!("Page {} could not be read.", index + 1));
            }
            let r = read_page(a, page);
            (a.FPDF_ClosePage)(page);
            r
        }
    }
}

fn utf16(buf: &[u16]) -> String {
    let end = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
    String::from_utf16_lossy(&buf[..end])
}

unsafe fn mark_ocg(a: &Api, obj: H) -> Option<String> {
    let n = (a.FPDFPageObj_CountMarks)(obj);
    for i in (0..n.max(0)).rev() {
        let mark = (a.FPDFPageObj_GetMark)(obj, i as c_ulong);
        if mark.is_null() {
            continue;
        }
        let mut buf = [0u16; 64];
        let mut len: c_ulong = 0;
        if (a.FPDFPageObjMark_GetName)(mark, buf.as_mut_ptr(), (buf.len() * 2) as c_ulong, &mut len) == 0 || utf16(&buf) != "OC" {
            continue;
        }
        let key = c"Name";
        let mut need: c_ulong = 0;
        if (a.FPDFPageObjMark_GetParamStringValue)(mark, key.as_ptr(), std::ptr::null_mut(), 0, &mut need) == 0 || need < 2 {
            continue;
        }
        let mut v = vec![0u16; (need as usize).div_ceil(2)];
        if (a.FPDFPageObjMark_GetParamStringValue)(mark, key.as_ptr(), v.as_mut_ptr(), need, &mut need) != 0 {
            return Some(utf16(&v));
        }
    }
    None
}

unsafe fn matrix(a: &Api, obj: H) -> M {
    let mut m = FsMatrix::default();
    if (a.FPDFPageObj_GetMatrix)(obj, &mut m) == 0 {
        return M::ID;
    }
    M(m.a as f64, m.b as f64, m.c as f64, m.d as f64, m.e as f64, m.f as f64)
}

unsafe fn seg_point(a: &Api, s: H) -> Pt {
    let (mut x, mut y) = (0f32, 0f32);
    (a.FPDFPathSegment_GetPoint)(s, &mut x, &mut y);
    (x as f64, y as f64)
}

unsafe fn rgb(f: unsafe extern "C" fn(H, *mut c_uint, *mut c_uint, *mut c_uint, *mut c_uint) -> c_int, obj: H) -> Rgb {
    let (mut r, mut g, mut b, mut al) = (0, 0, 0, 0);
    if f(obj, &mut r, &mut g, &mut b, &mut al) == 0 {
        return (0, 0, 0);
    }
    (r.min(255) as u8, g.min(255) as u8, b.min(255) as u8)
}

/// Bounding box of every clip path (control points included), intersected, in the object's parent space.
unsafe fn clip_box(a: &Api, obj: H, parent: M) -> Option<BBox> {
    let clip = (a.FPDFPageObj_GetClipPath)(obj);
    if clip.is_null() {
        return None;
    }
    let mut out: Option<BBox> = None;
    for p in 0..(a.FPDFClipPath_CountPaths)(clip).max(0) {
        let n = (a.FPDFClipPath_CountPathSegments)(clip, p);
        if n <= 0 {
            continue;
        }
        let (mut x0, mut y0, mut x1, mut y1) = (f64::MAX, f64::MAX, f64::MIN, f64::MIN);
        for i in 0..n {
            let q = parent.apply(seg_point(a, (a.FPDFClipPath_GetPathSegment)(clip, p, i)));
            x0 = x0.min(q.0);
            y0 = y0.min(q.1);
            x1 = x1.max(q.0);
            y1 = y1.max(q.1);
        }
        out = Some(match out {
            None => (x0, y0, x1, y1),
            Some(b) => (b.0.max(x0), b.1.max(y0), b.2.min(x1), b.3.min(y1)),
        });
    }
    out
}

struct Ctx {
    ocg: Option<String>,
    clip: Option<BBox>,
    m: M,
    parent: M,
}

/// Raw items in unrotated page space; rotation is applied afterwards.
struct Raw {
    paths: Vec<PathItem>,
    texts: Vec<(H, Ctx, Rgb, f64)>, // object, context, colour, font size
    images: Vec<[Pt; 4]>,
    /// Path points read so far, and objects visited (for the memory cap and Cancel).
    points: usize,
    objects: usize,
    stop: Option<String>,
}

/// Memory cap. Measured: a 4x-dense A0 stress sheet (~400k points, 86,694 entities) peaks at 189 MB in
/// the converter plus 132 MB in LibreDWG. 1 million points (~800 MB worst case) is far beyond a real A0
/// civil sheet; past it the page is refused instead of risking an out-of-memory crash on the phone.
pub const MAX_POINTS: usize = 1_000_000;

unsafe fn walk(a: &Api, obj: H, parent: M, parent_ocg: &Option<String>, raw: &mut Raw) {
    if raw.stop.is_some() {
        return;
    }
    raw.objects += 1;
    if raw.objects % 4096 == 0 && super::cancelled() {
        raw.stop = Some("Stopped.".into());
        return;
    }
    let m = matrix(a, obj).then(parent);
    let ocg = mark_ocg(a, obj).or_else(|| parent_ocg.clone());
    match (a.FPDFPageObj_GetType)(obj) {
        1 => {
            let mode = (a.FPDFTextObj_GetTextRenderMode)(obj);
            if mode == 3 {
                return; // invisible text (OCR layers)
            }
            let c = if mode == 1 { rgb(a.FPDFPageObj_GetStrokeColor, obj) } else { rgb(a.FPDFPageObj_GetFillColor, obj) };
            let mut fs = 1f32;
            (a.FPDFTextObj_GetFontSize)(obj, &mut fs);
            let clip = clip_box(a, obj, parent);
            raw.texts.push((obj, Ctx { ocg, clip, m, parent }, c, fs as f64));
        }
        2 => {
            let (mut fill, mut stroke) = (0, 0);
            (a.FPDFPath_GetDrawMode)(obj, &mut fill, &mut stroke);
            if fill == 0 && stroke == 0 {
                return;
            }
            let mut subs: Vec<Vec<Seg>> = Vec::new();
            let mut cur: Vec<Seg> = Vec::new();
            let n = (a.FPDFPath_CountSegments)(obj);
            raw.points += n.max(0) as usize;
            if raw.points > MAX_POINTS {
                raw.stop = Some("This page is too complex to convert on a phone (more than a million points). Split the PDF or convert it on a computer.".into());
                return;
            }
            let mut i = 0;
            while i < n {
                let s = (a.FPDFPath_GetPathSegment)(obj, i);
                let p = m.apply(seg_point(a, s));
                let mut close = (a.FPDFPathSegment_GetClose)(s) != 0;
                match (a.FPDFPathSegment_GetType)(s) {
                    2 => {
                        if !cur.is_empty() {
                            subs.push(std::mem::take(&mut cur));
                        }
                        cur.push(Seg::M(p));
                    }
                    1 if i + 2 < n => {
                        let s2 = (a.FPDFPath_GetPathSegment)(obj, i + 1);
                        let s3 = (a.FPDFPath_GetPathSegment)(obj, i + 2);
                        close = (a.FPDFPathSegment_GetClose)(s3) != 0;
                        if cur.is_empty() {
                            cur.push(Seg::M(p)); // never happens in valid paths
                        }
                        cur.push(Seg::C(p, m.apply(seg_point(a, s2)), m.apply(seg_point(a, s3))));
                        i += 2;
                    }
                    _ => {
                        if cur.is_empty() {
                            cur.push(Seg::M(p));
                        } else {
                            cur.push(Seg::L(p));
                        }
                    }
                }
                if close && !cur.is_empty() {
                    cur.push(Seg::H);
                }
                i += 1;
            }
            if !cur.is_empty() {
                subs.push(cur);
            }
            if subs.is_empty() {
                return;
            }
            let det = (m.0 * m.3 - m.1 * m.2).abs();
            let ctm_scale = if det > 1e-12 { det.sqrt() } else { 1.0 };
            let mut w = 0f32;
            (a.FPDFPageObj_GetStrokeWidth)(obj, &mut w);
            let dn = (a.FPDFPageObj_GetDashCount)(obj).max(0) as usize;
            let mut dash = vec![0f32; dn];
            if dn > 0 && (a.FPDFPageObj_GetDashArray)(obj, dash.as_mut_ptr(), dn) == 0 {
                dash.clear();
            }
            raw.paths.push(PathItem {
                subpaths: subs,
                stroke: stroke != 0,
                fill: fill != 0,
                stroke_rgb: rgb(a.FPDFPageObj_GetStrokeColor, obj),
                fill_rgb: rgb(a.FPDFPageObj_GetFillColor, obj),
                linewidth_pt: w as f64 * ctm_scale,
                dash: dash.iter().map(|&v| v as f64).collect(),
                ctm_scale,
                ocg,
                clip: clip_box(a, obj, parent),
            });
        }
        3 => raw.images.push([m.apply((0.0, 0.0)), m.apply((1.0, 0.0)), m.apply((1.0, 1.0)), m.apply((0.0, 1.0))]),
        5 => {
            for k in 0..(a.FPDFFormObj_CountObjects)(obj).max(0) {
                let child = (a.FPDFFormObj_GetObject)(obj, k as c_ulong);
                if !child.is_null() {
                    walk(a, child, m, &ocg, raw);
                }
            }
        }
        _ => {}
    }
}

unsafe fn read_page(a: &Api, page: H) -> Result<PageData, String> {
    let (mut l, mut b, mut r, mut t) = (0f32, 0f32, 612f32, 792f32);
    (a.FPDFPage_GetMediaBox)(page, &mut l, &mut b, &mut r, &mut t);
    let media = (l as f64, b as f64, r as f64, t as f64);
    let (mut cl, mut cb, mut cr, mut ct) = (l, b, r, t);
    if (a.FPDFPage_GetCropBox)(page, &mut cl, &mut cb, &mut cr, &mut ct) == 0 {
        (cl, cb, cr, ct) = (l, b, r, t);
    }
    let (raw_w, raw_h) = ((cr - cl).abs() as f64, (ct - cb).abs() as f64);
    let rotation = ((a.FPDFPage_GetRotation)(page).rem_euclid(4)) * 90;
    // The same page transform pdfminer applies for /Rotate (built from the MediaBox).
    let (x0, y0, x1, y1) = media;
    let rot = match rotation {
        90 => M(0.0, -1.0, 1.0, 0.0, -y0, x1),
        180 => M(-1.0, 0.0, 0.0, -1.0, x1, y1),
        270 => M(0.0, 1.0, -1.0, 0.0, y1, -x0),
        _ => M(1.0, 0.0, 0.0, 1.0, -x0, -y0),
    };
    let (width_pt, height_pt) = if rotation == 90 || rotation == 270 { (raw_h, raw_w) } else { (raw_w, raw_h) };

    let mut raw = Raw { paths: vec![], texts: vec![], images: vec![], points: 0, objects: 0, stop: None };
    for i in 0..(a.FPDFPage_CountObjects)(page).max(0) {
        let o = (a.FPDFPage_GetObject)(page, i);
        if !o.is_null() {
            walk(a, o, M::ID, &None, &mut raw);
        }
    }
    if let Some(why) = raw.stop {
        return Err(why);
    }

    let rbox = |bx: Option<BBox>| {
        bx.map(|b| {
            let p = rot.apply((b.0, b.1));
            let q = rot.apply((b.2, b.3));
            (p.0.min(q.0), p.1.min(q.1), p.0.max(q.0), p.1.max(q.1))
        })
    };
    let rp = |p: Pt| rot.apply(p);
    let mut ocg_seen: Vec<String> = Vec::new();
    let mut seen = |o: &Option<String>| {
        if let Some(n) = o {
            if !ocg_seen.contains(n) {
                ocg_seen.push(n.clone());
            }
        }
    };

    let mut paths = Vec::with_capacity(raw.paths.len());
    for mut p in raw.paths {
        for sp in &mut p.subpaths {
            for s in sp.iter_mut() {
                *s = match *s {
                    Seg::M(a) => Seg::M(rp(a)),
                    Seg::L(a) => Seg::L(rp(a)),
                    Seg::C(a, b, c) => Seg::C(rp(a), rp(b), rp(c)),
                    Seg::H => Seg::H,
                };
            }
        }
        p.clip = rbox(p.clip);
        seen(&p.ocg);
        paths.push(p);
    }

    let images = raw
        .images
        .iter()
        .map(|c| {
            let xs = c.iter().map(|p| rp(*p).0);
            let ys = c.iter().map(|p| rp(*p).1);
            let (mnx, mxx) = xs.fold((f64::MAX, f64::MIN), |(a, b), v| (a.min(v), b.max(v)));
            let (mny, mxy) = ys.fold((f64::MAX, f64::MIN), |(a, b), v| (a.min(v), b.max(v)));
            (mxx - mnx, mxy - mny)
        })
        .collect();

    // Text: characters per text object from PDFium's text page, split into runs like the reference
    // (a gap over 1.6 em starts a new run, a gap over 0.22 em becomes a space).
    let mut texts = Vec::new();
    let mut total_chars = 0;
    if !raw.texts.is_empty() {
        let tp = (a.FPDFText_LoadPage)(page);
        let mut by_obj: std::collections::HashMap<usize, Vec<(char, Pt, FsRect)>> = std::collections::HashMap::new();
        if !tp.is_null() {
            let n = (a.FPDFText_CountChars)(tp);
            let mut i = 0;
            while i < n {
                if (a.FPDFText_IsGenerated)(tp, i) == 1 {
                    i += 1;
                    continue;
                }
                let obj = (a.FPDFText_GetTextObject)(tp, i);
                let mut u = (a.FPDFText_GetUnicode)(tp, i);
                // UTF-16 surrogate pairs come as two characters.
                if (0xD800..0xDC00).contains(&u) && i + 1 < n {
                    let lo = (a.FPDFText_GetUnicode)(tp, i + 1);
                    if (0xDC00..0xE000).contains(&lo) {
                        u = 0x10000 + ((u - 0xD800) << 10) + (lo - 0xDC00);
                    }
                }
                let ch = char::from_u32(u).unwrap_or('\u{FFFD}');
                let (mut x, mut y) = (0.0, 0.0);
                (a.FPDFText_GetCharOrigin)(tp, i, &mut x, &mut y);
                let mut bx = FsRect::default();
                (a.FPDFText_GetLooseCharBox)(tp, i, &mut bx);
                if !obj.is_null() && ch != '\0' {
                    by_obj.entry(obj as usize).or_default().push((ch, (x, y), bx));
                }
                i += if u >= 0x10000 { 2 } else { 1 };
            }
            (a.FPDFText_ClosePage)(tp);
        }
        for (obj, ctx, color, fs) in raw.texts {
            let Some(chars) = by_obj.get(&(obj as usize)) else { continue };
            let tm = ctx.m.then(rot);
            let scale_y = tm.2.hypot(tm.3);
            let scale_x = tm.0.hypot(tm.1);
            let mut height = fs.abs() * scale_y;
            if height < 0.05 {
                height = fs.abs() * scale_x;
            }
            let angle = super::geom::py_mod(tm.1.atan2(tm.0).to_degrees(), 360.0);
            let em = (fs.abs() * scale_x).max(1e-6);
            let u = (angle.to_radians().cos(), angle.to_radians().sin());
            let clip = rbox(ctx.clip);
            seen(&ctx.ocg);
            // Advance of a character along the baseline, exact from its loose box: the box is the
            // char's [0, advance] x [descent, ascent] rectangle turned by the text angle, and the nearest
            // and farthest corners of its axis-aligned bounds, measured along the baseline from the
            // origin, are -sc*h and w + sc*h, so their sum is the advance w for any angle.
            let advance = |o: Pt, b: &FsRect| {
                let cs = [(b.left, b.top), (b.right, b.top), (b.left, b.bottom), (b.right, b.bottom)];
                let pr: Vec<f64> = cs
                    .iter()
                    .map(|&(x, y)| {
                        let q = rp((x as f64, y as f64));
                        (q.0 - o.0) * u.0 + (q.1 - o.1) * u.1
                    })
                    .collect();
                (pr.iter().cloned().fold(f64::MIN, f64::max) + pr.iter().cloned().fold(f64::MAX, f64::min)).max(0.0)
            };
            let mut run = String::new();
            let mut start: Option<Pt> = None;
            let mut end: Pt = (0.0, 0.0);
            let flush = |run: &mut String, start: &mut Option<Pt>, end: Pt, texts: &mut Vec<TextItem>, total: &mut usize| {
                if let Some(s) = start.take() {
                    if !run.trim().is_empty() {
                        *total += run.trim().chars().count();
                        texts.push(TextItem {
                            text: std::mem::take(run),
                            x: s.0,
                            y: s.1,
                            height,
                            angle,
                            rgb: color,
                            ocg: ctx.ocg.clone(),
                            clip,
                            end_x: end.0,
                            end_y: end.1,
                        });
                    }
                }
                run.clear();
            };
            let mut last_adv = 0.0;
            let mut last_o: Pt = (0.0, 0.0);
            for (ch, o, bx) in chars {
                let o = rp(*o);
                if start.is_some() {
                    let gap = (o.0 - end.0) * u.0 + (o.1 - end.1) * u.1;
                    if run.ends_with(' ') && last_adv > 0.05 * em && gap > 0.5 * last_adv {
                        // PDFium's text page keeps one of several spaces in a row; the PDF had the rest
                        // ("PNB  BANK", "DRAWING             :"). Put them back instead of splitting.
                        for _ in 0..(gap / last_adv).round().min(200.0) as usize {
                            run.push(' ');
                        }
                    } else if gap.abs() > 1.6 * em {
                        flush(&mut run, &mut start, end, &mut texts, &mut total_chars);
                    } else if gap > 0.22 * em && !run.ends_with(' ') && *ch != ' ' {
                        run.push(' ');
                    }
                }
                if start.is_none() {
                    start = Some(o);
                }
                run.push(*ch);
                let adv = advance(o, bx);
                last_adv = adv;
                last_o = o;
                end = (o.0 + adv * u.0, o.1 + adv * u.1);
            }
            // Trailing spaces are dropped by the text page too, but they still count in the text
            // object's own bounds: reach the run's end out to them (the reference measures them).
            let mut q = FsQuad::default();
            if start.is_some() && (a.FPDFPageObj_GetRotatedBounds)(obj, &mut q) != 0 {
                let far = (0..4)
                    .map(|i| {
                        let p = rp(ctx.parent.apply((q.p[2 * i] as f64, q.p[2 * i + 1] as f64)));
                        (p.0 - last_o.0) * u.0 + (p.1 - last_o.1) * u.1
                    })
                    .fold(f64::MIN, f64::max);
                let cur = (end.0 - last_o.0) * u.0 + (end.1 - last_o.1) * u.1;
                if far > cur + 0.5 * last_adv.max(0.05 * em) {
                    end = (last_o.0 + far * u.0, last_o.1 + far * u.1);
                }
            }
            flush(&mut run, &mut start, end, &mut texts, &mut total_chars);
        }
    }

    Ok(PageData { width_pt, height_pt, rotation, paths, texts, images, total_chars, ocg_seen })
}
