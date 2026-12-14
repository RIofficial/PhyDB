"""Build application icons from the original SVG master (PyMuPDF and Pillow)."""
from pathlib import Path
import pymupdf as fitz
from PIL import Image

assets = Path(__file__).resolve().parents[1] / "assets"
with fitz.open(assets / "mark.svg") as doc:
    bitmap = doc[0].get_pixmap(matrix=fitz.Matrix(6, 6), alpha=True)
    mark = Image.frombytes("RGBa", (bitmap.width, bitmap.height), bitmap.samples).convert("RGBA")
    mark = mark.resize((256, 256), Image.Resampling.LANCZOS)
    mark.save(assets / "studio.png", optimize=True)
    mark.save(assets / "studio.ico", sizes=[(s, s) for s in (16, 20, 24, 32, 40, 48, 64, 128, 256)])
