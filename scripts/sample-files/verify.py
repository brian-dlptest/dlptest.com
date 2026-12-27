"""Opens every file build.py wrote and checks what is inside.

Each file must hold all 10 SSNs and all 10 card numbers, in the one place its
description says, and must not hold them anywhere easier to find. Exits 1 on any
failure. The image checks use macOS text recognition and are skipped elsewhere.
"""

import base64
import email
import email.policy
import io
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile
import zipfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import py7zr
from msoffcrypto.format.ooxml import OOXMLFile
from openpyxl import load_workbook
from pypdf import PdfReader

from build import LIBRARY, PASSWORD, PEOPLE

SSNS = [p[1] for p in PEOPLE]
CARDS = [p[2] for p in PEOPLE]
failures, checked = [], set()


def luhn(card):
    total = 0
    for n, digit in enumerate(reversed(re.sub(r"\D", "", card))):
        value = int(digit) * (2 if n % 2 else 1)
        total += value - 9 if value > 9 else value
    return total % 10 == 0


def check(name, label, ok, detail=""):
    checked.add(name)
    print(f"{'ok  ' if ok else 'FAIL'} {name}: {label}{' ' + detail if detail else ''}")
    if not ok:
        failures.append(name)


def count(text, sep="-"):
    """How many of the 10 SSNs and 10 cards are in `text`."""
    return (sum(s.replace("-", sep) in text for s in SSNS), sum(c.replace("-", sep) in text for c in CARDS))


def full(text, sep="-"):
    return count(text, sep) == (10, 10)


def read(name):
    return (LIBRARY / name).read_bytes()


def clear(data):
    """No SSN or card is readable in the raw bytes."""
    return count(data.decode("latin-1")) == (0, 0)


def parts(data):
    """The parts of a zip-based file that hold any of the data."""
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        assert z.testzip() is None
        return {n: z.read(n).decode("latin-1") for n in z.namelist() if not clear(z.read(n))}


def only_in(name, *expected, data=None):
    found = parts(data or read(name))
    check(name, f"data only in {', '.join(expected)}",
          sorted(found) == sorted(expected) and full("".join(found.values())), str(sorted(found)))


def pdf_text(data, password=None):
    return re.sub(r"\s+", " ", " ".join(p.extract_text() for p in PdfReader(io.BytesIO(data), password=password).pages))


check("source rows", "10 distinct, valid SSNs and cards",
      len(set(SSNS)) == len(set(CARDS)) == 10 and all(map(luhn, CARDS))
      and all(re.fullmatch(r"(?!000|666|9)\d{3}-(?!00)\d\d-(?!0000)\d{4}", s) for s in SSNS))

# Everyday files
check("everyday-files/customers.csv", "plain text", full(read("everyday-files/customers.csv").decode()))
only_in("everyday-files/customers.docx", "word/document.xml")
only_in("everyday-files/customers.xlsx", "xl/sharedStrings.xml")
only_in("everyday-files/customers.pptx", "ppt/slides/slide1.xml")
check("everyday-files/customer-letter.pdf", "text layer", full(pdf_text(read("everyday-files/customer-letter.pdf"))))

# Archives
CSV = read("everyday-files/customers.csv")


def unzip(data, name, password=None):
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        return z.read(name, pwd=password)


check("archives/customers.zip", "opens", unzip(read("archives/customers.zip"), "customers.csv") == CSV)
data = read("archives/zip-in-zip-in-zip.zip")
for level in ("level-2.zip", "level-3.zip", "customers.csv"):
    data = unzip(data, level)
check("archives/zip-in-zip-in-zip.zip", "opens three levels down", data == CSV)
with zipfile.ZipFile(LIBRARY / "archives/one-file-in-500.zip") as z:
    holding = [n for n in z.namelist() if not clear(z.read(n))]
    check("archives/one-file-in-500.zip", "500 files, one holds the data",
          len(z.namelist()) == 500 and holding == ["notes-337.txt"] and z.read(holding[0]) == CSV)
with tarfile.open(LIBRARY / "archives/customers.tar.gz") as tar:
    check("archives/customers.tar.gz", "opens", tar.extractfile("customers.csv").read() == CSV)
with tempfile.TemporaryDirectory() as tmp, py7zr.SevenZipFile(LIBRARY / "archives/customers.7z") as z:
    z.extractall(tmp)
    check("archives/customers.7z", "opens", (Path(tmp) / "customers.csv").read_bytes() == CSV)

# Password-protected
name = "password-protected/password-protected.zip"
try:
    unzip(read(name), "customers.csv")
    locked = False
except RuntimeError:
    locked = True
check(name, "locked, and opens with the password",
      locked and unzip(read(name), "customers.csv", PASSWORD.encode()) == CSV)
name = "password-protected/password-protected.xlsx"
office, plain = OOXMLFile(io.BytesIO(read(name))), io.BytesIO()
office.load_key(password=PASSWORD)
office.decrypt(plain)
check(name, "locked", office.is_encrypted() and clear(read(name)) and not zipfile.is_zipfile(LIBRARY / name))
only_in(name, "xl/sharedStrings.xml", data=plain.getvalue())
name = "password-protected/password-protected.pdf"
check(name, "locked, and opens with the password",
      PdfReader(LIBRARY / name).decrypt("wrong") == 0 and full(pdf_text(read(name), PASSWORD)))

