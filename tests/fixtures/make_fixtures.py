"""Builds real-world test documents (DOCX with headings, formatting, a table, a list and a picture;
ODT; RTF; TXT) used by the editor tests. Run: python3 tests/fixtures/make_fixtures.py"""
import io, os
from docx import Document
from docx.shared import Pt, Cm, RGBColor
from PIL import Image, ImageDraw

HERE = os.path.dirname(os.path.abspath(__file__))

img = Image.new("RGB", (240, 140), (200, 220, 240))
d = ImageDraw.Draw(img)
d.rectangle([20, 20, 220, 120], outline=(30, 60, 120), width=6)
d.ellipse([90, 40, 150, 100], fill=(220, 80, 60))
png = io.BytesIO(); img.save(png, "PNG"); png.seek(0)

doc = Document()
doc.core_properties.title = "Informe de ensayo"
doc.add_heading("Informe de ensayo por líquidos penetrantes", level=1)
p = doc.add_paragraph("Este documento tiene ")
p.add_run("negrita").bold = True
p.add_run(", ")
p.add_run("cursiva").italic = True
p.add_run(" y ")
r = p.add_run("color"); r.font.color.rgb = RGBColor(0xC0, 0x30, 0x30)
p.add_run(". Acentos: áéíóú ñ ü ¿¡.")
doc.add_heading("Resultados", level=2)
t = doc.add_table(rows=3, cols=3)
t.style = "Table Grid"
for i, row in enumerate([["Pieza", "Indicación", "Resultado"], ["A-01", "Lineal 3 mm", "Rechazo"], ["A-02", "Ninguna", "Aprobado"]]):
    for j, val in enumerate(row):
        t.cell(i, j).text = val
doc.add_paragraph("Primer punto de la lista", style="List Bullet")
doc.add_paragraph("Segundo punto de la lista", style="List Bullet")
doc.add_picture(png, width=Cm(6))
doc.add_paragraph("Fin del informe. MARCADOR-ORIGINAL")
doc.save(os.path.join(HERE, "informe.docx"))

from odf.opendocument import OpenDocumentText
from odf.text import H, P
from odf.style import Style, TextProperties
odt = OpenDocumentText()
bold = Style(name="Negrita", family="text"); bold.addElement(TextProperties(fontweight="bold")); odt.automaticstyles.addElement(bold)
odt.text.addElement(H(outlinelevel=1, text="Documento ODT de prueba"))
odt.text.addElement(P(text="Texto en un archivo OpenDocument. MARCADOR-ODT"))
odt.save(os.path.join(HERE, "apuntes.odt"))

with open(os.path.join(HERE, "carta.rtf"), "w", encoding="ascii") as f:
    f.write(r"{\rtf1\ansi\deff0{\fonttbl{\f0 Times New Roman;}}\f0\fs24 Carta en {\b RTF} con acento: canci\'f3n. MARCADOR-RTF\par}")
with open(os.path.join(HERE, "notas.txt"), "w", encoding="utf-8") as f:
    f.write("Notas en texto plano.\nMARCADOR-TXT\n")
print("ok")
