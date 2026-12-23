import fs from "node:fs";
import path from "node:path";

const androidMain = path.resolve(
  process.cwd(),
  "src-tauri",
  "gen",
  "android",
  "app",
  "src",
  "main"
);
const manifestPath = path.join(androidMain, "AndroidManifest.xml");
const javaRoot = path.join(androidMain, "java");
const resRoot = path.join(androidMain, "res");
const iconSrcRoot = path.resolve(process.cwd(), "src-tauri", "icons", "android");

if (!fs.existsSync(manifestPath)) {
  console.error(`AndroidManifest.xml not found at ${manifestPath}`);
  process.exit(1);
}

// 1. Configure AndroidManifest.xml with media & storage permissions.
let xml = fs.readFileSync(manifestPath, "utf8");

const permissions = [
  '    <uses-permission android:name="android.permission.READ_MEDIA_IMAGES" />',
  '    <uses-permission android:name="android.permission.READ_EXTERNAL_STORAGE" android:maxSdkVersion="32" />',
  '    <uses-permission android:name="android.permission.WRITE_EXTERNAL_STORAGE" android:maxSdkVersion="29" />',
  '    <uses-permission android:name="android.permission.MANAGE_EXTERNAL_STORAGE" />',
];

const missing = permissions.filter((line) => {
  const match = line.match(/android:name="([^"]+)"/);
  return match && !xml.includes(`android:name="${match[1]}"`);
});

if (missing.length > 0) {
  const marker = "<application";
  const idx = xml.indexOf(marker);
  if (idx === -1) {
    console.error("Could not find <application tag in AndroidManifest.xml");
    process.exit(1);
  }
  xml = `${xml.slice(0, idx)}${missing.join("\n")}\n\n${xml.slice(idx)}`;
}

if (!xml.includes("android:requestLegacyExternalStorage")) {
  xml = xml.replace(
    "<application",
    '<application\n        android:requestLegacyExternalStorage="true"'
  );
}

fs.writeFileSync(manifestPath, xml, "utf8");
console.log("Updated AndroidManifest.xml with media and storage permissions.");

// 2. Patch MainActivity.kt for proper edge-to-edge insets, transparent system bars,
//    no overscroll glow, and live light/dark icon & background syncing from WebView.
function findFile(dir, filename) {
  if (!fs.existsSync(dir)) return null;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const found = findFile(full, filename);
      if (found) return found;
    } else if (entry.name === filename) {
      return full;
    }
  }
  return null;
}

const mainActivityPath = findFile(javaRoot, "MainActivity.kt");
if (!mainActivityPath) {
  console.error(`MainActivity.kt not found under ${javaRoot}`);
  process.exit(1);
}

const originalKt = fs.readFileSync(mainActivityPath, "utf8");
const pkgMatch = originalKt.match(/^\s*package\s+([^\r\n]+)/m);
if (!pkgMatch) {
  console.error(`Could not detect package declaration in ${mainActivityPath}`);
  process.exit(1);
}
const pkgName = pkgMatch[1].trim();

