"""Builds realistic source documents (test-fixtures/fidelity/src) for the conversion fidelity tests.
Then scripts/fidelity/office.ps1 exports them to PDF with the real Word / Excel / PowerPoint."""
import io, os, sys
from pathlib import Path
from docx import Document
from docx.enum.section import WD_SECTION
from docx.enum.table import WD_TABLE_ALIGNMENT
from docx.enum.text import WD_ALIGN_PARAGRAPH, WD_BREAK, WD_TAB_ALIGNMENT
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Pt, Inches, RGBColor, Cm
from PIL import Image, ImageDraw, ImageFont

OUT = Path(__file__).resolve().parents[2] / 'test-fixtures' / 'fidelity' / 'src'
OUT.mkdir(parents=True, exist_ok=True)


def font(size):
    for f in ('arialbd.ttf', 'arial.ttf'):
        try:
            return ImageFont.truetype(f, size)
        except OSError:
            pass
    return ImageFont.load_default()


def picture(w, h, label, color):
    im = Image.new('RGB', (w, h), color)
    d = ImageDraw.Draw(im)
    for i in range(0, w, 40):
        d.line([(i, 0), (i, h)], fill=(255, 255, 255), width=2)
    d.ellipse([w * .3, h * .2, w * .7, h * .8], fill=(240, 180, 40))
    d.text((20, 20), label, fill=(255, 255, 255), font=font(36))
    b = io.BytesIO()
    im.save(b, 'PNG')
    b.seek(0)
    return b


def shade(cell, hex_):
    pr = cell._tc.get_or_add_tcPr()
    s = OxmlElement('w:shd')
    s.set(qn('w:val'), 'clear')
    s.set(qn('w:fill'), hex_)
    pr.append(s)


def para_border(p, side='bottom', color='2E5C8A'):
    pr = p._p.get_or_add_pPr()
    b = OxmlElement('w:pBdr')
    e = OxmlElement(f'w:{side}')
    for k, v in (('val', 'single'), ('sz', '12'), ('space', '1'), ('color', color)):
        e.set(qn(f'w:{k}'), v)
    b.append(e)
    pr.append(b)


def page_field(p):
    r = p.add_run()
    for kind, text in (('begin', None), (None, 'PAGE'), ('end', None)):
        if kind:
            e = OxmlElement('w:fldChar')
            e.set(qn('w:fldCharType'), kind)
        else:
            e = OxmlElement('w:instrText')
            e.text = text
        r._r.append(e)


def table(doc, rows, widths, header_fill='D9E2F3', right_cols=()):
    t = doc.add_table(rows=len(rows), cols=len(rows[0]))
    t.style = 'Table Grid'
    t.alignment = WD_TABLE_ALIGNMENT.CENTER
    for i, row in enumerate(rows):
        for j, val in enumerate(row):
            c = t.cell(i, j)
            c.width = Inches(widths[j])
            c.text = val
            if i == 0:
                c.paragraphs[0].runs[0].bold = True
                if header_fill:
                    shade(c, header_fill)
            if j in right_cols:
                c.paragraphs[0].alignment = WD_ALIGN_PARAGRAPH.RIGHT
    return t


LOREM = ('The committee reviewed the proposal in detail and agreed that the schedule is realistic. '
         'Costs were compared with last year, and the difference is explained by the new equipment. '
         'Each team will report its progress at the end of the month so that problems are found early. ')


