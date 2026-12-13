#!/usr/bin/env bash
# Builds the Windows programs dxf2dwg.exe + dwg2dxf.exe of GNU LibreDWG 0.14 (GPL v3) that the PC app bundles
# (src-tauri/resources/cad/). Run in MSYS2 (UCRT64 gcc + make). Same source and patch as the Android build.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
WORK=${WORK:-$HOME/ihp-cad-build}
export PATH=/ucrt64/bin:/usr/bin:$PATH
mkdir -p "$WORK/dl" && cd "$WORK"
[ -f dl/libredwg-0.14.tar.xz ] || curl -sSL -o dl/libredwg-0.14.tar.xz https://ftp.gnu.org/gnu/libredwg/libredwg-0.14.tar.xz
rm -rf win && mkdir win && tar -xJf dl/libredwg-0.14.tar.xz -C win --strip-components=1 && cd win
bash "$HERE/libredwg-speed-patch.sh"
printf '#!/bin/sh\ncase "$1" in --version) echo 0.29.2;; --atleast*) exit 0;; *) exit 1;; esac\n' > pkgcfg; chmod +x pkgcfg
CC=gcc CFLAGS="-O2" PKG_CONFIG=$PWD/pkgcfg ./configure --disable-shared --enable-static --disable-bindings --disable-python --disable-docs --disable-json --disable-werror
make -j8 -C src
make -C programs dxf2dwg.exe dwg2dxf.exe
for p in dxf2dwg dwg2dxf; do strip -o "$HERE/../../src-tauri/resources/cad/$p.exe" "programs/$p.exe"; done
