"""Words of an original PDF that the converted file lost or gained. missing.py <orig.pdf> <converted.pdf>"""
import re, sys
from collections import Counter
import pypdfium2 as pdfium
sys.stdout.reconfigure(encoding='utf-8')
def words(p):
    d = pdfium.PdfDocument(p)
    return Counter(w for page in d for w in re.findall(r'\S+', page.get_textpage().get_text_bounded()))
a, b = words(sys.argv[1]), words(sys.argv[2])
print('lost  ', dict(list((a - b).items())[:25]))
print('gained', dict(list((b - a).items())[:25]))
