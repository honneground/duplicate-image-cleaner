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
  '    <uses-permission android:name="android.permission.INTERNET" />',
  '    <uses-permission android:name="android.permission.REQUEST_INSTALL_PACKAGES" />',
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

// Configure FileProvider cache path for verified in-app APK updates without duplicating an existing provider.
let fileProviderAuthorityExpr = '"$packageName.fileprovider"';
const fpRegex = /<provider\b[\s\S]*?android:name="androidx\.core\.content\.FileProvider"[\s\S]*?<\/provider>/;
const existingFpMatch = xml.match(fpRegex);
if (existingFpMatch) {
  const fpBlock = existingFpMatch[0];
  const authMatch = fpBlock.match(/android:authorities="([^"]+)"/);
  if (authMatch) {
    const rawAuth = authMatch[1];
    fileProviderAuthorityExpr = rawAuth.includes("${applicationId}")
      ? `"${rawAuth.replace(/\$\{applicationId\}/g, "$packageName")}"`
      : `"${rawAuth}"`;
  }
  const resMatch = fpBlock.match(/android:resource="@xml\/([^"]+)"/);
  const xmlName = resMatch ? resMatch[1] : "file_paths";
  const fpXmlPath = path.join(resRoot, "xml", `${xmlName}.xml`);
  if (fs.existsSync(fpXmlPath)) {
    let fpXml = fs.readFileSync(fpXmlPath, "utf8");
    if (!fpXml.includes('path="updates/"')) {
      fpXml = fpXml.replace(
        "</paths>",
        '    <cache-path name="dic_updates" path="updates/" />\n</paths>'
      );
      fs.writeFileSync(fpXmlPath, fpXml, "utf8");
    }
  } else {
    fs.mkdirSync(path.dirname(fpXmlPath), { recursive: true });
    fs.writeFileSync(
      fpXmlPath,
      '<?xml version="1.0" encoding="utf-8"?>\n<paths>\n    <cache-path name="dic_updates" path="updates/" />\n</paths>\n',
      "utf8"
    );
  }
  console.log(`Reused existing FileProvider (${xmlName}.xml).`);
} else {
  const fpXmlPath = path.join(resRoot, "xml", "dic_update_paths.xml");
  fs.mkdirSync(path.dirname(fpXmlPath), { recursive: true });
  fs.writeFileSync(
    fpXmlPath,
    '<?xml version="1.0" encoding="utf-8"?>\n<paths>\n    <cache-path name="dic_updates" path="updates/" />\n</paths>\n',
    "utf8"
  );
  const providerSnippet = `        <provider
            android:name="androidx.core.content.FileProvider"
            android:authorities="\${applicationId}.fileprovider"
            android:exported="false"
            android:grantUriPermissions="true">
            <meta-data
                android:name="android.support.FILE_PROVIDER_PATHS"
                android:resource="@xml/dic_update_paths" />
        </provider>`;
  xml = xml.replace("</application>", `${providerSnippet}\n    </application>`);
  console.log("Added FileProvider with dic_update_paths.xml.");
}

fs.writeFileSync(manifestPath, xml, "utf8");
console.log("Updated AndroidManifest.xml with Photos and update permissions.");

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
import android.content.ClipData
import android.content.ClipboardManager
import android.content.ContentUris
import android.content.ContentValues
import android.content.Context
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
import android.webkit.MimeTypeMap
import android.webkit.WebView
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.ActivityResultLauncher
import androidx.activity.result.IntentSenderRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

class MainActivity : TauriActivity() {
  override val handleBackNavigation: Boolean = false

  private var webViewRef: WebView? = null
  private lateinit var mediaActionLauncher: ActivityResultLauncher<IntentSenderRequest>
  private lateinit var mediaMoveLauncher: ActivityResultLauncher<IntentSenderRequest>
  private lateinit var safTreeLauncher: ActivityResultLauncher<Intent>
  private lateinit var safDeleteLauncher: ActivityResultLauncher<IntentSenderRequest>
  private var pendingCleanupCount: Int = 0
  private var pendingCleanupSkipped: Int = 0
  private var pendingMoveUris: ArrayList<Uri> = ArrayList()
  private var pendingMoveRelPath: String = ""
  private var pendingMoveSkipped: Int = 0
  private var pendingSafCount: Int = 0
  private var pendingSafSkipped: Int = 0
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

