# /// script
# requires-python = ">=3.12"
# dependencies = ["pillow==12.0.0", "reportlab==4.4.4"]
# ///

import io
import math
import random
import sys
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont
from reportlab.lib.pagesizes import A4
from reportlab.lib.utils import ImageReader
from reportlab.pdfgen import canvas

W, H = A4
MARGIN, GAP = 48, 18
COLUMN = (W - 2 * MARGIN - GAP) / 2
SYLLABLES = "ta ri mo len sa vi do ker pa nu shi tor el ma cen ba lo gri fe un wes ro ti cla".split()
SCAN_DPI = 300


def word():
    return "".join(random.choice(SYLLABLES) for _ in range(random.randint(1, 4)))


def column(c, x, top, bottom, width, size=9, lead=11.2):
    y = top
    while y > bottom:
        line = word().capitalize()
        while True:
            longer = line + " " + word()
            if c.stringWidth(longer, "Times-Roman", size) > width:
                break
            line = longer
        extra = (width - c.stringWidth(line, "Times-Roman", size)) / max(1, line.count(" "))
        t = c.beginText(x, y)
        t.setFont("Times-Roman", size)
        t.setWordSpace(extra)
        t.textLine(line)
        c.drawText(t)
        y -= lead


def figure(c, x, y, w, h, *, curves, points, dots):
    c.setLineWidth(0.6)
    c.rect(x, y, w, h)
    for s in range(curves):
        p = c.beginPath()
        c.setStrokeColorRGB(*[random.random() * 0.8 for _ in range(3)])
        for i in range(points):
            px = x + w * i / (points - 1)
            py = y + h * (0.5 + 0.4 * math.sin(i / 17 + s) * math.cos(i / (5 + s)))
            (p.moveTo if i == 0 else p.lineTo)(px, py)
        c.drawPath(p)
    for _ in range(dots):
        c.setFillColorRGB(random.random(), 0.3, 0.6)
        c.circle(x + random.random() * w, y + random.random() * h, 1.1, stroke=0, fill=1)
    c.setFillColorRGB(0, 0, 0)
    c.setStrokeColorRGB(0, 0, 0)


def jpeg(image, quality):
    b = io.BytesIO()
    image.save(b, "JPEG", quality=quality)
    b.seek(0)
    return ImageReader(b)


def photo():
    image = Image.new("RGB", (2400, 1800))
    pixels = image.load()
    for j in range(1800):
        for i in range(2400):
            v = int(127 + 60 * math.sin(i / 37) + 60 * math.cos(j / 23))
            pixels[i, j] = (v, (v + i // 20) % 256, (j // 9) % 256)
    return jpeg(image, 88)


def scanned_page():
    size = round(W / 72 * SCAN_DPI), round(H / 72 * SCAN_DPI)
    image = Image.effect_noise(size, 5).point(lambda v: min(255, v + 110)).convert("RGB")
    draw = ImageDraw.Draw(image)
    font = ImageFont.load_default(38)
    for y in range(250, size[1] - 250, 58):
        line = " ".join(word() for _ in range(18))
        draw.text((200, y), line, fill=(40, 36, 34), font=font)
        draw.rectangle((size[0] - 200, y, size[0], y + 58), fill=(236, 233, 226))
    return jpeg(image, 60)


def heading(c, n):
    c.setFont("Helvetica-Bold", 12)
    c.drawString(MARGIN, H - 44, "Section %d" % n)


def footer(c, n):
    c.setFont("Helvetica", 8)
    c.drawCentredString(W / 2, 30, str(n))
    c.showPage()


def text_page(c, n):
    heading(c, n)
    if n == 5:
        c.drawImage(photo(), MARGIN, H / 2, W - 2 * MARGIN, H / 2 - 70)
        tops = H / 2 - 20, H / 2 - 20
    elif n % 3 == 0:
        figure(c, MARGIN + COLUMN + GAP, H - 260, COLUMN, 190, curves=6, points=900, dots=500)
        tops = H - 60, H - 280
    else:
        tops = H - 60, H - 60
    for index, top in enumerate(tops):
        column(c, MARGIN + index * (COLUMN + GAP), top, 60, COLUMN)
    footer(c, n)


def vector_page(c, n):
    heading(c, n)
    for row in range(3):
        figure(c, MARGIN, 60 + row * 235, W - 2 * MARGIN, 220, curves=12, points=3000, dots=5000)
    footer(c, n)


def scan_page(c, n):
    c.drawImage(scanned_page(), 0, 0, W, H)
    c.showPage()


PAPERS = {"text": (text_page, 30), "vector": (vector_page, 6), "scan": (scan_page, 36), "long": (text_page, 500)}

folder = Path(sys.argv[1])
folder.mkdir(parents=True, exist_ok=True)
for name, (draw_page, pages) in PAPERS.items():
    random.seed(7)
    c = canvas.Canvas(str(folder / (name + ".pdf")), pagesize=A4, invariant=1)
    c.setTitle(name)
    for n in range(1, pages + 1):
        draw_page(c, n)
    c.save()
