# Speed fix for LibreDWG 0.14 DXF import (GPL v3; this patch ships with the source): dxf_read_string()
# tested every character with memBEGINc(s, "\\M+"), whose strlen(s) scans the whole rest of the file,
# so importing a DXF was O(size^2) (21k entities: 4 minutes). Bounded compare, identical result.
set -e
f=src/in_dxf.c
perl -pi -e 's/memBEGINc \(s, "\\\\M\+"\)/(dat->size - dat->byte >= 4 \&\& !memcmp (s, "\\\\M+", 3))/' "$f"
grep -q 'dat->size - dat->byte >= 4 && !memcmp (s, "\\\\M+", 3)' "$f" || { echo "LibreDWG speed patch did not apply"; exit 1; }
echo "LibreDWG speed patch applied"