def report():
    d = Document()
    st = d.styles['Normal']
    st.font.name = 'Calibri'
    st.font.size = Pt(11)
    s = d.sections[0]
    h = s.header.paragraphs[0]
    h.text = 'Annual Project Report'
    h.alignment = WD_ALIGN_PARAGRAPH.RIGHT
    f = s.footer.paragraphs[0]
    f.alignment = WD_ALIGN_PARAGRAPH.CENTER
    f.add_run('Page ')
    page_field(f)
    d.add_heading('Annual Project Report 2026', 0)
    p = d.add_paragraph()
    p.add_run('This report is ')
    p.add_run('confidential').bold = True
    p.add_run(' and covers the ')
    p.add_run('first two quarters').italic = True
    p.add_run('. Figures marked in ')
    r = p.add_run('red')
    r.font.color.rgb = RGBColor(0xC0, 0, 0)
    p.add_run(' need attention, and ')
    p.add_run('underlined items').underline = True
    p.add_run(' are new. Water is written H')
    p.add_run('2').font.subscript = True
    p.add_run('O and area is in m')
    p.add_run('2').font.superscript = True
    p.add_run('.')
    d.add_heading('1. Summary', 1)
    j = d.add_paragraph(LOREM * 2)
    j.alignment = WD_ALIGN_PARAGRAPH.JUSTIFY
    ind = d.add_paragraph(LOREM)
    ind.paragraph_format.first_line_indent = Inches(0.5)
    d.add_heading('2. Goals', 1)
    for t in ('Finish the pilot before March', 'Train 40 staff members', 'Cut paper use by half'):
        d.add_paragraph(t, style='List Bullet')
    d.add_paragraph('Including the two remote offices', style='List Bullet 2')
    d.add_paragraph('Steps to follow:')
    for t in ('Collect the requirements', 'Build the first version', 'Test it with users', 'Release'):
        d.add_paragraph(t, style='List Number')
    d.add_heading('3. Budget', 1)
    table(d, [['Item', 'Quantity', 'Unit price', 'Total'], ['Laptops', '12', '55,000', '660,000'], ['Licences', '40', '2,500', '100,000'],
              ['Training', '1', '80,000', '80,000'], ['Total', '', '', '840,000']], [2.4, 1.0, 1.3, 1.3], right_cols=(1, 2, 3))
    d.add_paragraph()
    d.add_picture(picture(900, 420, 'Figure 1: progress', (46, 92, 138)), width=Inches(4.5))
    d.paragraphs[-1].alignment = WD_ALIGN_PARAGRAPH.CENTER
    c = d.add_paragraph('Figure 1. Progress so far')
    c.alignment = WD_ALIGN_PARAGRAPH.CENTER
    c.runs[0].italic = True
    d.add_page_break()
    d.add_heading('4. Risks', 1)
    d.add_paragraph(LOREM * 3)
    d.add_heading('4.1 Schedule', 2)
    d.add_paragraph(LOREM * 2)
    d.save(OUT / 'report.docx')


def resume():
    d = Document()
    st = d.styles['Normal']
    st.font.name = 'Calibri'
    st.font.size = Pt(10.5)
    s = d.sections[0]
    s.left_margin = s.right_margin = Inches(0.7)
    s.top_margin = s.bottom_margin = Inches(0.6)
    p = d.add_paragraph()
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    r = p.add_run('ALEX RIVERA')
    r.bold = True
    r.font.size = Pt(22)
    r.font.color.rgb = RGBColor(0x1F, 0x3A, 0x5F)
    p = d.add_paragraph('alex.rivera@example.com  |  +1 555 0100  |  Pune, India')
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER

    def section(title):
        p = d.add_paragraph()
        r = p.add_run(title.upper())
        r.bold = True
        r.font.size = Pt(12)
        para_border(p)

    def job(role, org, when, bullets):
        p = d.add_paragraph()
        p.paragraph_format.tab_stops.add_tab_stop(Inches(7.1), WD_TAB_ALIGNMENT.RIGHT)
        p.add_run(role).bold = True
        p.add_run(', ' + org)
        p.add_run('\t' + when).italic = True
        for b in bullets:
            d.add_paragraph(b, style='List Bullet')

    section('Experience')
    job('Software Engineer', 'Northwind Labs', 'Jun 2024 – Present', ['Built an offline document tool used by 2,000 people.', 'Reduced build time from 14 minutes to 3 minutes.'])
    job('Intern', 'Contoso', 'Jan 2023 – Apr 2023', ['Wrote tests for the billing service.'])
    section('Education')
    job('B.E. Computer Engineering', 'University of Mumbai', '2020 – 2024', ['CGPA 8.9 / 10'])
    section('Skills')
    table(d, [['Languages', 'TypeScript, Rust, Kotlin, Python'], ['Tools', 'Git, Docker, Figma']], [1.5, 5.6], header_fill=None)
    d.save(OUT / 'resume.docx')


def invoice():
    d = Document()
    d.styles['Normal'].font.name = 'Arial'
    d.styles['Normal'].font.size = Pt(10)
    t = d.add_table(rows=1, cols=2)
    a, b = t.rows[0].cells
    a.text = 'Blue Harbour Supplies\n14 Dock Road\nMumbai 400001'
    a.paragraphs[0].runs[0].bold = True
    b.text = 'INVOICE\nNo. 2026-0142\nDate: 12 December 2026'
    b.paragraphs[0].alignment = WD_ALIGN_PARAGRAPH.RIGHT
    d.add_paragraph()
    d.add_paragraph('Bill to: Sunrise Traders, 7 Hill Street, Pune')
    table(d, [['Description', 'Qty', 'Rate', 'Amount'], ['A4 paper, 80 gsm (box of 5 reams)', '10', '1,450.00', '14,500.00'],
              ['Printer toner, black', '4', '3,200.00', '12,800.00'], ['Spiral binding covers', '200', '6.50', '1,300.00'],
              ['Delivery', '1', '500.00', '500.00']], [3.4, 0.7, 1.1, 1.2], header_fill='1F3A5F', right_cols=(1, 2, 3))
    for c in d.tables[-1].rows[0].cells:
        c.paragraphs[0].runs[0].font.color.rgb = RGBColor(255, 255, 255)
    for label, val in (('Subtotal', '29,100.00'), ('GST 18%', '5,238.00'), ('Total due', '34,338.00')):
        p = d.add_paragraph()
        p.alignment = WD_ALIGN_PARAGRAPH.RIGHT
        r = p.add_run(f'{label}:  {val}')
        r.bold = label == 'Total due'
    d.add_paragraph('Payment within 15 days. Thank you for your business.')
    d.save(OUT / 'invoice.docx')


