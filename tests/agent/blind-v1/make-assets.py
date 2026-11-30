"""Regenerate the two original, non-personal stimuli; runs against no service."""
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

root = Path(__file__).parent
im = Image.new('RGB', (720, 370), 'white')
d = ImageDraw.Draw(im)
font = ImageFont.load_default(size=23)
d.polygon([(68, 303), (545, 303), (545, 78)], fill='#eff2f1', outline='black', width=3)
d.polygon([(290, 195), (335, 174), (324, 150), (279, 172)], fill='#67848d', outline='black')
d.text((76, 20), 'Inclined plane: smooth (no friction)', fill='black', font=font)
d.text((360, 100), 'm = 2 kg', fill='black', font=font)
d.text((175, 267), '30 deg', fill='black', font=font)
d.text((76, 325), 'g = 9.8 m/s^2; released from rest', fill='black', font=font)
im.save(root / 'incline.png')
objects = [b'<< /Type /Catalog /Pages 2 0 R >>', b'<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>']
for stream in (6, 7):
    objects.append(f'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 480 220] /Resources << /Font << /F1 5 0 R >> >> /Contents {stream} 0 R >>'.encode())
objects.append(b'<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>')
for n, row in enumerate(('Mass 4 kg. Net horizontal force 8 N.', 'Mass 3 kg. Net horizontal force 12 N.'), 1):
    stream = f'BT /F1 19 Tf 24 160 Td (Problem {n}) Tj 0 -42 Td ({row}) Tj ET'.encode()
    objects.append(f'<< /Length {len(stream)} >>\nstream\n'.encode() + stream + b'\nendstream')
pdf = bytearray(b'%PDF-1.4\n'); offsets = []
for n, obj in enumerate(objects, 1):
    offsets.append(len(pdf)); pdf.extend(f'{n} 0 obj\n'.encode() + obj + b'\nendobj\n')
xref = len(pdf); pdf.extend(f'xref\n0 {len(objects)+1}\n0000000000 65535 f \n'.encode())
for off in offsets: pdf.extend(f'{off:010} 00000 n \n'.encode())
pdf.extend(f'trailer\n<< /Root 1 0 R /Size {len(objects)+1} >>\nstartxref\n{xref}\n%%EOF\n'.encode())
(root / 'two-pages.pdf').write_bytes(pdf)
