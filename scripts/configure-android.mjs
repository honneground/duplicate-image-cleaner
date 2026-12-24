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

// 1. Configure AndroidManifest.xml with standard Photos permissions (no MANAGE_EXTERNAL_STORAGE).
let xml = fs.readFileSync(manifestPath, "utf8");

// Strip MANAGE_EXTERNAL_STORAGE if present from a template.
xml = xml.replace(/\s*<uses-permission\s+android:name="android\.permission\.MANAGE_EXTERNAL_STORAGE"\s*\/>/g, "");

const permissions = [
  '    <uses-permission android:name="android.permission.READ_MEDIA_IMAGES" />',
  '    <uses-permission android:name="android.permission.READ_EXTERNAL_STORAGE" android:maxSdkVersion="32" />',
  '    <uses-permission android:name="android.permission.WRITE_EXTERNAL_STORAGE" android:maxSdkVersion="29" />',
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
console.log("Updated AndroidManifest.xml with Photos permissions.");

// 2. Patch MainActivity.kt for edge-to-edge insets, Photos permission, MediaStore Trash/Delete,
//    file-manager launch, and live light/dark system bar theming.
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
import android.app.Activity
import android.content.ContentUris
import android.content.Intent
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.graphics.Color
import android.media.MediaScannerConnection
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.DocumentsContract
import android.provider.MediaStore
import android.provider.Settings
import android.view.View
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.ActivityResultLauncher
import androidx.activity.result.IntentSenderRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

class MainActivity : TauriActivity() {
  override val handleBackNavigation: Boolean = false

  private var webViewRef: WebView? = null
  private lateinit var mediaActionLauncher: ActivityResultLauncher<IntentSenderRequest>
  private var pendingCleanupCount: Int = 0
  private var pendingCleanupSkipped: Int = 0
  private val prefsName = "dic_permissions"
  private val prefRequestedPhotos = "requested_photos"
  private val reqPhotosCode = 1001

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)

    mediaActionLauncher = registerForActivityResult(
      ActivityResultContracts.StartIntentSenderForResult()
    ) { result ->
      if (result.resultCode == Activity.RESULT_OK) {
        emitMediaCleanupResult(
          ok = true,
          count = pendingCleanupCount,
          skipped = pendingCleanupSkipped,
          cancelled = false,
          error = ""
        )
      } else {
        emitMediaCleanupResult(
          ok = false,
          count = 0,
          skipped = 0,
          cancelled = true,
          error = ""
        )
      }
      pendingCleanupCount = 0
      pendingCleanupSkipped = 0
    }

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

    val backCallback = object : OnBackPressedCallback(true) {
      override fun handleOnBackPressed() {
        val wv = webViewRef
        if (wv == null) {
          isEnabled = false
          onBackPressedDispatcher.onBackPressed()
          isEnabled = true
          return
        }
        wv.evaluateJavascript(
          "(function(){ return window.__handleAndroidBack ? Boolean(window.__handleAndroidBack()) : false; })()"
        ) { result ->
          if (result != "true") {
            isEnabled = false
            onBackPressedDispatcher.onBackPressed()
            isEnabled = true
          }
        }
      }
    }
    onBackPressedDispatcher.addCallback(this, backCallback)
  }

  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    webViewRef = webView
    webView.overScrollMode = View.OVER_SCROLL_NEVER
    webView.addJavascriptInterface(SystemBarsBridge(), "AndroidSystemBars")
  }

  override fun onResume() {
    super.onResume()
    notifyPhotoPermission()
  }

  @Suppress("DEPRECATION")
  override fun onRequestPermissionsResult(
    requestCode: Int,
    permissions: Array<out String>,
    grantResults: IntArray
  ) {
    super.onRequestPermissionsResult(requestCode, permissions, grantResults)
    if (requestCode == reqPhotosCode) {
      notifyPhotoPermission()
    }
  }

  private fun requiredPhotoPermissions(): Array<String> {
    return when {
      Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU -> {
        arrayOf(Manifest.permission.READ_MEDIA_IMAGES)
      }
      Build.VERSION.SDK_INT >= Build.VERSION_CODES.R -> {
        arrayOf(Manifest.permission.READ_EXTERNAL_STORAGE)
      }
      else -> {
        arrayOf(
          Manifest.permission.READ_EXTERNAL_STORAGE,
          Manifest.permission.WRITE_EXTERNAL_STORAGE
        )
      }
    }
  }

  private fun hasPhotoAccess(): Boolean {
    return requiredPhotoPermissions().all { perm ->
      ContextCompat.checkSelfPermission(this, perm) == PackageManager.PERMISSION_GRANTED
    }
  }

  private fun requestPhotoAccess() {
    val perms = requiredPhotoPermissions()
    val prefs = getSharedPreferences(prefsName, MODE_PRIVATE)
    val requestedOnce = prefs.getBoolean(prefRequestedPhotos, false)
    val canShowRationale = perms.any { ActivityCompat.shouldShowRequestPermissionRationale(this, it) }

    if (requestedOnce && !canShowRationale && !hasPhotoAccess()) {
      val intent = Intent(
        Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
        Uri.parse("package:$packageName")
      )
      startActivity(intent)
      return
    }

    prefs.edit().putBoolean(prefRequestedPhotos, true).apply()
    ActivityCompat.requestPermissions(this, perms, reqPhotosCode)
  }

  private fun queryMediaUriByPath(collection: Uri, filePath: String): Uri? {
    val projection = arrayOf(MediaStore.MediaColumns._ID)
    val selection = "\${MediaStore.MediaColumns.DATA} = ?"
    return try {
      contentResolver.query(collection, projection, selection, arrayOf(filePath), null)?.use { cursor ->
        if (cursor.moveToFirst()) {
          val id = cursor.getLong(cursor.getColumnIndexOrThrow(MediaStore.MediaColumns._ID))
          ContentUris.withAppendedId(collection, id)
        } else {
          null
        }
      }
    } catch (_: Exception) {
      null
    }
  }

  private fun resolveMediaUri(rawPath: String): Uri? {
    val canonical = try {
      File(rawPath).canonicalPath
    } catch (_: Exception) {
      rawPath
    }
    val candidates = linkedSetOf(rawPath, canonical)
    for (p in candidates) {
      queryMediaUriByPath(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, p)?.let { return it }
      queryMediaUriByPath(MediaStore.Files.getContentUri("external"), p)?.let { return it }
    }

    // Trigger MediaScanner once for newly written files not yet indexed.
    var scannedUri: Uri? = null
    val latch = CountDownLatch(1)
    try {
      MediaScannerConnection.scanFile(
        this,
        arrayOf(canonical),
        null
      ) { _, uri ->
        scannedUri = uri
        latch.countDown()
      }
      latch.await(3, TimeUnit.SECONDS)
    } catch (_: Exception) {
    }
    if (scannedUri != null) {
      return scannedUri
    }
    for (p in candidates) {
      queryMediaUriByPath(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, p)?.let { return it }
      queryMediaUriByPath(MediaStore.Files.getContentUri("external"), p)?.let { return it }
    }
    return null
  }

  private fun startMediaCleanup(pathsJson: String, mode: String) {
    Thread {
      val paths = try {
        val arr = JSONArray(pathsJson)
        List(arr.length()) { i -> arr.getString(i) }
      } catch (e: Exception) {
        emitMediaCleanupResult(false, 0, 0, false, "Invalid cleanup request: \${e.message}")
        return@Thread
      }

      if (paths.isEmpty()) {
        emitMediaCleanupResult(false, 0, 0, false, "No files selected")
        return@Thread
      }

      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
        val uris = ArrayList<Uri>(paths.size)
        var skipped = 0
        for (p in paths) {
          val uri = resolveMediaUri(p)
          if (uri != null) {
            uris.add(uri)
          } else {
            skipped++
          }
        }
        if (uris.isEmpty()) {
          emitMediaCleanupResult(
            ok = false,
            count = 0,
            skipped = skipped,
            cancelled = false,
            error = "Selected photos were not found in Android MediaStore"
          )
          return@Thread
        }

        try {
          val pendingIntent = if (mode == "trash") {
            MediaStore.createTrashRequest(contentResolver, uris, true)
          } else {
            MediaStore.createDeleteRequest(contentResolver, uris)
          }
          runOnUiThread {
            pendingCleanupCount = uris.size
            pendingCleanupSkipped = skipped
            try {
              val request = IntentSenderRequest.Builder(pendingIntent.intentSender).build()
              mediaActionLauncher.launch(request)
            } catch (e: Exception) {
              pendingCleanupCount = 0
              pendingCleanupSkipped = 0
              emitMediaCleanupResult(false, 0, skipped, false, e.message ?: "Could not open system confirmation")
            }
          }
        } catch (e: Exception) {
          emitMediaCleanupResult(false, 0, skipped, false, e.message ?: "MediaStore request failed")
        }
      } else {
        var deleted = 0
        var failed = 0
        val deletedPaths = ArrayList<String>()
        for (p in paths) {
          val f = File(p)
          if (f.exists() && f.delete()) {
            deleted++
            deletedPaths.add(p)
          } else {
            failed++
          }
        }
        if (deletedPaths.isNotEmpty()) {
          MediaScannerConnection.scanFile(this, deletedPaths.toTypedArray(), null, null)
        }
        emitMediaCleanupResult(deleted > 0, deleted, failed, false, if (deleted == 0) "Could not delete selected files" else "")
      }
    }.start()
  }

  private fun emitMediaCleanupResult(
    ok: Boolean,
    count: Int,
    skipped: Int,
    cancelled: Boolean,
    error: String
  ) {
    val payload = JSONObject()
      .put("ok", ok)
      .put("count", count)
      .put("skipped", skipped)
      .put("cancelled", cancelled)
      .put("error", error)
      .toString()
    runOnUiThread {
      webViewRef?.evaluateJavascript(
        "window.dispatchEvent(new CustomEvent('android-media-cleanup',{detail:$payload}));",
        null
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
      if (rel == null) {
        return false
      }
      val docId = if (rel.isEmpty()) "primary:" else "primary:$rel"
      val docUri = DocumentsContract.buildDocumentUri(
        "com.android.externalstorage.documents",
        docId
      )

      // 1. Direct directory view URI (no FLAG_GRANT_READ_URI_PERMISSION to avoid SecurityException).
      try {
        val intent = Intent(Intent.ACTION_VIEW).apply {
          setDataAndType(docUri, DocumentsContract.Document.MIME_TYPE_DIR)
          putExtra(DocumentsContract.EXTRA_INITIAL_URI, docUri)
          addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        startActivity(intent)
        return true
      } catch (_: Exception) {
      }

      // 2. Explicit Android Files / DocumentsUI packages.
      for (pkg in listOf("com.google.android.documentsui", "com.android.documentsui")) {
        try {
          val intent = Intent(Intent.ACTION_VIEW).apply {
            setDataAndType(docUri, DocumentsContract.Document.MIME_TYPE_DIR)
            putExtra(DocumentsContract.EXTRA_INITIAL_URI, docUri)
            setPackage(pkg)
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
          }
          startActivity(intent)
          return true
        } catch (_: Exception) {
        }
      }

      // 3. Storage root URI with initial directory hint.
      try {
        val rootUri = DocumentsContract.buildRootUri(
          "com.android.externalstorage.documents",
          "primary"
        )
        val fallback = Intent(Intent.ACTION_VIEW).apply {
          setDataAndType(rootUri, "vnd.android.document/root")
          putExtra(DocumentsContract.EXTRA_INITIAL_URI, docUri)
          addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        startActivity(fallback)
        return true
      } catch (_: Exception) {
      }

      false
    } catch (_: Exception) {
      false
    }
  }

  private fun notifyPhotoPermission() {
    val granted = hasPhotoAccess()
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
    fun hasPhotoAccess(): Boolean = this@MainActivity.hasPhotoAccess()

    @JavascriptInterface
    fun requestPhotoAccess() {
      runOnUiThread { this@MainActivity.requestPhotoAccess() }
    }

    @JavascriptInterface
    fun supportsTrash(): Boolean = Build.VERSION.SDK_INT >= Build.VERSION_CODES.R

    @JavascriptInterface
    fun openFolder(path: String): Boolean = openFolderInFileManager(path)

    @JavascriptInterface
    fun mediaCleanup(pathsJson: String, mode: String) {
      startMediaCleanup(pathsJson, mode)
    }
  }
}
`;

fs.writeFileSync(mainActivityPath, mainActivityKt, "utf8");
console.log(`Updated ${mainActivityPath} with Photos permission, MediaStore Trash/Delete, and theme bridge.`);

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
