@echo off
setlocal
cd /d "%~dp0"
set "PYDIR=%LOCALAPPDATA%\Programs\Python\Python312"
if exist "%PYDIR%\pythonw.exe" set "PATH=%PYDIR%;%PATH%"
python -c "import PIL, PyQt6.QtWidgets, app; assert app.MAGICK, 'ImageMagick 7 missing'"
if errorlevel 1 (
  echo Check the dependencies in README.md.
  pause
  exit /b 1
)
if /I "%~1"=="--check" (
  python -c "import app; a=app.application(); w=app.Window(); w.show(); a.processEvents(); assert w.isVisible(); w.close(); print('Duplicate Image Cleaner startup OK')"
  exit /b
)
start "" pythonw.exe "%~dp0app.py"
