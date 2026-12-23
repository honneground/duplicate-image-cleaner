@echo off
setlocal
cd /d "%~dp0"
set "PATH=%USERPROFILE%\.cargo\bin;%PATH%"
where cargo >nul 2>&1 || goto prerequisites
where node >nul 2>&1 || goto prerequisites
where npm.cmd >nul 2>&1 || set "PATH=%PATH%;%ProgramFiles%\Microsoft Visual Studio\2022\Community\MSBuild\Microsoft\VisualStudio\NodeJs"
where npm.cmd >nul 2>&1 || goto prerequisites
node --test rules.test.mjs || goto failed
call npm.cmd install --no-audit --no-fund || goto failed
call npm.cmd run build || goto failed
cargo test --manifest-path src-tauri\Cargo.toml || goto failed
call npm.cmd run tauri -- build --no-bundle || goto failed
echo Built src-tauri\target\release\duplicate-image-cleaner.exe
exit /b 0
:prerequisites
echo Requires Rust stable MSVC, Cargo, Node.js 24 and npm. See README.md.
:failed
echo Build stopped. The original DuplicateImageCleaner.exe was not changed.
exit /b 1