const mainActivityKt = `package ${pkgName}

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.provider.DocumentsContract
import android.provider.Settings
import android.view.View
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import java.io.File

class MainActivity : TauriActivity() {
  private var webViewRef: WebView? = null

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)

    WindowCompat.setDecorFitsSystemWindows(window, false)
    @Suppress("DEPRECATION")
    window.statusBarColor = Color.TRANSPARENT
    @Suppress("DEPRECATION")
    window.navigationBarColor = Color.TRANSPARENT

    val nightMask = resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK
    val isDark = nightMask == Configuration.UI_MODE_NIGHT_YES
    applySystemBarStyle(if (isDark) "#141218" else "#FEF7FF", isDark)

    val content = findViewById<View>(android.R.id.content)
    ViewCompat.setOnApplyWindowInsetsListener(content) { view, windowInsets ->
      val bars = windowInsets.getInsets(
        WindowInsetsCompat.Type.systemBars() or
          WindowInsetsCompat.Type.displayCutout() or
          WindowInsetsCompat.Type.ime()
      )
      view.setPadding(bars.left, bars.top, bars.right, bars.bottom)
      WindowInsetsCompat.CONSUMED
    }
    ViewCompat.requestApplyInsets(content)
  }

  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    webViewRef = webView
    webView.overScrollMode = View.OVER_SCROLL_NEVER
    webView.addJavascriptInterface(SystemBarsBridge(), "AndroidSystemBars")
  }

  override fun onResume() {
    super.onResume()
    notifyStoragePermission()
  }

  @Suppress("DEPRECATION")
  override fun onRequestPermissionsResult(
    requestCode: Int,
    permissions: Array<out String>,
    grantResults: IntArray
  ) {
    super.onRequestPermissionsResult(requestCode, permissions, grantResults)
    if (requestCode == 1001) {
      notifyStoragePermission()
    }
  }

  private fun hasAllFilesAccess(): Boolean {
    return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
      Environment.isExternalStorageManager()
    } else {
      ContextCompat.checkSelfPermission(
        this,
        Manifest.permission.WRITE_EXTERNAL_STORAGE
      ) == PackageManager.PERMISSION_GRANTED
    }
  }

  private fun openStorageAccessSettings() {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
      try {
        val intent = Intent(
          Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION,
          Uri.parse("package:$packageName")
        )
        startActivity(intent)
      } catch (_: Exception) {
        val fallback = Intent(Settings.ACTION_MANAGE_ALL_FILES_ACCESS_PERMISSION)
        startActivity(fallback)
      }
    } else {
      ActivityCompat.requestPermissions(
        this,
        arrayOf(
          Manifest.permission.READ_EXTERNAL_STORAGE,
          Manifest.permission.WRITE_EXTERNAL_STORAGE
        ),
        1001
      )
    }
  }

  private fun openFolderInFileManager(rawPath: String): Boolean {
    return try {
      val file = File(rawPath)
      val dir = if (file.isDirectory) file else (file.parentFile ?: file)
      val normalized = dir.absolutePath.replace("\\\\", "/").trimEnd('/')
      val rel = when {
        normalized == "/storage/emulated/0" || normalized == "/sdcard" -> ""
        normalized.startsWith("/storage/emulated/0/") -> normalized.removePrefix("/storage/emulated/0/")
        normalized.startsWith("/sdcard/") -> normalized.removePrefix("/sdcard/")
        else -> null
      }
      if (rel != null) {
        val docId = if (rel.isEmpty()) "primary:" else "primary:\$rel"
        val docUri = DocumentsContract.buildDocumentUri(
          "com.android.externalstorage.documents",
          docId
        )
        try {
          val intent = Intent(Intent.ACTION_VIEW).apply {
            setDataAndType(docUri, DocumentsContract.Document.MIME_TYPE_DIR)
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_GRANT_READ_URI_PERMISSION)
          }
          startActivity(intent)
          return true
        } catch (_: Exception) {
        }
        try {
          val rootUri = DocumentsContract.buildRootUri(
            "com.android.externalstorage.documents",
            "primary"
          )
          val fallback = Intent(Intent.ACTION_VIEW).apply {
            setDataAndType(rootUri, "vnd.android.document/root")
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_GRANT_READ_URI_PERMISSION)
          }
          startActivity(fallback)
          return true
        } catch (_: Exception) {
        }
      }
      val downloads = Intent("android.intent.action.VIEW_DOWNLOADS").apply {
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      }
      startActivity(downloads)
      true
    } catch (_: Exception) {
      false
    }
  }

  private fun notifyStoragePermission() {
    val granted = hasAllFilesAccess()
    runOnUiThread {
      webViewRef?.evaluateJavascript(
        "window.dispatchEvent(new CustomEvent('android-storage-permission',{detail:{granted:$granted}}));",
        null
      )
    }
  }

  private fun applySystemBarStyle(surfaceHex: String, isDark: Boolean) {
    try {
      val color = Color.parseColor(surfaceHex)
      window.decorView.setBackgroundColor(color)
      findViewById<View>(android.R.id.content)?.setBackgroundColor(color)
    } catch (_: IllegalArgumentException) {
    }
    val controller = WindowCompat.getInsetsController(window, window.decorView)
    controller.isAppearanceLightStatusBars = !isDark
    controller.isAppearanceLightNavigationBars = !isDark
  }

  inner class SystemBarsBridge {
    @JavascriptInterface
    fun setTheme(surfaceHex: String, isDark: Boolean) {
      runOnUiThread { applySystemBarStyle(surfaceHex, isDark) }
    }

    @JavascriptInterface
    fun hasStorageAccess(): Boolean = hasAllFilesAccess()

    @JavascriptInterface
    fun requestStorageAccess() {
      runOnUiThread { openStorageAccessSettings() }
    }

    @JavascriptInterface
    fun openFolder(path: String): Boolean {
      return openFolderInFileManager(path)
    }
  }
}
`;

fs.writeFileSync(mainActivityPath, mainActivityKt, "utf8");
console.log(`Updated ${mainActivityPath} with system bar insets and theme bridge.`);

// 3. Replace Tauri-generated launcher icons with proper adaptive icon resources.
const staleBaseNames = new Set([
  "ic_launcher_foreground",
  "ic_launcher_monochrome",
  "ic_launcher_background",
]);

if (fs.existsSync(resRoot)) {
  for (const dirEntry of fs.readdirSync(resRoot, { withFileTypes: true })) {
    if (!dirEntry.isDirectory()) continue;
    const subDir = path.join(resRoot, dirEntry.name);
    for (const fileEntry of fs.readdirSync(subDir, { withFileTypes: true })) {
      if (!fileEntry.isFile()) continue;
      const base = path.parse(fileEntry.name).name;
      if (staleBaseNames.has(base)) {
        fs.rmSync(path.join(subDir, fileEntry.name), { force: true });
      }
      if (
        dirEntry.name === "mipmap-anydpi-v26" &&
        (base === "ic_launcher" || base === "ic_launcher_round")
      ) {
        fs.rmSync(path.join(subDir, fileEntry.name), { force: true });
      }
    }
  }
}

function copyIfExists(relPath) {
  const src = path.join(iconSrcRoot, relPath);
  const dst = path.join(resRoot, relPath);
  if (!fs.existsSync(src)) {
    console.error(`Missing Android icon asset: ${src}`);
    process.exit(1);
  }
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.copyFileSync(src, dst);
}

const assetsToCopy = [
  "values/ic_launcher_background.xml",
  "drawable/ic_launcher_foreground.xml",
  "drawable/ic_launcher_monochrome.xml",
  "mipmap-anydpi-v26/ic_launcher.xml",
  "mipmap-anydpi-v26/ic_launcher_round.xml",
];

for (const density of ["mdpi", "hdpi", "xhdpi", "xxhdpi", "xxxhdpi"]) {
  assetsToCopy.push(`mipmap-${density}/ic_launcher.png`);
  assetsToCopy.push(`mipmap-${density}/ic_launcher_round.png`);
}

for (const asset of assetsToCopy) {
  copyIfExists(asset);
}

console.log(`Copied ${assetsToCopy.length} adaptive launcher icon assets into ${resRoot}.`);
