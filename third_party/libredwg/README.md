# GNU LibreDWG 0.14 (PDF to CAD)

PDF to CAD writes DWG files with two programs from GNU LibreDWG 0.14: `dxf2dwg` and `dwg2dxf`. They are free
software under the GNU General Public License version 3 (`COPYING.txt`) and run as separate programs; IHatePDF
itself keeps its own licence.

- Source: https://ftp.gnu.org/gnu/libredwg/libredwg-0.14.tar.xz (also attached to every IHatePDF release).
- Our one change: `libredwg-speed-patch.sh` (DXF import was O(size²); same output).
- Windows programs (`src-tauri/resources/cad/`): built with `build-windows.sh` in MSYS2.

Copyright © Free Software Foundation, Inc. LibreDWG comes with ABSOLUTELY NO WARRANTY.
