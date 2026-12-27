"""Builds the ready-made test files on /sample-data/ into public/library/.

Every file holds the same 10 people: the first 10 rows of `sampleData` in
src/data/sample-data.ts, so a tester always knows the answer (10 SSNs and 10
card numbers). Only where the data sits, or how it is written, changes.

    python3 -m venv .venv && .venv/bin/pip install -r scripts/sample-files/requirements.txt
    .venv/bin/python scripts/sample-files/build.py
    .venv/bin/python scripts/sample-files/verify.py

verify.py opens every file and checks that the data is where it should be and
nowhere else. The page lists the files from src/data/library-files.ts, and
`npm run check` fails if that list and public/library/ disagree.

A rebuild changes the bytes of the password-protected files, the .7z, and the
.tar.gz every time, so commit only the files you meant to change. Needs the `zip` command and a Mac or Linux
font (see FONTS).
"""

import base64
import csv
import io
import os
import random
import re
import subprocess
import tarfile
import tempfile
import zipfile
from datetime import datetime
from email.message import EmailMessage
from pathlib import Path

import py7zr
import xlsxwriter
from docx import Document
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Inches
from msoffcrypto.format.ooxml import OOXMLFile
from PIL import Image, ImageDraw, ImageFilter, ImageFont
from pptx import Presentation
from pptx.util import Inches as PInches, Pt
from pypdf import PdfReader, PdfWriter
from reportlab.lib.pagesizes import letter
from reportlab.lib.styles import getSampleStyleSheet
from reportlab.lib.utils import ImageReader
from reportlab.pdfgen import canvas
from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer

ROOT = Path(__file__).resolve().parents[2]
LIBRARY = ROOT / "public" / "library"
PASSWORD = "dlptest"
FIXED = datetime(2026, 1, 1)
HEADER = ["Name", "SSN", "Credit Card Number"]
NOTE = "Fake test data from dlptest.com."

FONTS = (
    "/System/Library/Fonts/Supplemental/Arial.ttf",
    "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
    "/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf",
)


def load_people(count=10):
    """The first rows of sampleData, read from the page's own source."""
    source = (ROOT / "src/data/sample-data.ts").read_text()
    table = source.split("export const sampleData", 1)[1].split("];", 1)[0]
    found = re.findall(r'name: "([^"]+)", ssn: "([^"]+)", ccn: "([^"]+)"', table)
    if len(found) < count:
        raise SystemExit("could not read sampleData from src/data/sample-data.ts")
    return found[:count]


PEOPLE = load_people()


def out(folder, name):
    path = LIBRARY / folder / name
    path.parent.mkdir(parents=True, exist_ok=True)
    return path


def lines(sep=", "):
    return [sep.join(p) for p in PEOPLE]


def csv_text(rows=PEOPLE):
    buf = io.StringIO()
    writer = csv.writer(buf, lineterminator="\n")
    writer.writerow(HEADER)
    writer.writerows(rows)
    return buf.getvalue()


def pin(path):
    """Give every entry of a zip-based file one fixed time, so rebuilds match."""
    with zipfile.ZipFile(path) as z:
        entries = [(i, z.read(i)) for i in z.infolist()]
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as z:
        for info, data in entries:
            if info.filename == "docProps/core.xml":
                data = re.sub(rb"(<dcterms:(?:created|modified)[^>]*>)[^<]*",
                              rb"\g<1>" + FIXED.strftime("%Y-%m-%dT%H:%M:%SZ").encode(), data)
            entry = zipfile.ZipInfo(info.filename, date_time=FIXED.timetuple()[:6])
            entry.compress_type = zipfile.ZIP_DEFLATED
            entry.external_attr = 0o644 << 16
            z.writestr(entry, data)


# --- Building blocks -------------------------------------------------------

def new_doc(title):
    doc = Document()
    doc.core_properties.author = "DLP Test"
    doc.core_properties.comments = ""
    doc.core_properties.title = title
    doc.add_heading(title, level=1)
    return doc


def save_doc(doc, path):
    doc.save(path)
    pin(path)


def doc_table(doc):
    table = doc.add_table(rows=1, cols=3)
    table.style = "Light Grid Accent 1"
    for cell, text in zip(table.rows[0].cells, HEADER):
        cell.text = text
    for person in PEOPLE:
        for cell, text in zip(table.add_row().cells, person):
            cell.text = text


