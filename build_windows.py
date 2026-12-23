"""Build a Windows GUI entry point against this Python installation."""
import io
import sys
import zipfile
from pathlib import Path
import pip._vendor.distlib as distlib

root = Path(__file__).resolve().parent
python = Path(sys.executable).with_name("pythonw.exe")
launcher = Path(distlib.__file__).parent / "w64.exe"
assert python.is_file() and launcher.is_file()
main = """
import sys
from app import application, Window, MAGICK
from PyQt6.QtWidgets import QMessageBox
app = application()
if not MAGICK:
    if '--check' not in sys.argv:
        QMessageBox.warning(None, 'Duplicate Image Cleaner', 'ImageMagick 7 is required. Add magick to PATH.')
    sys.exit(2)
window = Window()
window.show()
if '--check' in sys.argv:
    app.processEvents()
    ok = window.isVisible() and window.windowTitle().startswith('Duplicate Image Cleaner')
    window.close()
    sys.exit(0 if ok else 3)
sys.exit(app.exec())
"""
archive = io.BytesIO()
with zipfile.ZipFile(archive, "w", zipfile.ZIP_DEFLATED) as z:
    z.writestr("__main__.py",main)
    for name in ("app.py","engine.py"):
        z.write(root/name,name)
(root/"DuplicateImageCleaner.exe").write_bytes(launcher.read_bytes()+f'#!"{python}"\n'.encode()+archive.getvalue())
