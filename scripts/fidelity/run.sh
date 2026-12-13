#!/usr/bin/env bash
# PDF to Word fidelity: convert with the app (vite preview on :4173, after npm run build), render with Word, compare.
# scripts/fidelity/run.sh <name> [pdf folder]
set -e
cd "$(dirname "$0")/../.."
in=${2:-test-fixtures/fidelity/pdf}
out=test-fixtures/fidelity/out/$1
rm -rf "$out" "$out-pdf"
node scripts/fidelity/convert.mjs pdfToWord "$in" "$out" | grep -v '^\[warning' || true
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/fidelity/office.ps1 -Path "$out" -Out "$out-pdf" | grep -v '^ok' || true
py -3.12 -I scripts/fidelity/score.py "$in" "$out-pdf" test-fixtures/fidelity/shots/$1
