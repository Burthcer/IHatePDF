#!/usr/bin/env bash
# Word / PowerPoint / Excel to PDF with the Rust engines the apps use, compared with Office's own PDFs.
# Needs: python scripts/fidelity/make_corpus.py, scripts/fidelity/office.ps1 (-Path .../src -Out .../pdf),
# scripts/fidelity/excel.ps1 -Out test-fixtures/fidelity/xl, and cargo build --release in crates/ihp-core.
set -e
cd "$(dirname "$0")/../.."
F=test-fixtures/fidelity; B=crates/ihp-core/target/release
export IHP_FONTS="$(cygpath -m "$PWD/test-fixtures/fonts" 2>/dev/null || echo "$PWD/test-fixtures/fonts")"
mkdir -p $F/out/w2p-rs $F/out/x2p-rs
for f in $F/src/*.docx; do $B/ihp-docx "$f" "$F/out/w2p-rs/$(basename "$f" .docx).pdf" >/dev/null; done
$B/ihp-xlsx $F/xl/sales.xlsx $F/out/x2p-rs/sales.pdf >/dev/null
echo "== Word to PDF"; py -3.12 -I scripts/fidelity/score.py $F/pdf $F/out/w2p-rs $F/shots/w2p-rs
echo "== Excel to PDF"; py -3.12 -I scripts/fidelity/score.py $F/xl $F/out/x2p-rs $F/shots/x2p-rs
if [ -d $F/ppt-sample ]; then
  mkdir -p $F/out/p2p-rs
  for f in $F/ppt-sample/*.pptx; do $B/ihp-pptx "$f" "$F/out/p2p-rs/$(basename "$f" .pptx).pdf" >/dev/null; done
  echo "== PowerPoint to PDF"; py -3.12 -I scripts/fidelity/score.py $F/ref-ppt $F/out/p2p-rs $F/shots/p2p-rs
fi
