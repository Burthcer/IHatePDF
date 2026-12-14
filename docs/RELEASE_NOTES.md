# IHatePDF v2.4.2

The desktop app on **Tauri** with a **Rust core** (since 2.0). 2.4.2 is a security update: the app window is locked down so a harmful document can't reach the rest of your PC.

## Install

1. Download **IHatePDF-Setup.exe** below, under *Assets* (about 39 MB).
2. Run it. If Windows says *"Windows protected your PC"*, click **More info → Run anyway**. The installer isn't code-signed.
3. It installs for your Windows account only (no administrator permission). Updating from 2.x installs over it. Coming from 1.x: uninstall 1.x first from *Settings → Apps*. Your saved files are never touched. It needs Microsoft Edge WebView2, which is part of Windows 10 and 11.

## New in 2.4.2

- **Content Security Policy.** The app window now only runs its own scripts: no outside scripts, no inline scripts, no plugins (`object-src 'none'`). Before, it had no policy at all.
- **No global Tauri API in the page.** The page imports only the two calls it uses (`invoke`, `listen`), and the window is only allowed to listen to app events. It can no longer close or move windows or use the other built-in Tauri commands.
- **Links:** the app may only open [devbhamaria.com](https://devbhamaria.com) and this repository in your browser (it could open any web address before).
- **Files:** the Rust commands only read and write the app's own work folder (paths are resolved, so `..` or links can't lead outside it). "Show in folder" only works for files in Downloads\\IHatePDF. Share to phone only lists and shares files and folders you chose in its picker.
- **Fixed:** "Show in folder" opened Documents instead of the file when the file name had a space (for example `report (2).pdf`).