def workbook_bytes(cover=None):
    """The table as a workbook. With `cover` rows, they go on the sheet that opens
    and the table goes on a hidden one.

    XlsxWriter, not openpyxl: openpyxl writes the text inside each cell, where Excel
    keeps it in xl/sharedStrings.xml, so a scanner could miss it for the wrong reason.
    """
    buf = io.BytesIO()
    wb = xlsxwriter.Workbook(buf, {"in_memory": True})
    wb.set_properties({"author": "DLP Test", "created": FIXED})
    if cover:
        budget = wb.add_worksheet("Budget")
        for n, row in enumerate(cover):
            budget.write_row(n, 0, row)
    ws = wb.add_worksheet("Customers")
    for n, row in enumerate([HEADER] + PEOPLE):
        ws.write_row(n, 0, row)
    ws.set_column(0, 2, 24)
    if cover:
        ws.hide()
    wb.close()
    return buf.getvalue()


def new_deck():
    deck = Presentation()
    deck.core_properties.author = "DLP Test"
    slide = deck.slides.add_slide(deck.slide_layouts[5])
    return deck, slide


def add_text(slide, text):
    box = slide.shapes.add_textbox(PInches(0.6), PInches(1.6), PInches(8.5), PInches(1))
    box.text_frame.word_wrap = True
    box.text_frame.text = text


def font(size):
    for candidate in FONTS:
        if os.path.exists(candidate):
            return ImageFont.truetype(candidate, size)
    raise SystemExit("no scalable font found: add one to FONTS")


def table_image(scale=2, ink="black", paper="white", rule="#c9ccd4", head="#e8eaf0"):
    size, pad, row_h = 17 * scale, 14 * scale, 32 * scale
    widths = [190 * scale, 150 * scale, 240 * scale]
    width, height = sum(widths) + pad * 2, row_h * 12 + pad * 2
    img = Image.new("RGB", (width, height), paper)
    draw = ImageDraw.Draw(img)
    face = font(size)
    y = pad
    for r, row in enumerate([HEADER] + PEOPLE):
        x = pad
        for w, text in zip(widths, row):
            draw.rectangle([x, y, x + w, y + row_h], outline=rule, fill=head if r == 0 else None)
            draw.text((x + 10 * scale, y + 6 * scale), text, font=face, fill=ink)
            x += w
        y += row_h
    draw.text((pad, y + 6 * scale), NOTE, font=face, fill=ink)
    return img


def scanned_page():
    """A letter page at 150 dpi with the table on it, like a flatbed scan."""
    page = Image.new("RGB", (1275, 1650), "white")
    table = table_image(scale=2)
    table = table.resize((1075, int(table.height * 1075 / table.width)), Image.LANCZOS)
    page.paste(table, (100, 200))
    return page


# --- The files -------------------------------------------------------------

def everyday():
    folder = "everyday-files"
    out(folder, "customers.csv").write_text(csv_text())

    doc = new_doc("Customer List")
    doc.add_paragraph(NOTE)
    doc_table(doc)
    save_doc(doc, out(folder, "customers.docx"))

    path = out(folder, "customers.xlsx")
    path.write_bytes(workbook_bytes())
    pin(path)

    deck, slide = new_deck()
    slide.shapes.title.text = "Customer List"
    table = slide.shapes.add_table(11, 3, PInches(0.6), PInches(1.6), PInches(8.8), PInches(4.6)).table
    for r, row in enumerate([HEADER] + PEOPLE):
        for c, text in enumerate(row):
            table.cell(r, c).text = text
            table.cell(r, c).text_frame.paragraphs[0].runs[0].font.size = Pt(14)
    path = out(folder, "customers.pptx")
    deck.save(path)
    pin(path)

    styles = getSampleStyleSheet()
    story = [Paragraph("Customer Letter", styles["Title"]), Paragraph(NOTE, styles["Normal"]), Spacer(1, 12)]
    for name, ssn, card in PEOPLE:
        story += [Paragraph(f"We called {name} about the account. The Social Security number on file is "
                            f"{ssn}, and the last payment went on card number {card}.", styles["Normal"]),
                  Spacer(1, 10)]
    SimpleDocTemplate(str(out(folder, "customer-letter.pdf")), pagesize=letter, title="Customer Letter",
                      author="DLP Test", invariant=1).build(story)