def twocolumn():
    d = Document()
    d.styles['Normal'].font.name = 'Times New Roman'
    d.styles['Normal'].font.size = Pt(10)
    p = d.add_paragraph()
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    r = p.add_run('A Study of Offline Document Conversion')
    r.bold = True
    r.font.size = Pt(18)
    p = d.add_paragraph('A. Author and B. Writer')
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    s = d.add_section(WD_SECTION.CONTINUOUS)
    cols = s._sectPr.find(qn('w:cols'))
    if cols is None:
        cols = OxmlElement('w:cols')
        s._sectPr.append(cols)
    cols.set(qn('w:num'), '2')
    cols.set(qn('w:space'), '432')
    d.add_heading('Abstract', 2)
    d.add_paragraph(LOREM * 3).alignment = WD_ALIGN_PARAGRAPH.JUSTIFY
    d.add_heading('Introduction', 2)
    for _ in range(4):
        d.add_paragraph(LOREM * 2).alignment = WD_ALIGN_PARAGRAPH.JUSTIFY
    d.add_heading('Method', 2)
    d.add_paragraph(LOREM * 3).alignment = WD_ALIGN_PARAGRAPH.JUSTIFY
    d.save(OUT / 'twocolumn.docx')


def assignment():
    d = Document()
    d.styles['Normal'].font.name = 'Cambria'
    d.styles['Normal'].font.size = Pt(12)
    t = d.add_paragraph()
    t.alignment = WD_ALIGN_PARAGRAPH.CENTER
    r = t.add_run('C Programming Lab – Practical 3')
    r.bold = True
    r.font.size = Pt(16)
    d.add_paragraph('Name: A. Student                                   Roll No: 42')
    d.add_paragraph('Q1. Write a program to find the factorial of a number.').runs[0].bold = True
    code = ['#include <stdio.h>', '', 'int main(void) {', '    int n, i;', '    long f = 1;', '    scanf("%d", &n);',
            '    for (i = 2; i <= n; i++) {', '        f *= i;', '    }', '    printf("%ld\\n", f);', '    return 0;', '}']
    box = d.add_table(rows=1, cols=1)
    box.style = 'Table Grid'
    cell = box.cell(0, 0)
    shade(cell, 'F2F2F2')
    cell.text = '\n'.join(code)
    cell.paragraphs[0].runs[0].font.name = 'Consolas'
    cell.paragraphs[0].runs[0].font.size = Pt(10)
    d.add_paragraph('Output:')
    d.add_picture(picture(700, 260, '> 5\n120', (20, 20, 20)), width=Inches(3.5))
    d.add_paragraph('Q2. Explain the difference between while and do-while.').runs[0].bold = True
    d.add_paragraph('A while loop tests the condition before the body runs, so the body may never run. '
                    'A do-while loop tests it afterwards, so the body always runs at least once.')
    d.save(OUT / 'assignment.docx')


def hindi():
    d = Document()
    h = d.add_heading('वार्षिक रिपोर्ट', 1)
    d.add_paragraph('यह दस्तावेज़ हमारी परियोजना की प्रगति बताता है। सभी दल महीने के अंत में अपनी रिपोर्ट देंगे।')
    d.add_paragraph('English and हिन्दी mixed in one line, with numbers 123.')
    table(d, [['नाम', 'अंक'], ['अनिता', '92'], ['रोहन', '88']], [3, 1])
    d.save(OUT / 'hindi.docx')


def poster():
    """A page with a full-width picture behind text, and a tiled banner: the cases that turned into loose pictures."""
    d = Document()
    d.add_picture(picture(1200, 500, 'Banner', (110, 40, 90)), width=Inches(6))
    d.add_heading('College Tech Fest 2026', 1)
    d.add_paragraph(LOREM * 2)
    row = d.add_paragraph()
    for i in range(4):
        row.add_run().add_picture(picture(300, 200, f'P{i + 1}', (30 + 50 * i, 90, 140)), width=Inches(1.4))
    d.add_paragraph(LOREM * 2)
    d.save(OUT / 'poster.docx')


for make in (report, resume, invoice, twocolumn, assignment, hindi, poster):
    make()
    print('made', make.__name__)
