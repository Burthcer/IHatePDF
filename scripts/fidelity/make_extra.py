"""Extra inputs: a scan (pages that are only pictures) made from a Word-exported PDF."""
from pathlib import Path
import pypdfium2 as pdfium

base = Path(__file__).resolve().parents[2] / 'test-fixtures' / 'fidelity'
src = pdfium.PdfDocument(str(base / 'pdf' / 'report.pdf'))
pages = [p.render(scale=200 / 72).to_pil().convert('L').rotate(0.4, fillcolor=255).convert('RGB') for p in src]
pages[0].save(base / 'pdf2' / 'scan.pdf', save_all=True, append_images=pages[1:], resolution=200)
print('scan.pdf', len(pages), 'pages')