    mediaMoveLauncher = registerForActivityResult(
      ActivityResultContracts.StartIntentSenderForResult()
    ) { result ->
      val uris = ArrayList(pendingMoveUris)
      val relPath = pendingMoveRelPath
      val skipped = pendingMoveSkipped
      pendingMoveUris.clear()
      pendingMoveRelPath = ""
      pendingMoveSkipped = 0

      if (result.resultCode != Activity.RESULT_OK) {
        emitMediaCleanupResult(
          ok = false,
          count = 0,
          skipped = 0,
          cancelled = true,
          error = ""
        )
        return@registerForActivityResult
      }

      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
        Thread {
          applyMediaRelativePathMove(uris, relPath, skipped)
        }.start()
      } else {
        emitMediaCleanupResult(false, 0, skipped, false, "MediaStore move requires Android 11+")
      }
    }

    safTreeLauncher = registerForActivityResult(
      ActivityResultContracts.StartActivityForResult()
    ) { result ->
      val treeUri = if (result.resultCode == Activity.RESULT_OK) result.data?.data else null
      if (treeUri == null) {
        emitSafFolderResult(uri = "", label = "", cancelled = true)
        return@registerForActivityResult
      }
      try {
        val flags = Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION
        contentResolver.takePersistableUriPermission(treeUri, flags)
      } catch (_: Exception) {
      }
      val label = describeSafTreeUri(treeUri)
      emitSafFolderResult(uri = treeUri.toString(), label = label, cancelled = false)
    }

    safDeleteLauncher = registerForActivityResult(
      ActivityResultContracts.StartIntentSenderForResult()
    ) { result ->
      val count = pendingSafCount
      val skipped = pendingSafSkipped
      pendingSafCount = 0
      pendingSafSkipped = 0
      if (result.resultCode == Activity.RESULT_OK) {
        emitMediaCleanupResult(
          ok = true,
          count = count,
          skipped = skipped,
          cancelled = false,
          error = ""
        )
      } else {
        emitMediaCleanupResult(
          ok = false,
          count = 0,
          skipped = skipped,
          cancelled = true,
          error = "Copied to destination folder, but original deletion was cancelled"
        )
      }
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
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      webView.defaultFocusHighlightEnabled = false
    }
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

  private fun emitSafFolderResult(
    uri: String,
    label: String,
    cancelled: Boolean
  ) {
    val payload = JSONObject()
      .put("uri", uri)
      .put("label", label)
      .put("cancelled", cancelled)
      .toString()
    runOnUiThread {
      webViewRef?.evaluateJavascript(
        "window.dispatchEvent(new CustomEvent('android-saf-folder',{detail:$payload}));",
        null
      )
    }
  }

  private fun describeSafTreeUri(treeUri: Uri): String {
    return try {
      val docId = DocumentsContract.getTreeDocumentId(treeUri)
      when {
        docId == "primary:" -> "/storage/emulated/0"
        docId.startsWith("primary:") -> "/storage/emulated/0/\${docId.removePrefix("primary:").trim('/')}"
        else -> docId
      }
    } catch (_: Exception) {
      treeUri.lastPathSegment ?: treeUri.toString()
    }
  }

  private fun normalizeMediaRelativePath(rawTarget: String): String? {
    val cleaned = rawTarget.replace("\\\\", "/").trim().trimEnd('/')
    val withoutPrefix = when {
      cleaned == "/storage/emulated/0" || cleaned == "/sdcard" -> return null
      cleaned.startsWith("/storage/emulated/0/") -> cleaned.removePrefix("/storage/emulated/0/")
      cleaned.startsWith("/sdcard/") -> cleaned.removePrefix("/sdcard/")
      else -> cleaned.trimStart('/')
    }
    if (withoutPrefix.isEmpty()) return null
    val segments = withoutPrefix.split('/').filter { it.isNotEmpty() }
    if (segments.isEmpty()) return null
    if (segments.any { it == "." || it == ".." || it.contains('\\u0000') }) return null
    val root = when (segments[0].lowercase()) {
      "pictures" -> "Pictures"
      "dcim" -> "DCIM"
      else -> return null
    }
    val normalized = if (segments.size == 1) {
      "$root/"
    } else {
      "$root/\${segments.drop(1).joinToString("/")}/"
    }
    return normalized
  }

  private fun splitFileName(name: String): Pair<String, String> {
    val dot = name.lastIndexOf('.')
    return if (dot > 0 && dot < name.length - 1) {
      name.substring(0, dot) to name.substring(dot)
    } else {
      name to ""
    }
  }

  private fun queryDisplayName(uri: Uri): String? {
    return try {
      contentResolver.query(uri, arrayOf(MediaStore.MediaColumns.DISPLAY_NAME), null, null, null)?.use { c ->
        if (c.moveToFirst()) c.getString(0) else null
      }
    } catch (_: Exception) {
      null
    }
  }

  private fun applyMediaRelativePathMove(uris: List<Uri>, relPath: String, initialSkipped: Int) {
    var moved = 0
    var failed = initialSkipped
    var lastError = ""
    for (uri in uris) {
      try {
        val values = ContentValues().apply {
          put(MediaStore.MediaColumns.RELATIVE_PATH, relPath)
        }
        val directUpdated = try {
          contentResolver.update(uri, values, null, null)
        } catch (_: Exception) {
          0
        }
        if (directUpdated > 0) {
          moved++
          continue
        }

        val currentName = queryDisplayName(uri) ?: "image"
        val (stem, ext) = splitFileName(currentName)
        var renamed = false
        for (i in 1..999) {
          val candidate = "$stem ($i)$ext"
          val retryValues = ContentValues().apply {
            put(MediaStore.MediaColumns.RELATIVE_PATH, relPath)
            put(MediaStore.MediaColumns.DISPLAY_NAME, candidate)
          }
          val updated = try {
            contentResolver.update(uri, retryValues, null, null)
          } catch (_: Exception) {
            0
          }
          if (updated > 0) {
            renamed = true
            break
          }
        }
        if (renamed) {
          moved++
        } else {
          failed++
          lastError = "Could not move $currentName into $relPath"
        }
      } catch (e: Exception) {
        failed++
        lastError = e.message ?: "Failed to update MediaStore path"
      }
    }
    emitMediaCleanupResult(
      ok = moved > 0,
      count = moved,
      skipped = failed,
      cancelled = false,
      error = if (moved == 0) lastError.ifEmpty { "Could not move selected photos" } else ""
    )
  }

  private fun startMediaMoveToFolder(pathsJson: String, targetDir: String) {
    Thread {
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) {
        emitMediaCleanupResult(false, 0, 0, false, "MediaStore move requires Android 11+")
        return@Thread
      }
      val relPath = normalizeMediaRelativePath(targetDir)
      if (relPath == null) {
        emitMediaCleanupResult(
          false,
          0,
          0,
          false,
          "Destination must be inside Pictures/ or DCIM/ (or enable SAF in Settings)"
        )
        return@Thread
      }
      val paths = try {
        val arr = JSONArray(pathsJson)
        List(arr.length()) { i -> arr.getString(i) }
      } catch (e: Exception) {
        emitMediaCleanupResult(false, 0, 0, false, "Invalid move request: \${e.message}")
        return@Thread
      }
      if (paths.isEmpty()) {
        emitMediaCleanupResult(false, 0, 0, false, "No files selected")
        return@Thread
      }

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
          false,
          0,
          skipped,
          false,
          "Selected photos were not found in Android MediaStore"
        )
        return@Thread
      }

      try {
        val pendingIntent = MediaStore.createWriteRequest(contentResolver, uris)
        runOnUiThread {
          pendingMoveUris = uris
          pendingMoveRelPath = relPath
          pendingMoveSkipped = skipped
          try {
            val request = IntentSenderRequest.Builder(pendingIntent.intentSender).build()
            mediaMoveLauncher.launch(request)
          } catch (e: Exception) {
            pendingMoveUris.clear()
            pendingMoveRelPath = ""
            pendingMoveSkipped = 0
            emitMediaCleanupResult(false, 0, skipped, false, e.message ?: "Could not open system confirmation")
          }
        }
      } catch (e: Exception) {
        emitMediaCleanupResult(false, 0, skipped, false, e.message ?: "MediaStore write request failed")
      }
    }.start()
  }

  private fun startSafMoveToFolder(pathsJson: String, treeUriString: String) {
    Thread {
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) {
        emitMediaCleanupResult(false, 0, 0, false, "SAF move is only used on Android 11+")
        return@Thread
      }
      val paths = try {
        val arr = JSONArray(pathsJson)
        List(arr.length()) { i -> arr.getString(i) }
      } catch (e: Exception) {
        emitMediaCleanupResult(false, 0, 0, false, "Invalid move request: \${e.message}")
        return@Thread
      }
      if (paths.isEmpty()) {
        emitMediaCleanupResult(false, 0, 0, false, "No files selected")
        return@Thread
      }
      val treeUri = try {
        Uri.parse(treeUriString)
      } catch (_: Exception) {
        emitMediaCleanupResult(false, 0, 0, false, "Invalid destination folder URI")
        return@Thread
      }
      val treeDocId = try {
        DocumentsContract.getTreeDocumentId(treeUri)
      } catch (_: Exception) {
        emitMediaCleanupResult(false, 0, 0, false, "Destination folder permission is invalid. Choose it again.")
        return@Thread
      }
      val treeDocUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, treeDocId)
      val childrenUri = DocumentsContract.buildChildDocumentsUriUsingTree(treeUri, treeDocId)

      val existingNames = HashSet<String>()
      try {
        contentResolver.query(
          childrenUri,
          arrayOf(DocumentsContract.Document.COLUMN_DISPLAY_NAME),
          null,
          null,
          null
        )?.use { cursor ->
          while (cursor.moveToNext()) {
            val name = cursor.getString(0)
            if (!name.isNullOrEmpty()) existingNames.add(name.lowercase())
          }
        }
      } catch (_: SecurityException) {
        emitMediaCleanupResult(false, 0, 0, false, "Folder permission expired. Choose the destination folder again.")
        return@Thread
      } catch (e: Exception) {
        emitMediaCleanupResult(false, 0, 0, false, e.message ?: "Could not access destination folder")
        return@Thread
      }

      val urisToDelete = ArrayList<Uri>(paths.size)
      var failed = 0
      var lastError = ""
      val buffer = ByteArray(64 * 1024)

      for (p in paths) {
        val src = File(p)
        if (!src.isFile) {
          failed++
          lastError = "File missing: \${src.name}"
          continue
        }
        val mediaUri = resolveMediaUri(p)
        if (mediaUri == null) {
          failed++
          lastError = "Not found in MediaStore: \${src.name}"
          continue
        }
        val expectedLength = src.length()
        val (stem, ext) = splitFileName(src.name)
        var candidateName = src.name
        var suffix = 1
        while (existingNames.contains(candidateName.lowercase()) && suffix <= 9999) {
          candidateName = "$stem ($suffix)$ext"
          suffix++
        }
        val cleanExt = ext.removePrefix(".").lowercase()
        val mime = if (cleanExt.isNotEmpty()) {
          MimeTypeMap.getSingleton().getMimeTypeFromExtension(cleanExt) ?: "application/octet-stream"
        } else {
          "application/octet-stream"
        }

        var createdUri: Uri? = null
        try {
          createdUri = DocumentsContract.createDocument(contentResolver, treeDocUri, mime, candidateName)
          if (createdUri == null) {
            failed++
            lastError = "Could not create $candidateName"
            continue
          }
          var copied = 0L
          contentResolver.openOutputStream(createdUri, "w")?.use { out ->
            FileInputStream(src).use { input ->
              while (true) {
                val read = input.read(buffer)
                if (read <= 0) break
                out.write(buffer, 0, read)
                copied += read
              }
              out.flush()
            }
          } ?: throw IllegalStateException("Could not open destination output stream")

          if (copied != expectedLength) {
            try {
              DocumentsContract.deleteDocument(contentResolver, createdUri)
            } catch (_: Exception) {
            }
            failed++
            lastError = "Copy verification failed for \${src.name}"
            continue
          }
          existingNames.add(candidateName.lowercase())
          urisToDelete.add(mediaUri)
        } catch (e: Exception) {
          if (createdUri != null) {
            try {
              DocumentsContract.deleteDocument(contentResolver, createdUri)
            } catch (_: Exception) {
            }
          }
          failed++
          lastError = e.message ?: "Failed to copy \${src.name}"
        }
      }

      if (urisToDelete.isEmpty()) {
        emitMediaCleanupResult(
          false,
          0,
          failed,
          false,
          lastError.ifEmpty { "Could not copy selected photos to destination folder" }
        )
        return@Thread
      }

      try {
        val pendingIntent = MediaStore.createDeleteRequest(contentResolver, urisToDelete)
        runOnUiThread {
          pendingSafCount = urisToDelete.size
          pendingSafSkipped = failed
          try {
            val request = IntentSenderRequest.Builder(pendingIntent.intentSender).build()
            safDeleteLauncher.launch(request)
          } catch (e: Exception) {
            pendingSafCount = 0
            pendingSafSkipped = 0
            emitMediaCleanupResult(
              false,
              0,
              failed,
              false,
              "Copied \${urisToDelete.size} file(s), but could not open delete confirmation: \${e.message}"
            )
          }
        }
      } catch (e: Exception) {
        emitMediaCleanupResult(
          false,
          0,
          failed,
          false,
          "Copied \${urisToDelete.size} file(s), but delete request failed: \${e.message}"
        )
      }
    }.start()
  }

  private fun notifyMediaScan(pathsJson: String) {
    Thread {
      try {
        val arr = JSONArray(pathsJson)
        val paths = Array(arr.length()) { i -> arr.getString(i) }
        if (paths.isNotEmpty()) {
          MediaScannerConnection.scanFile(this, paths, null, null)
        }
      } catch (_: Exception) {
      }
    }.start()
  }

  private fun launchSafFolderPicker() {
    val intent = Intent(Intent.ACTION_OPEN_DOCUMENT_TREE).apply {
      addFlags(
        Intent.FLAG_GRANT_READ_URI_PERMISSION or
          Intent.FLAG_GRANT_WRITE_URI_PERMISSION or
          Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION or
          Intent.FLAG_GRANT_PREFIX_URI_PERMISSION
      )
    }
    try {
      safTreeLauncher.launch(intent)
    } catch (_: Exception) {
      emitSafFolderResult(uri = "", label = "", cancelled = true)
    }
  }

  private fun copyTextToClipboard(text: String): Boolean {
    var copied = false
    val latch = CountDownLatch(1)
    runOnUiThread {
      try {
        val manager = getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
        if (manager != null) {
          manager.setPrimaryClip(ClipData.newPlainText("Duplicate Image Cleaner", text))
          copied = true
        }
      } catch (_: Exception) {
        copied = false
      } finally {
        latch.countDown()
      }
    }
    try {
      latch.await(2, TimeUnit.SECONDS)
    } catch (_: Exception) {
    }
    return copied
  }

  private fun openExternalUrl(url: String): Boolean {
    if (!url.startsWith("https://github.com/honneground/duplicate-image-cleaner")) {
      return false
    }
    return try {
      val intent = Intent(Intent.ACTION_VIEW, Uri.parse(url)).apply {
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      }
      startActivity(intent)
      true
    } catch (_: Exception) {
      false
    }
  }

  private fun canInstallUpdates(): Boolean {
    return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      packageManager.canRequestPackageInstalls()
    } else {
      true
    }
  }

  private fun openInstallPermissionSettings() {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      try {
        val intent = Intent(
          Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
          Uri.parse("package:$packageName")
        ).apply {
          addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        startActivity(intent)
      } catch (_: Exception) {
      }
    }
  }

  private fun emitUpdateProgress(phase: String, done: Long, total: Long) {
    val payload = JSONObject()
      .put("phase", phase)
      .put("done", done)
      .put("total", total)
      .toString()
    runOnUiThread {
      webViewRef?.evaluateJavascript(
        "window.dispatchEvent(new CustomEvent('android-update-progress',{detail:$payload}));",
        null
      )
    }
  }

  private fun emitUpdateDownloaded(
    ok: Boolean,
    filePath: String,
    sumsText: String,
    sigB64: String,
    error: String
  ) {
    val payload = JSONObject()
      .put("ok", ok)
      .put("filePath", filePath)
      .put("sumsText", sumsText)
      .put("sigB64", sigB64)
      .put("error", error)
      .toString()
    runOnUiThread {
      webViewRef?.evaluateJavascript(
        "window.dispatchEvent(new CustomEvent('android-update-downloaded',{detail:$payload}));",
        null
      )
    }
  }

  private fun openHttpConnection(urlStr: String): HttpURLConnection {
    var currentUrl = urlStr
    for (i in 0 until 6) {
      val conn = (URL(currentUrl).openConnection() as HttpURLConnection).apply {
        instanceFollowRedirects = true
        connectTimeout = 15000
        readTimeout = 60000
        setRequestProperty("User-Agent", "duplicate-image-cleaner-updater")
      }
      val code = conn.responseCode
      if (code in listOf(301, 302, 303, 307, 308)) {
        val loc = conn.getHeaderField("Location")
        conn.disconnect()
        if (loc.isNullOrBlank()) throw IllegalStateException("Redirect missing Location header")
        currentUrl = loc
        continue
      }
      return conn
    }
    throw IllegalStateException("Too many redirects while downloading update")
  }

  private fun fetchText(urlStr: String): String {
    val conn = openHttpConnection(urlStr)
    try {
      if (conn.responseCode !in 200..299) {
        throw IllegalStateException("HTTP \${conn.responseCode} fetching update metadata")
      }
      return conn.inputStream.bufferedReader(Charsets.UTF_8).use { it.readText() }
    } finally {
      conn.disconnect()
    }
  }

  private fun startAndroidUpdateDownload(tag: String, assetName: String) {
    Thread {
      try {
        val validTag = Regex("^v[0-9]+\\\\.[0-9]+\\\\.[0-9]+([.-][0-9A-Za-z.]+)?$").matches(tag)
        val validAsset = Regex("^duplicate-image-cleaner-v[0-9A-Za-z.-]+-android-(arm64|x64)\\\\.apk$").matches(assetName)
        if (!validTag || !validAsset) {
          emitUpdateDownloaded(false, "", "", "", "Invalid update target")
          return@Thread
        }
        emitUpdateProgress("Preparing update", 0L, 0L)
        val base = "https://github.com/honneground/duplicate-image-cleaner/releases/download/$tag"
        val sumsText = fetchText("$base/SHA256SUMS.txt")
        val sigB64 = fetchText("$base/SHA256SUMS.txt.sig").trim()

        val updatesDir = File(cacheDir, "updates")
        if (!updatesDir.exists()) updatesDir.mkdirs()
        updatesDir.listFiles()?.forEach { f ->
          if (f.isFile && f.name.endsWith(".apk")) f.delete()
        }
        val outFile = File(updatesDir, assetName)

        val conn = openHttpConnection("$base/$assetName")
        try {
          if (conn.responseCode !in 200..299) {
            emitUpdateDownloaded(false, "", "", "", "HTTP \${conn.responseCode} downloading APK")
            return@Thread
          }
          val total = conn.contentLengthLong.coerceAtLeast(0L)
          var done = 0L
          var lastEmit = 0L
          emitUpdateProgress("Downloading update", 0L, total)
          val buffer = ByteArray(64 * 1024)
          conn.inputStream.use { input ->
            FileOutputStream(outFile).use { output ->
              while (true) {
                val n = input.read(buffer)
                if (n <= 0) break
                output.write(buffer, 0, n)
                done += n
                val now = System.currentTimeMillis()
                if (now - lastEmit >= 120L || (total > 0L && done >= total)) {
                  lastEmit = now
                  emitUpdateProgress("Downloading update", done, total)
                }
              }
              output.flush()
            }
          }
        } finally {
          conn.disconnect()
        }

        emitUpdateProgress("Verifying signature", 0L, 0L)
        emitUpdateDownloaded(true, outFile.absolutePath, sumsText, sigB64, "")
      } catch (e: Exception) {
        emitUpdateDownloaded(false, "", "", "", e.message ?: "Update download failed")
      }
    }.start()
  }

  private fun deleteUpdateFile(filePath: String) {
    try {
      val updatesDir = File(cacheDir, "updates").canonicalFile
      val target = File(filePath).canonicalFile
      if (target.parentFile == updatesDir && target.isFile) {
        target.delete()
      }
    } catch (_: Exception) {
    }
  }

  private fun installAndroidApk(filePath: String): String {
    return try {
      val updatesDir = File(cacheDir, "updates").canonicalFile
      val target = File(filePath).canonicalFile
      if (target.parentFile != updatesDir || !target.isFile) {
        return "error:Update file is unavailable"
      }
      if (!canInstallUpdates()) {
        return "needs_permission"
      }
      val authority = ${fileProviderAuthorityExpr}
      val apkUri = FileProvider.getUriForFile(this, authority, target)
      val intent = Intent(Intent.ACTION_VIEW).apply {
        setDataAndType(apkUri, "application/vnd.android.package-archive")
        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
      }
      startActivity(intent)
      "started"
    } catch (e: Exception) {
      "error:\${e.message ?: "Could not launch APK installer"}"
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
    fun apiLevel(): Int = Build.VERSION.SDK_INT

    @JavascriptInterface
    fun copyText(text: String): Boolean = copyTextToClipboard(text)

    @JavascriptInterface
    fun openUrl(url: String): Boolean = openExternalUrl(url)

    @JavascriptInterface
    fun openFolder(path: String): Boolean = openFolderInFileManager(path)

    @JavascriptInterface
    fun pickSafFolder() {
      runOnUiThread { launchSafFolderPicker() }
    }

    @JavascriptInterface
    fun mediaCleanup(pathsJson: String, mode: String) {
      startMediaCleanup(pathsJson, mode)
    }

    @JavascriptInterface
    fun mediaMoveToFolder(pathsJson: String, targetPath: String) {
      startMediaMoveToFolder(pathsJson, targetPath)
    }

    @JavascriptInterface
    fun mediaSafMove(pathsJson: String, treeUri: String) {
      startSafMoveToFolder(pathsJson, treeUri)
    }

    @JavascriptInterface
    fun scanMediaPaths(pathsJson: String) {
      notifyMediaScan(pathsJson)
    }

    @JavascriptInterface
    fun canInstallUpdates(): Boolean = this@MainActivity.canInstallUpdates()

    @JavascriptInterface
    fun openInstallPermissionSettings() {
      runOnUiThread { this@MainActivity.openInstallPermissionSettings() }
    }

    @JavascriptInterface
    fun downloadUpdate(tag: String, assetName: String) {
      startAndroidUpdateDownload(tag, assetName)
    }

    @JavascriptInterface
    fun installUpdateApk(filePath: String): String = installAndroidApk(filePath)

    @JavascriptInterface
    fun deleteUpdateFile(filePath: String) {
      this@MainActivity.deleteUpdateFile(filePath)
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
