# IHatePDF Android 1.4.0: spec (answered, not started)

Status: **built and tested 2026-12-08** (see `docs/testing/ANDROID_TESTS.md`). Not yet uploaded to Play. Phone app only; Windows is not touched.

## 0. What is on Google Play now

| | |
|---|---|
| Version | 1.3.3 (versionCode 1003003) |
| Files | `mobile/release/IHatePDF-1.3.3.aab`, `IHatePDF-1.3.3.apk` |
| Package | `com.ihatepdf.mobile` |
| Track | Closed testing (Alpha) |

Next build: **1.4.0 (versionCode 1004000)**, signed with the same upload key. The 1.3.3 files stay until 1.4.0 is uploaded.

## 1. Crash after picking photos

Reported by one tester (mid/high-end phone): the app closes **after** choosing photos. Number of photos unknown. Play Console shows no crash report. **Not reproduced yet, cause unknown.**

Leading suspect: large camera photos run the WebView out of memory (the previews load every photo at full size), and the app does not handle that, so Android closes it. Also checked: Android freeing the app while the picker is open, and the file-chooser code failing on what the picker returns.

Plan: reproduce in the emulator with 1, 20 and 100 photos, very high resolution (50-200 MP), HEIC, and photos from Gallery / Downloads, in every screen that takes an image (Images to PDF, Scan, Watermark, Sign, Edit PDF). Fix what reproduces (small thumbnails for previews, a message instead of closing). Also try large PDFs and Office files. If it will not reproduce, I will say so and not claim it is fixed.

Done when: every file input takes the test files without the app closing.

## 2. Naming the saved file

Today: after a tool finishes there is a 5-second countdown with a small Rename button. Miss it and the only option is a tiny "Save a copy under another name" link.

Agreed: a visible **File name** box next to the Run button, pre-filled with the suggested name, editable before running. The result is saved under that name straight away, with a clear **Rename** button afterwards (it saves a copy under the new name).

Done when: a first-time user can name the output without racing a timer.

## 3. Compress more than PDFs

One Compress tool that accepts:

| Input | Output | How |
|---|---|---|
| PDF | PDF | as now |
| JPG, PNG, WebP | image | re-encode and optionally downscale |
| DOCX, PPTX, XLSX | same format, still editable | recompress the pictures inside the file |

- Same Light / Balanced / Smallest / Custom size choices.
- Several files at once, each saved separately.
- A text-only document barely shrinks; the app says so instead of saving a "compressed" copy that is not smaller.
- Old `.doc` / `.ppt` / `.xls` are not supported (clear message).
- No new libraries.

## 4. Recent tools at the top

A **Recent** row at the top of the home screen with the last 4 tools opened. Stored only on the phone. Hidden until a tool has been used.

## 5. Combos (Beta)

A **Combos · Beta** section on the home screen. Fixed one-tap combinations (not a build-your-own chain): pick files, set options once, get the result. Each has the same compression choices as Compress.

1. Photos or camera scan → compressed PDF
2. Merge PDFs → compress
3. Word / Excel / PowerPoint → compressed PDF
4. Mixed files (photos + PDFs + Office) → one compressed PDF, in an order you can change
5. Split PDF → compress each part

Intermediate files are never saved to Downloads.

## 6. Out of scope

iOS, 32-bit phones, any online feature, desktop release, GitHub push (the Android branch stays local), Play Console actions (you upload the AAB).

## 7. Testing and delivery

- Android emulator, run by me: existing 27-tool suite, new tests for sections 1–5, real finger input, screenshots of new screens, and an update from 1.3.3 to 1.4.0 over the top.
- Results added to `docs/testing/ANDROID_TESTS.md`; emulator and adb closed afterwards.
- Deliverables: `mobile/release/IHatePDF-1.4.0.aab` and `.apk`, short Play release notes, updated `mobile/README.md`.
