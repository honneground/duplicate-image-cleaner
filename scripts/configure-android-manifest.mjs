import fs from "node:fs";
import path from "node:path";

const manifestPath = path.resolve(
  process.cwd(),
  "src-tauri",
  "gen",
  "android",
  "app",
  "src",
  "main",
  "AndroidManifest.xml"
);

if (!fs.existsSync(manifestPath)) {
  console.error(`AndroidManifest.xml not found at ${manifestPath}`);
  process.exit(1);
}

let xml = fs.readFileSync(manifestPath, "utf8");

const permissions = [
  '    <uses-permission android:name="android.permission.READ_MEDIA_IMAGES" />',
  '    <uses-permission android:name="android.permission.READ_EXTERNAL_STORAGE" android:maxSdkVersion="32" />',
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
