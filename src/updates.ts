export const REPO_URL = "https://github.com/honneground/duplicate-image-cleaner";
export const RELEASES_URL = `${REPO_URL}/releases`;
export const LATEST_RELEASE_API =
  "https://api.github.com/repos/honneground/duplicate-image-cleaner/releases/latest";

export type UpdateCheckResult =
  | {
      status: "up_to_date";
      currentVersion: string;
      latestVersion: string;
      url: string;
    }
  | {
      status: "available";
      currentVersion: string;
      latestVersion: string;
      tag: string;
      url: string;
      notes: string;
      publishedAt: string | null;
    }
  | {
      status: "error";
      message: string;
      releasesUrl: string;
    };

function parseVersion(raw: string): { core: number[]; pre: string[] } {
  const cleaned = raw.trim().replace(/^v/i, "").split("+")[0];
  const [corePart, ...preParts] = cleaned.split("-");
  const core = corePart.split(".").map((seg) => {
    const num = Number.parseInt(seg, 10);
    return Number.isFinite(num) && num >= 0 ? num : 0;
  });
  const preRaw = preParts.join("-");
  const pre = preRaw ? preRaw.split(".").filter(Boolean) : [];
  return { core, pre };
}

/** Compare semver-like versions (`v0.3.10` > `0.3.4`, `0.3.5` > `0.3.5-rc.1`). */
export function compareVersions(a: string, b: string): number {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  const len = Math.max(pa.core.length, pb.core.length);
  for (let i = 0; i < len; i++) {
    const na = pa.core[i] ?? 0;
    const nb = pb.core[i] ?? 0;
    if (na !== nb) return na > nb ? 1 : -1;
  }

  if (pa.pre.length === 0 && pb.pre.length === 0) return 0;
  if (pa.pre.length === 0) return 1;
  if (pb.pre.length === 0) return -1;

  const preLen = Math.max(pa.pre.length, pb.pre.length);
  for (let i = 0; i < preLen; i++) {
    const sa = pa.pre[i];
    const sb = pb.pre[i];
    if (sa === undefined) return -1;
    if (sb === undefined) return 1;
    if (sa === sb) continue;
    const aNum = /^\d+$/.test(sa);
    const bNum = /^\d+$/.test(sb);
    if (aNum && bNum) return Number(sa) > Number(sb) ? 1 : -1;
    if (aNum) return -1;
    if (bNum) return 1;
    return sa.localeCompare(sb, "en");
  }
  return 0;
}

type GitHubReleasePayload = {
  tag_name?: string;
  html_url?: string;
  body?: string | null;
  published_at?: string | null;
};

export async function checkForUpdates(
  currentVersion: string,
  fetchImpl: typeof fetch = fetch
): Promise<UpdateCheckResult> {
  const controller = new AbortController();
  const timer = globalThis.setTimeout(() => controller.abort(), 10_000);
  try {
    const response = await fetchImpl(LATEST_RELEASE_API, {
      method: "GET",
      headers: {
        Accept: "application/vnd.github+json",
      },
      cache: "no-store",
      signal: controller.signal,
    });

    if (response.status === 403 || response.status === 429) {
      return {
        status: "error",
        message: "GitHub rate limit reached. Try again later or open Releases.",
        releasesUrl: RELEASES_URL,
      };
    }
    if (!response.ok) {
      return {
        status: "error",
        message: `Could not check GitHub (HTTP ${response.status}).`,
        releasesUrl: RELEASES_URL,
      };
    }

    const data = (await response.json()) as GitHubReleasePayload;
    const rawTag = typeof data.tag_name === "string" ? data.tag_name.trim() : "";
    if (!rawTag) {
      return {
        status: "error",
        message: "Latest release response did not include a version tag.",
        releasesUrl: RELEASES_URL,
      };
    }

    const latestVersion = rawTag.replace(/^v/i, "");
    const normalizedCurrent = currentVersion.trim().replace(/^v/i, "");
    const safeUrl =
      typeof data.html_url === "string" && data.html_url.startsWith(REPO_URL)
        ? data.html_url
        : RELEASES_URL;

    if (compareVersions(latestVersion, normalizedCurrent) > 0) {
      return {
        status: "available",
        currentVersion: normalizedCurrent,
        latestVersion,
        tag: rawTag,
        url: safeUrl,
        notes: typeof data.body === "string" ? data.body.trim() : "",
        publishedAt: typeof data.published_at === "string" ? data.published_at : null,
      };
    }

    return {
      status: "up_to_date",
      currentVersion: normalizedCurrent,
      latestVersion,
      url: safeUrl,
    };
  } catch (err) {
    const isAbort =
      (err instanceof DOMException && err.name === "AbortError") ||
      (err instanceof Error && err.name === "AbortError");
    return {
      status: "error",
      message: isAbort
        ? "Request timed out while contacting GitHub."
        : "Could not reach GitHub. Check your connection or open Releases.",
      releasesUrl: RELEASES_URL,
    };
  } finally {
    globalThis.clearTimeout(timer);
  }
}

export function expectedAndroidAssetName(tag: string, arch?: string): string | null {
  const cleanTag = tag.trim().startsWith("v") ? tag.trim() : `v${tag.trim()}`;
  if (arch === "arm64") {
    return `duplicate-image-cleaner-${cleanTag}-android-arm64.apk`;
  }
  if (arch === "x64") {
    return `duplicate-image-cleaner-${cleanTag}-android-x64.apk`;
  }
  return null;
}
