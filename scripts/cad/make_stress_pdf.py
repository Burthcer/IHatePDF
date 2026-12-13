"""Large-sheet stress PDFs for PDF to CAD (vector, like a dense civil/survey sheet).

  A0 landscape (1189 x 841 mm) with a 10 mm grid, contour-like curves, hatched blocks, a road with
  chainage ticks, manhole circles, filled symbols and thousands of text labels on several colours.
  `scale` multiplies the amount of detail: 1 ~ a very dense real A0 sheet, 4 ~ far beyond one.

Usage: <python with reportlab> make_stress_pdf.py <out.pdf> [scale]
"""
import math, random, sys
from reportlab.lib.colors import Color
from reportlab.pdfgen import canvas

out = sys.argv[1]
scale = float(sys.argv[2]) if len(sys.argv) > 2 else 1.0
MM = 72 / 25.4
W, H = 1189 * MM, 841 * MM
rnd = random.Random(7)
c = canvas.Canvas(out, pagesize=(W, H))
c.setTitle('A0 stress sheet')

# Border + title block.
c.setLineWidth(1.0)
c.rect(20 * MM, 20 * MM, W - 40 * MM, H - 40 * MM)

# 10 mm grid (light grey, thin).
c.setStrokeColor(Color(0.75, 0.75, 0.75))
c.setLineWidth(0.1)
step = 10 * MM / max(scale, 1) ** 0.5
x = 20 * MM
while x < W - 20 * MM:
    c.line(x, 20 * MM, x, H - 20 * MM)
    x += step
y = 20 * MM
while y < H - 20 * MM:
    c.line(20 * MM, y, W - 20 * MM, y)
    y += step

# Contour-like curves: many Bezier segments.
c.setStrokeColor(Color(0.55, 0.35, 0.15))
c.setLineWidth(0.25)
for k in range(int(120 * scale)):
    p = c.beginPath()
    y0 = 40 * MM + k * (H - 80 * MM) / (120 * scale)
    p.moveTo(30 * MM, y0)
    for i in range(60):
        xa = 30 * MM + (i + 1) * (W - 60 * MM) / 60
        p.curveTo(xa - 6 * MM, y0 + rnd.uniform(-8, 8) * MM, xa - 3 * MM, y0 + rnd.uniform(-8, 8) * MM, xa, y0 + rnd.uniform(-5, 5) * MM)
    c.drawPath(p, stroke=1, fill=0)

# Hatched blocks (many short lines).
c.setStrokeColor(Color(0.2, 0.2, 0.8))
c.setLineWidth(0.18)
for b in range(int(220 * scale)):
    bx, by = rnd.uniform(40, 1120) * MM, rnd.uniform(40, 780) * MM
    bw, bh = rnd.uniform(15, 40) * MM, rnd.uniform(10, 30) * MM
    c.rect(bx, by, bw, bh)
    t = 0.0
    while t < bw + bh:
        c.line(bx + max(0, t - bh), by + min(t, bh), bx + min(t, bw), by + max(0, t - bw))
        t += 1.5 * MM

# Road with chainage ticks, manholes (circles) and filled arrows.
c.setStrokeColor(Color(0, 0, 0))
c.setLineWidth(0.5)
for lane in (-4, 4):
    p = c.beginPath()
    p.moveTo(30 * MM, H / 2 + lane * MM)
    for i in range(400):
        xx = 30 * MM + (i + 1) * (W - 60 * MM) / 400
        p.lineTo(xx, H / 2 + lane * MM + 30 * MM * math.sin(i / 25))
    c.drawPath(p, stroke=1, fill=0)
c.setFont('Helvetica', 2.5 * MM)
for i in range(int(2000 * scale)):
    xx = 30 * MM + i * (W - 60 * MM) / (2000 * scale)
    yy = H / 2 + 30 * MM * math.sin(i / (25 * 2000 * scale / 400))
    c.setStrokeColor(Color(0, 0, 0))
    c.line(xx, yy - 6 * MM, xx, yy + 6 * MM)
    if i % 10 == 0:
        c.setFillColor(Color(0, 0, 0))
        c.drawString(xx + 1 * MM, yy + 7 * MM, f'CH {i // 10}+{(i * 7) % 1000:03d}')
    if i % 25 == 0:
        c.setStrokeColor(Color(0.85, 0.1, 0.1))
        c.circle(xx, yy - 12 * MM, 2 * MM)
        c.setFillColor(Color(0.85, 0.1, 0.1))
        p = c.beginPath()
        p.moveTo(xx, yy - 16 * MM)
        p.lineTo(xx - 1.5 * MM, yy - 19 * MM)
        p.lineTo(xx + 1.5 * MM, yy - 19 * MM)
        p.close()
        c.drawPath(p, stroke=0, fill=1)

# Plot labels (text) and survey points.
c.setFont('Helvetica', 1.8 * MM)
for i in range(int(6000 * scale)):
    xx, yy = rnd.uniform(30, 1150) * MM, rnd.uniform(30, 800) * MM
    c.setFillColor(Color(0.1, 0.45, 0.1))
    c.drawString(xx, yy, f'P{i} RL {rnd.uniform(5, 25):.3f}')
    c.setStrokeColor(Color(0.1, 0.45, 0.1))
    c.line(xx - 0.8 * MM, yy - 1 * MM, xx + 0.8 * MM, yy - 1 * MM)

c.save()
print('wrote', out)
