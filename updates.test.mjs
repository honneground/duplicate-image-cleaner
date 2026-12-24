import test from "node:test";
import assert from "node:assert/strict";
import {
  checkForUpdates,
  compareVersions,
  expectedAndroidAssetName,
  releasesUrlFor,
} from "./core/ui/src/updates.ts";

const REPO = "honneground/duplicate-image-cleaner";
const RELEASES_URL = releasesUrlFor(REPO);

test("compareVersions handles v-prefix, multi-digit segments, and prereleases", () => {
  assert.equal(compareVersions("0.3.4", "0.3.4"), 0);
  assert.equal(compareVersions("v0.3.4", "0.3.4"), 0);
  assert.equal(compareVersions("0.3.10", "0.3.4"), 1);
  assert.equal(compareVersions("0.3.4", "0.3.10"), -1);
  assert.equal(compareVersions("1.0.0", "0.9.9"), 1);
  assert.equal(compareVersions("0.3.5", "0.3.5-rc.1"), 1);
  assert.equal(compareVersions("0.3.5-rc.1", "0.3.5"), -1);
  assert.equal(compareVersions("0.3.5-rc.2", "0.3.5-rc.1"), 1);
});

test("checkForUpdates reports available update and sanitizes untrusted URL", async () => {
  const res = await checkForUpdates("0.3.4", REPO, async () =>
    new Response(
      JSON.stringify({
        tag_name: "v1.0.0",
        html_url: "https://evil.example/steal",
        body: "New features",
        published_at: "2026-12-25T00:00:00Z",
      }),
      { status: 200, headers: { "Content-Type": "application/json" } }
    )
  );
  assert.equal(res.status, "available");
  assert.equal(res.latestVersion, "1.0.0");
  assert.equal(res.tag, "v1.0.0");
  assert.equal(res.notes, "New features");
  assert.equal(res.url, RELEASES_URL);
});

test("expectedAndroidAssetName maps supported architectures", () => {
  assert.equal(
    expectedAndroidAssetName("v1.0.0", "arm64", "duplicate-image-cleaner"),
    "duplicate-image-cleaner-v1.0.0-android-arm64.apk"
  );
  assert.equal(
    expectedAndroidAssetName("1.0.0", "x64", "duplicate-image-cleaner"),
    "duplicate-image-cleaner-v1.0.0-android-x64.apk"
  );
  assert.equal(expectedAndroidAssetName("v1.0.0", "riscv64", "duplicate-image-cleaner"), null);
});

test("checkForUpdates reports up_to_date when current matches or exceeds latest", async () => {
  const res = await checkForUpdates("1.0.0", REPO, async () =>
    new Response(
      JSON.stringify({
        tag_name: "v0.5.0",
        html_url: "https://github.com/honneground/duplicate-image-cleaner/releases/tag/v0.5.0",
      }),
      { status: 200 }
    )
  );
  assert.equal(res.status, "up_to_date");
});

test("checkForUpdates handles rate limit and network errors gracefully", async () => {
  const limited = await checkForUpdates("1.0.0", REPO, async () => new Response("", { status: 403 }));
  assert.equal(limited.status, "error");
  assert.match(limited.message, /rate limit/i);

  const offline = await checkForUpdates("1.0.0", REPO, async () => {
    throw new TypeError("Failed to fetch");
  });
  assert.equal(offline.status, "error");
  assert.equal(offline.releasesUrl, RELEASES_URL);
});