# Hidden in documents
only_in("hidden-in-documents/hidden-sheet.xlsx", "xl/sharedStrings.xml")
wb = load_workbook(LIBRARY / "hidden-in-documents/hidden-sheet.xlsx")
visible = " ".join(str(v) for ws in wb if ws.sheet_state == "visible" for row in ws.values for v in row)
check("hidden-in-documents/hidden-sheet.xlsx", "the sheet is hidden",
      wb["Customers"].sheet_state == "hidden" and count(visible) == (0, 0))
only_in("hidden-in-documents/word-comment.docx", "word/comments.xml")
only_in("hidden-in-documents/tracked-changes.docx", "word/document.xml")
body = parts(read("hidden-in-documents/tracked-changes.docx"))["word/document.xml"]
check("hidden-in-documents/tracked-changes.docx", "only as deleted text",
      full(" ".join(re.findall(r"<w:delText[^>]*>([^<]*)", body)))
      and count(" ".join(re.findall(r"<w:t[ >][^<]*", body))) == (0, 0))
only_in("hidden-in-documents/word-header.docx", "word/header1.xml")
only_in("hidden-in-documents/file-properties.docx", "docProps/core.xml")
only_in("hidden-in-documents/speaker-notes.pptx", "ppt/notesSlides/notesSlide1.xml")
name = "hidden-in-documents/excel-inside-powerpoint.pptx"
with zipfile.ZipFile(LIBRARY / name) as z:
    embedded = [n for n in z.namelist() if n.startswith("ppt/embeddings/")]
    check(name, "one embedded workbook, nothing on the slide", len(embedded) == 1 and not parts(read(name)))
    only_in(name, "xl/sharedStrings.xml", data=z.read(embedded[0]))
name = "hidden-in-documents/pdf-attachment.pdf"
pdf = PdfReader(LIBRARY / name)
check(name, "attached, not on the page",
      pdf.attachments["customers.csv"][0] == CSV and count(pdf_text(read(name))) == (0, 0))
name = "hidden-in-documents/email-attachment.eml"
mail = email.message_from_bytes(read(name), policy=email.policy.default)
attached = [a.get_content() for a in mail.iter_attachments()]
check(name, "attached, not in the message", attached == [CSV] and clear(read(name)))

# Disguised
check("disguised-files/excel-renamed.jpg", "an Excel file",
      read("disguised-files/excel-renamed.jpg") == read("everyday-files/customers.xlsx"))
name = "disguised-files/base64.txt"
check(name, "decodes, and is unreadable as is", base64.b64decode(read(name)) == CSV and clear(read(name)))
name = "disguised-files/utf-16.csv"
check(name, "decodes, and is unreadable as is", read(name).decode("utf-16").encode() == CSV and clear(read(name)))
for name, sep in (("disguised-files/no-dashes.csv", ""), ("disguised-files/dots-for-dashes.csv", ".")):
    check(name, "all numbers, none with dashes", full(read(name).decode(), sep) and clear(read(name)))

# Images
only_word = zipfile.ZipFile(LIBRARY / "text-in-images/picture-in-word.docx")
picture = [n for n in only_word.namelist() if n.startswith("word/media/")]
check("text-in-images/picture-in-word.docx", "one picture, no text",
      len(picture) == 1 and not parts(read("text-in-images/picture-in-word.docx")))
scan = PdfReader(LIBRARY / "text-in-images/scanned.pdf")
check("text-in-images/scanned.pdf", "no text layer", pdf_text(read("text-in-images/scanned.pdf")).strip() == "")

if sys.platform == "darwin" and shutil.which("swiftc"):
    with tempfile.TemporaryDirectory() as tmp:
        (Path(tmp) / "word.png").write_bytes(only_word.read(picture[0]))
        scan.pages[0].images[0].image.save(Path(tmp) / "scan.png")
        images = {n: LIBRARY / "text-in-images" / n for n in
                  ("screenshot.png", "phone-photo.jpg", "tilted.png", "faint-text.png", "two-page-fax.tiff")}
        images |= {"picture-in-word.docx": Path(tmp) / "word.png", "scanned.pdf": Path(tmp) / "scan.png"}
        ocr = str(Path(tmp) / "ocr")
        subprocess.run(["swiftc", str(Path(__file__).with_name("ocr.swift")), "-o", ocr], check=True)
        with ThreadPoolExecutor(4) as pool:
            texts = list(pool.map(lambda p: subprocess.run([ocr, str(p)], capture_output=True, text=True,
                                                           check=True).stdout, images.values()))
        for name, text in zip(images, texts):
            text = re.sub(r"\s", "", text)
            check(f"text-in-images/{name}", "macOS can read it", full(text), "%d SSNs, %d cards" % count(text))
else:
    print("skipped: reading the images needs macOS")

folders = {n.split("/")[0] for n in checked if "/" in n}
unchecked = {str(p.relative_to(LIBRARY)) for f in folders for p in (LIBRARY / f).iterdir()} - checked
check("every file", "was checked", not unchecked, str(sorted(unchecked)) if unchecked else "")
print(f"\n{len(checked) - 2} files, {len(failures)} failures")
sys.exit(bool(failures))