Changes since 2.4.1: [v2.4.1...v2.4.2](https://github.com/Burthcer/IHatePDF/compare/v2.4.1...v2.4.2).

## New in 2.4.1

- **Edit PDF on scanned pages.** A page that is only a picture shows **Make text editable**: the page is read offline (Tesseract, English and Hindi), and any line you click becomes text you can retype. The old words are covered in the paper's colour and the new ones are real text, so they can be searched and copied. Bold lines stay bold.
- **Fixed in Edit PDF:** text added over a whiteout box was hidden in the saved file; a one-line heading that got longer wrapped onto a second line. On a touchscreen, one tap opens text for typing and the page zooms in while you type.
- **PDF to CAD** has its own **Drawings** section on the home screen, and the tool search finds it ("dwg", "autocad", "cad").

## New in 2.4.0

- **New: PDF to CAD (DWG).** Turns drawing PDFs (plans, sections, schematics made by CAD programs) into AutoCAD DWG files with real lines, arcs and text, ready to open in AutoCAD, BricsCAD or LibreCAD. It's on the home screen under Drawings (since 2.4.1). It uses [LibreDWG](https://www.gnu.org/software/libredwg/) (GPL v3), which ships as two separate programs next to the app; its licence is in the install folder and its source is attached to every release.
- **Scanned PDFs become editable text in PDF to Word.** Pages that are only a picture are read offline with [Tesseract](https://github.com/tesseract-ocr/tesseract) (English and Hindi) and come out as text you can edit, in the page's line sizes. Nothing leaves your computer. Pictures inside scanned pages are left out and bold isn't detected yet.
- **Scan to PDF** finds the page by itself in a photo, with four looks: Original, Auto colour, Greyscale and Black & white document. Each page has draggable corners, rotate, reorder and delete.
- PDF to Word can be stopped while it is still reading the pages.

## New in 2.3.0

**Please update if you use Protect.** Files locked with the app's own Protect tool (up to 2.2.3) were not recognised as locked: Compress could save an empty file and Merge could leave their pages out, both reporting success. The originals were never changed.

- **PDF to Word** was rebuilt. It gives editable text that keeps fonts, sizes, colors, underline, lists, tables with their shading, columns, headers, footers and pictures, instead of losing the layout.
- **Word to PDF** was rebuilt. Bullets, numbering, headers, footers, theme fonts, tables and pictures come out as in Word.
- **PDF to PowerPoint** keeps bold, italic, color and fonts inside each text box.
- **Combos:** run one tool and continue in the next with the result, each step with its full screen. Five ready made, or pick your own pair.
- **Images to PDF** can split into several PDFs. **Compress** also takes pictures, Word, Excel and PowerPoint files, several at once. **HEIC** photos work. Recent tools sit above the list, and screens animate.
- Also fixed: a damaged .xlsx became a page of garbage, unreadable pictures showed no message.

## New in 2.2.3

- **Share to phone** only offers what 2.x has: Same Wi-Fi. The PC hotspot and Bluetooth choices (which only answered "not in this build yet") are gone, and the tool's description says Wi-Fi.
- The home screen and footer say files are processed **on this computer** (they said "in this browser tab", which is only true of the browser version); the footer lists Rust and PDFium.
- Split and Organize pages describe what they do now (named parts; the reorder arrows).

Changes since 2.2.2: [v2.2.2...v2.2.3](https://github.com/Burthcer/IHatePDF/compare/v2.2.2...v2.2.3).

## New in 2.2.2

- **The GitHub button works again.** In the desktop app it did nothing (the app window blocks new windows); links now open in your default browser.
- **New: the maker's site.** A button with the [devbhamaria.com](https://devbhamaria.com) mark sits next to the GitHub button and opens the site.

Changes since 2.2.1: [v2.2.1...v2.2.2](https://github.com/Burthcer/IHatePDF/compare/v2.2.1...v2.2.2).

## New in 2.2.1

- **Split: parts follow on.** "Add part" starts the new part right after the one before it (part 1 = `1-5` → part 2 = `6-…`), and a part the app filled in keeps following: change part 1 to `1-8` and part 2 becomes `9-…`. Once you type in a part (or tap pages for it) it stays as you set it.
- **Split: overlaps and gaps are pointed out.** A page that goes into two parts (say part 2 changed to `5-12` while part 1 is `1-5`) gets both parts' colours and an amber "parts 1, 2" label, and each part's card says "Page 5 is also in part 1 (in both files)". Pages that are in no part are listed ("Not in any part (left out): 11-12").
- A part that the app filled in but has no pages left says so instead of a generic range error.

Changes since 2.2.0: [v2.2.0...v2.2.1](https://github.com/Burthcer/IHatePDF/compare/v2.2.0...v2.2.1). Earlier releases: [v2.2.3](https://github.com/Burthcer/IHatePDF/releases/tag/v2.2.3), [v2.2.2](https://github.com/Burthcer/IHatePDF/releases/tag/v2.2.2), [v2.2.1](https://github.com/Burthcer/IHatePDF/releases/tag/v2.2.1), [v2.2.0](https://github.com/Burthcer/IHatePDF/releases/tag/v2.2.0), [v2.1.0](https://github.com/Burthcer/IHatePDF/releases/tag/v2.1.0), [v2.0.0](https://github.com/Burthcer/IHatePDF/releases/tag/v2.0.0).

## New in 2.2.0

- **Split: name each part.** Every part in "Choose pages" has a file-name box (the default name is shown greyed out). Characters a file name can't contain are dropped, and two parts with the same name become `name.pdf` and `name (2).pdf`. Each part shows the file it will produce.
- **Split: colour per part.** Each part has its own colour on its card, and every page is outlined in the colour of the part it goes into (the selected part's pages with a thicker outline), with "part N" under the page in the same colour. Every N and One per page colour their files the same way.

## New in 2.1.0

- **Split, rebuilt.** "Choose pages" now works in *parts*: each part has its own box for page ranges (`1-3, 5, 8-`) and becomes its own PDF. Add as many parts as you need ("Add part" starts the next one where the last ended), remove any of them, and click page thumbnails to add or remove pages from the selected part. One part gives one PDF; several give a ZIP. "Every N pages" and "One per page" are unchanged.
- **Organize pages and Images to PDF:** arrows under each page/image move it earlier or later, so reordering works without drag and drop (keyboard and touch screens).
- **Edit PDF in a narrow window:** the toolbar wraps instead of hiding Undo, zoom and Download off the edge, and the properties panel appears under the page while something is selected.
- **Scan to PDF:** "Add photos" opens the photo picker (it no longer forces the camera); the page look (Color / Gray / Document) sits under the camera so nothing moves after the first capture.
- Touch screens: dragging a signature, crop edge, redaction box or selected Edit PDF object moves it instead of scrolling the page; small drag handles have a bigger hit area; buttons that only appeared on mouse hover are always visible.
- Page previews in Redact, Sign, Crop, Scan and HTML to PDF fit narrow windows.

## Since 1.4.0 (the 2.0 rebuild)

| | 1.4.0 | 2.x |
|---|---|---|
| Installer | 130 MB | **about 26 MB** |
| Launch to home screen (median of 3) | 1.19 s | **0.91 s** |
| Compress, 10 MB scan, click to result | 2.3 s | **0.8 s** |
| Compress, peak extra memory, same file | +706 MB | **+130 MB** |

**In Rust:** Compress, Merge, Split, Organize pages, Rotate, Crop, Images to PDF (and Scan to PDF), PDF to JPG/PNG, Redact, Watermark, Page numbers, Sign, Repair (PDFium), Word, PowerPoint, Excel and HTML to PDF, PDF to PowerPoint, page previews and text reading (PDFium). Each falls back to the 1.4.0 engine for anything it can't handle, so a tool never does worse than before. Edit PDF, Forms, PDF/A, Protect, Unlock and Compare keep the 1.4.0 engines.

## How 2.4.2 was tested

- The desktop app built from this code (release build): every tool end to end (`scripts/e2e/all-tools.mjs`), 27 of 29 with the two usual harness limits (Compress's 44 MB input is over the debug port's upload limit, so Compress was run with `scripts/e2e/tauri.mjs` instead and saved its result; autoSave waits for a browser download). No Content Security Policy errors in any tool.
- `scripts/e2e/csp-probe.mjs` (new) against the app: no global Tauri API; an injected inline script is blocked; reading `C:\\Windows\\win.ini` or a `..` path through the output commands is refused; Share refuses files that weren't picked; opening example.com and closing the window from the page are refused.
- "Show in folder" on a saved file with spaces in its name opens Downloads\\IHatePDF; a path outside it does nothing. The GitHub and devbhamaria.com buttons open in Edge.
- The browser build: all 29 tools (`all-tools.mjs` with `vite preview`). `npm test`: 17, 33 and 5 passed.
- Not tested: Share to phone with a real phone (Dev tests that by hand).

Full log: [docs/testing/WINDOWS_TESTS.md](testing/WINDOWS_TESTS.md).
