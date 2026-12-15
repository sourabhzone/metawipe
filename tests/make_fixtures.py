"""Generate test images that carry plenty of metadata (needs Pillow)."""
import os, sys
from PIL import Image, PngImagePlugin
from PIL.ExifTags import Base

out = sys.argv[1]
os.makedirs(out, exist_ok=True)
img = Image.new("RGB", (64, 48))
for x in range(64):
    for y in range(48):
        img.putpixel((x, y), (x * 4 % 256, y * 5 % 256, (x + y) * 3 % 256))

exif = Image.Exif()
exif[Base.Make] = "Acme Cameras"
exif[Base.Model] = "Spy-9000"
exif[Base.Software] = "Photo Editor 1.2"
exif[Base.Artist] = "Jane Secret"
exif[Base.DateTime] = "2024:05:01 10:20:30"
exif[Base.Orientation] = 6
exif.get_ifd(Base.ExifOffset)[Base.BodySerialNumber] = "SN-12345"
exif.get_ifd(Base.ExifOffset)[Base.DateTimeOriginal] = "2024:05:01 10:20:30"
gps = exif.get_ifd(Base.GPSInfo)
gps[1] = "N"; gps[2] = (12.0, 34.0, 56.0); gps[3] = "E"; gps[4] = (78.0, 9.0, 10.0)

img.save(f"{out}/photo.jpg", "JPEG", exif=exif, quality=90, comment=b"shot at secret place",
         icc_profile=b"\x00" * 128)
img.save(f"{out}/photo.webp", "WEBP", exif=exif, xmp=b"<x:xmpmeta>secret</x:xmpmeta>")
info = PngImagePlugin.PngInfo()
info.add_text("Author", "Jane Secret")
info.add_text("Comment", "private note")
img.save(f"{out}/photo.png", "PNG", pnginfo=info, exif=exif)
# Same pixels, no metadata, for pixel-equality checks
img.save(f"{out}/plain.png", "PNG")