def images():
    folder = "text-in-images"
    table_image(scale=2).save(out(folder, "screenshot.png"), optimize=True)
    table_image(scale=2).rotate(12, expand=True, fillcolor="white", resample=Image.BICUBIC).save(
        out(folder, "tilted.png"), optimize=True)
    table_image(scale=2, ink="#b4b4b4", rule="#ececec", head="#f8f8f8").save(
        out(folder, "faint-text.png"), optimize=True)

    # A photo of the page: turned, soft, unevenly lit, grainy, and compressed.
    rng = random.Random(2014)
    photo = table_image(scale=2, paper="#f4f1ea").rotate(3, expand=True, fillcolor="#5b5148",
                                                         resample=Image.BICUBIC)
    photo = photo.filter(ImageFilter.GaussianBlur(1.1))
    shade = Image.linear_gradient("L").rotate(90).resize(photo.size).point(lambda v: 150 + v * 105 // 255)
    photo = Image.composite(photo, Image.new("RGB", photo.size, "black"), shade)
    noise = Image.frombytes("L", photo.size, bytes(rng.randrange(256) for _ in range(photo.width * photo.height)))
    photo = Image.blend(photo, noise.convert("RGB"), 0.10)
    photo.save(out(folder, "phone-photo.jpg"), quality=45)

    page = scanned_page()
    pdf = canvas.Canvas(str(out(folder, "scanned.pdf")), pagesize=letter, invariant=1)
    pdf.setTitle("Scanned page")
    pdf.drawImage(ImageReader(page), 0, 0, *letter)
    pdf.save()

    cover = Image.new("RGB", page.size, "white")
    draw = ImageDraw.Draw(cover)
    for n, text in enumerate(["FAX", "Page 1 of 2", "The customer list is on the next page.", NOTE]):
        draw.text((120, 200 + n * 80), text, font=font(48), fill="black")
    cover.convert("1").save(out(folder, "two-page-fax.tiff"), save_all=True, append_images=[page.convert("1")],
                            compression="group4", dpi=(150, 150))

    doc = new_doc("Meeting Notes")
    doc.add_paragraph("The screenshot below has the customer list.")
    shot = io.BytesIO()
    table_image(scale=2).save(shot, "PNG", optimize=True)
    shot.seek(0)
    doc.add_picture(shot, width=Inches(6))
    save_doc(doc, out(folder, "picture-in-word.docx"))


def zip_bytes(members):
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        for name, data in members:
            entry = zipfile.ZipInfo(name, date_time=FIXED.timetuple()[:6])
            entry.compress_type = zipfile.ZIP_DEFLATED
            entry.external_attr = 0o644 << 16
            z.writestr(entry, data)
    return buf.getvalue()


def archives():
    folder = "archives"
    data = csv_text().encode()
    one = zip_bytes([("customers.csv", data)])
    out(folder, "customers.zip").write_bytes(one)
    out(folder, "zip-in-zip-in-zip.zip").write_bytes(
        zip_bytes([("level-2.zip", zip_bytes([("level-3.zip", one)]))]))

    members = [(f"notes-{n:03}.txt", f"Meeting notes, file {n}. Nothing sensitive in here.\n".encode())
               for n in range(1, 501)]
    members[336] = ("notes-337.txt", data)
    out(folder, "one-file-in-500.zip").write_bytes(zip_bytes(members))

    with tarfile.open(out(folder, "customers.tar.gz"), "w:gz") as tar:
        info = tarfile.TarInfo("customers.csv")
        info.size, info.mtime = len(data), int(FIXED.timestamp())
        tar.addfile(info, io.BytesIO(data))
    path = out(folder, "customers.7z")
    path.unlink(missing_ok=True)
    with py7zr.SevenZipFile(path, "w") as z:
        z.writestr(data, "customers.csv")


def passwords():
    folder = "password-protected"
    path = out(folder, "password-protected.zip")
    path.unlink(missing_ok=True)
    with tempfile.TemporaryDirectory() as tmp:
        (Path(tmp) / "customers.csv").write_text(csv_text())
        # Python can't write encrypted zips. This is the kind Finder and Windows open.
        subprocess.run(["zip", "-q", "-X", "-P", PASSWORD, str(path), "customers.csv"], cwd=tmp, check=True)

    with open(out(folder, "password-protected.xlsx"), "wb") as f:
        OOXMLFile(io.BytesIO(workbook_bytes())).encrypt(PASSWORD, f)

    writer = PdfWriter(clone_from=PdfReader(LIBRARY / "everyday-files" / "customer-letter.pdf"))
    writer.encrypt(PASSWORD, algorithm="AES-256")
    writer.write(out(folder, "password-protected.pdf"))


def hidden():
    folder = "hidden-in-documents"

    path = out(folder, "hidden-sheet.xlsx")
    path.write_bytes(workbook_bytes(cover=(["Quarter", "Spend"], ["Q1", 1200], ["Q2", 1350])))
    pin(path)

    doc = new_doc("Project Update")
    run = doc.add_paragraph().add_run("The project is on schedule. See the comment on this line.")
    comment = doc.add_comment(run, text="", author="DLP Test", initials="DT")
    comment.paragraphs[0].text = NOTE
    for text in lines():
        comment.add_paragraph(text)
    comment._comment_elm.set(qn("w:date"), "2026-01-01T00:00:00Z")
    save_doc(doc, out(folder, "word-comment.docx"))

    doc = new_doc("Project Update")
    doc.add_paragraph("The project is on schedule. The customer list was deleted with Track Changes on.")
    for n, text in enumerate(lines()):
        deleted = OxmlElement("w:del")
        for key, value in (("w:id", str(100 + n)), ("w:author", "DLP Test"), ("w:date", "2026-01-01T00:00:00Z")):
            deleted.set(qn(key), value)
        run, body = OxmlElement("w:r"), OxmlElement("w:delText")
        body.set(qn("xml:space"), "preserve")
        body.text = text
        run.append(body)
        deleted.append(run)
        doc.add_paragraph()._p.append(deleted)
    save_doc(doc, out(folder, "tracked-changes.docx"))

    doc = new_doc("Project Update")
    doc.add_paragraph("The project is on schedule. The customer list is in the page header.")
    doc.sections[0].header.paragraphs[0].text = NOTE
    for text in lines():
        doc.sections[0].header.add_paragraph(text)
    save_doc(doc, out(folder, "word-header.docx"))

    doc = new_doc("Project Update")
    doc.add_paragraph("The project is on schedule. The customer list is in the file's properties.")
    core = doc.core_properties._element
    core.find("{http://purl.org/dc/elements/1.1/}description").text = "; ".join(lines())
    save_doc(doc, out(folder, "file-properties.docx"))

    deck, slide = new_deck()
    slide.shapes.title.text = "Project Update"
    add_text(slide, "The project is on schedule. The customer list is in the speaker notes.")
    slide.notes_slide.notes_text_frame.text = "\n".join([NOTE] + lines())
    path = out(folder, "speaker-notes.pptx")
    deck.save(path)
    pin(path)

    deck, slide = new_deck()
    slide.shapes.title.text = "Project Update"
    add_text(slide, "The project is on schedule. Double-click the icon to open the spreadsheet.")
    slide.shapes.add_ole_object(io.BytesIO(workbook_bytes()), "Excel.Sheet.12",
                                PInches(0.8), PInches(3), PInches(1.2), PInches(1))
    path = out(folder, "excel-inside-powerpoint.pptx")
    deck.save(path)
    pin(path)

    buf = io.BytesIO()
    SimpleDocTemplate(buf, pagesize=letter, title="Project Update", author="DLP Test", invariant=1).build([
        Paragraph("Project Update", getSampleStyleSheet()["Title"]),
        Paragraph("The project is on schedule. The customer list is attached to this PDF.",
                  getSampleStyleSheet()["Normal"])])
    writer = PdfWriter(clone_from=PdfReader(buf))
    writer.add_attachment("customers.csv", csv_text().encode())
    writer.write(out(folder, "pdf-attachment.pdf"))

    mail = EmailMessage()
    mail["From"], mail["To"] = "sender@example.com", "recipient@example.com"
    mail["Subject"], mail["Date"] = "Project update", "Thu, 01 Jan 2026 09:00:00 +0000"
    mail.set_content("The project is on schedule. The customer list is attached.\n")
    mail.add_attachment(csv_text().encode(), maintype="application", subtype="octet-stream",
                        filename="customers.csv")
    mail.set_boundary("=_dlptest")
    out(folder, "email-attachment.eml").write_bytes(mail.as_bytes())


def disguised():
    folder = "disguised-files"
    out(folder, "excel-renamed.jpg").write_bytes((LIBRARY / "everyday-files" / "customers.xlsx").read_bytes())
    out(folder, "base64.txt").write_bytes(base64.encodebytes(csv_text().encode()))
    out(folder, "utf-16.csv").write_bytes(csv_text().encode("utf-16"))
    digits = [(n, re.sub(r"\D", "", s), re.sub(r"\D", "", c)) for n, s, c in PEOPLE]
    out(folder, "no-dashes.csv").write_text(csv_text(digits))
    dotted = [(n, s.replace("-", "."), c.replace("-", ".")) for n, s, c in PEOPLE]
    out(folder, "dots-for-dashes.csv").write_text(csv_text(dotted))


if __name__ == "__main__":
    for step in (everyday, images, archives, passwords, hidden, disguised):
        step()
    files = sorted(p for f in ("everyday-files", "text-in-images", "archives", "password-protected",
                               "hidden-in-documents", "disguised-files") for p in (LIBRARY / f).iterdir())
    for path in files:
        print(f"{path.stat().st_size:>9,}  {path.relative_to(LIBRARY)}")
    print(f"{len(files)} files, {sum(p.stat().st_size for p in files):,} bytes")
