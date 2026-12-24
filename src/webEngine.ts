import type { Photo } from "./rules.ts";
import type { ScanMode } from "./settings.ts";
import type { PlatformInfo, ProgressSnapshot, RootFolder, ScanReport } from "./types.ts";

interface WebFileSystemHandle {
  readonly kind: "file" | "directory";
  readonly name: string;
  isSameEntry(other: WebFileSystemHandle): Promise<boolean>;
  queryPermission?(descriptor?: { mode?: "read" | "readwrite" }): Promise<"granted" | "denied" | "prompt">;
  requestPermission?(descriptor?: { mode?: "read" | "readwrite" }): Promise<"granted" | "denied" | "prompt">;
}

interface WebFileSystemWritableStream {
  write(data: BufferSource | Blob | string): Promise<void>;
  close(): Promise<void>;
  abort?(): Promise<void>;
}

interface WebFileSystemFileHandle extends WebFileSystemHandle {
  readonly kind: "file";
  getFile(): Promise<File>;
  createWritable(): Promise<WebFileSystemWritableStream>;
}

interface WebFileSystemDirectoryHandle extends WebFileSystemHandle {
  readonly kind: "directory";
  values(): AsyncIterableIterator<WebFileSystemHandle>;
  getFileHandle(name: string, options?: { create?: boolean }): Promise<WebFileSystemFileHandle>;
  getDirectoryHandle(
    name: string,
    options?: { create?: boolean }
  ): Promise<WebFileSystemDirectoryHandle>;
  removeEntry(name: string, options?: { recursive?: boolean }): Promise<void>;
  resolve?(possibleDescendant: WebFileSystemHandle): Promise<string[] | null>;
}

type ShowDirectoryPickerOptions = {
  id?: string;
  mode?: "read" | "readwrite";
  startIn?:
    | "desktop"
    | "documents"
    | "downloads"
    | "music"
    | "pictures"
    | "videos"
    | WebFileSystemHandle;
};

type ShowDirectoryPickerFn = (
  options?: ShowDirectoryPickerOptions
) => Promise<WebFileSystemDirectoryHandle>;

export type WebCapabilities = {
  isMobileBrowser: boolean;
  supportsFileSystemAccess: boolean;
  readOnly: boolean;
  platformInfo: (version: string) => PlatformInfo;
};

type WebFileEntry = {
  id: number;
  photo: Photo;
  rank: number;
  rootKey: string;
  file: File;
  fileHandle?: WebFileSystemFileHandle;
  parentHandle?: WebFileSystemDirectoryHandle;
  dirChain: WebFileSystemDirectoryHandle[];
  fileName: string;
  hashHex: string;
  mode: ScanMode;
};

type WebSession = {
  mode: ScanMode;
  entriesById: Map<number, WebFileEntry>;
  groups: WebFileEntry[][];
  rootHandles: Map<string, WebFileSystemDirectoryHandle>;
};

const rootHandles = new Map<string, WebFileSystemDirectoryHandle>();
const readOnlyFiles = new Map<string, File[]>();
const destHandles = new Map<string, WebFileSystemDirectoryHandle>();
let currentSession: WebSession | null = null;
let nextId = 1;

export function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export function getWebCapabilities(): WebCapabilities {
  if (typeof window === "undefined") {
    return {
      isMobileBrowser: false,
      supportsFileSystemAccess: false,
      readOnly: true,
      platformInfo: (version) => ({
        version,
        os: "web",
        is_mobile: false,
        supports_trash: false,
        supports_folder_move: false,
        supports_prune_empty: false,
        supports_open_folder: false,
        supports_native_picker: true,
        can_self_install: false,
        suggested_folders: [],
      }),
    };
  }

  const ua = navigator.userAgent || "";
  const isTouchMac = navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1;
  const isMobileBrowser =
    /Android|iPhone|iPad|iPod|Mobile/i.test(ua) || isTouchMac;
  const hasPicker = typeof (window as unknown as { showDirectoryPicker?: unknown }).showDirectoryPicker === "function";
  const supportsFileSystemAccess = !isMobileBrowser && hasPicker;
  const readOnly = !supportsFileSystemAccess;

  return {
    isMobileBrowser,
    supportsFileSystemAccess,
    readOnly,
    platformInfo: (version) => ({
      version,
      os: "web",
      is_mobile: isMobileBrowser,
      supports_trash: false,
      supports_folder_move: supportsFileSystemAccess,
      supports_prune_empty: supportsFileSystemAccess,
      supports_open_folder: false,
      supports_native_picker: true,
      can_self_install: false,
      suggested_folders: [],
    }),
  };
}

function makeUniqueKey(base: string, existing: Iterable<string>): string {
  const taken = new Set(existing);
  if (!taken.has(base)) return base;
  for (let i = 2; i < 10_000; i++) {
    const candidate = `${base} (${i})`;
    if (!taken.has(candidate)) return candidate;
  }
  return `${base} (${Date.now()})`;
}

async function registerDirectoryHandle(
  handle: WebFileSystemDirectoryHandle
): Promise<string | null> {
  for (const existing of rootHandles.values()) {
    try {
      if (await existing.isSameEntry(handle)) {
        return null;
      }
    } catch {
      // Ignore comparison errors on stale handles.
    }
  }
  const key = makeUniqueKey(handle.name || "Folder", [
    ...rootHandles.keys(),
    ...readOnlyFiles.keys(),
  ]);
  rootHandles.set(key, handle);
  return key;
}

function pickReadOnlyFiles(isMobileBrowser: boolean): Promise<{ key: string; files: File[] } | null> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.multiple = true;
    input.accept = "image/*";
    if (!isMobileBrowser) {
      input.setAttribute("webkitdirectory", "");
    }
    input.style.position = "fixed";
    input.style.opacity = "0";
    input.style.pointerEvents = "none";
    document.body.appendChild(input);

    let settled = false;
    const finish = (value: { key: string; files: File[] } | null) => {
      if (settled) return;
      settled = true;
      window.removeEventListener("focus", onFocus);
      input.remove();
      resolve(value);
    };

    const onFocus = () => {
      window.setTimeout(() => {
        if (!settled && (!input.files || input.files.length === 0)) {
          finish(null);
        }
      }, 300);
    };

    input.addEventListener("change", () => {
      const files = input.files ? Array.from(input.files) : [];
      if (files.length === 0) {
        finish(null);
        return;
      }
      const firstRel = (files[0] as File & { webkitRelativePath?: string }).webkitRelativePath || "";
      const base = firstRel.includes("/") ? firstRel.split("/")[0] : isMobileBrowser ? "Selected photos" : "Folder";
      const key = makeUniqueKey(base, [...rootHandles.keys(), ...readOnlyFiles.keys()]);
      readOnlyFiles.set(key, files);
      finish({ key, files });
    });

    window.addEventListener("focus", onFocus, { once: true });
    input.click();
  });
}

const DB_NAME = "duplicate-image-cleaner-web";
const STORE_NAME = "handles";
const QUARANTINE_KEY = "quarantine";

type StoredHandleRecord = {
  key: string;
  handle: WebFileSystemDirectoryHandle;
};

function openHandleDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("IndexedDB unavailable"));
      return;
    }
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("Failed to open IndexedDB"));
  });
}

async function saveWebDestination(
  key: string,
  handle: WebFileSystemDirectoryHandle
): Promise<void> {
  try {
    const db = await openHandleDb();
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, "readwrite");
        const store = tx.objectStore(STORE_NAME);
        const record: StoredHandleRecord = { key, handle };
        store.put(record, QUARANTINE_KEY);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error ?? new Error("Failed to store handle"));
        tx.onabort = () => reject(tx.error ?? new Error("Handle store aborted"));
      });
    } finally {
      db.close();
    }
  } catch {
    // Gracefully ignore private-mode restrictions or non-cloneable test handles.
  }
}

export async function loadSavedWebDestination(): Promise<string | null> {
  try {
    const db = await openHandleDb();
    try {
      const record = await new Promise<StoredHandleRecord | undefined>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, "readonly");
        const store = tx.objectStore(STORE_NAME);
        const req = store.get(QUARANTINE_KEY);
        req.onsuccess = () => resolve(req.result as StoredHandleRecord | undefined);
        req.onerror = () => reject(req.error ?? new Error("Failed to read stored handle"));
      });
      if (record && record.handle && record.handle.kind === "directory" && record.key) {
        destHandles.set(record.key, record.handle);
        return record.key;
      }
      return null;
    } finally {
      db.close();
    }
  } catch {
    return null;
  }
}

export async function clearSavedWebDestination(): Promise<void> {
  destHandles.clear();
  try {
    const db = await openHandleDb();
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, "readwrite");
        const store = tx.objectStore(STORE_NAME);
        store.delete(QUARANTINE_KEY);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error ?? new Error("Failed to clear handle"));
        tx.onabort = () => reject(tx.error ?? new Error("Handle clear aborted"));
      });
    } finally {
      db.close();
    }
  } catch {
    // Ignore storage cleanup failures.
  }
}

async function ensureReadWritePermission(handle: WebFileSystemDirectoryHandle): Promise<boolean> {
  if (typeof handle.queryPermission !== "function") return true;
  try {
    const current = await handle.queryPermission({ mode: "readwrite" });
    if (current === "granted") return true;
    if (typeof handle.requestPermission !== "function") return false;
    return (await handle.requestPermission({ mode: "readwrite" })) === "granted";
  } catch {
    return false;
  }
}

async function callDirectoryPicker(
  id: string,
  startIn: "pictures" = "pictures"
): Promise<WebFileSystemDirectoryHandle> {
  const picker = (window as unknown as { showDirectoryPicker: ShowDirectoryPickerFn })
    .showDirectoryPicker;
  try {
    return await picker({ id, mode: "readwrite", startIn });
  } catch (err) {
    if (err instanceof TypeError) {
      return await picker({ mode: "readwrite" });
    }
    throw err;
  }
}

export async function pickWebFolder(): Promise<string | null> {
  const caps = getWebCapabilities();
  if (caps.supportsFileSystemAccess) {
    try {
      const handle = await callDirectoryPicker("dic-scan", "pictures");
      return await registerDirectoryHandle(handle);
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") return null;
      throw err;
    }
  }
  const picked = await pickReadOnlyFiles(caps.isMobileBrowser);
  return picked ? picked.key : null;
}

export async function pickWebDestinationFolder(): Promise<string | null> {
  const caps = getWebCapabilities();
  if (!caps.supportsFileSystemAccess) return null;
  try {
    const handle = await callDirectoryPicker("dic-quarantine", "pictures");
    for (const [key, existing] of destHandles.entries()) {
      try {
        if (await existing.isSameEntry(handle)) {
          await saveWebDestination(key, handle);
          return key;
        }
      } catch {
        // Ignore stale handle.
      }
    }
    const key = makeUniqueKey(handle.name || "Duplicates", destHandles.keys());
    destHandles.set(key, handle);
    await saveWebDestination(key, handle);
    return key;
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") return null;
    throw err;
  }
}

export async function addDroppedWebHandles(items: DataTransferItemList): Promise<string[]> {
  const caps = getWebCapabilities();
  if (!caps.supportsFileSystemAccess) return [];
  const added: string[] = [];
  for (let i = 0; i < items.length; i++) {
    const item = items[i] as DataTransferItem & {
      getAsFileSystemHandle?: () => Promise<WebFileSystemHandle | null>;
    };
    if (typeof item.getAsFileSystemHandle !== "function") continue;
    try {
      const handle = await item.getAsFileSystemHandle();
      if (handle && handle.kind === "directory") {
        const key = await registerDirectoryHandle(handle as WebFileSystemDirectoryHandle);
        if (key) added.push(key);
      }
    } catch {
      // Skip unreadable dropped items.
    }
  }
  return added;
}

export function removeWebRoot(key: string): void {
  rootHandles.delete(key);
  readOnlyFiles.delete(key);
}

export function clearWebSession(): void {
  currentSession = null;
}

function getExtension(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot >= 0 && dot < name.length - 1 ? name.slice(dot + 1).toLowerCase() : "";
}

function acceptsFile(name: string, allowed: Set<string>): boolean {
  const ext = getExtension(name);
  return ext.length > 0 && allowed.has(ext);
}

function isHiddenName(name: string): boolean {
  return name.startsWith(".");
}

function bytesToHex(buf: ArrayBuffer | Uint8Array): string {
  const arr = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let out = "";
  for (let i = 0; i < arr.length; i++) {
    out += arr[i].toString(16).padStart(2, "0");
  }
  return out;
}

async function sha256Hex(data: ArrayBuffer | Uint8Array): Promise<string> {
  const copy =
    data instanceof Uint8Array
      ? data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength)
      : data;
  const digest = await crypto.subtle.digest("SHA-256", copy as ArrayBuffer);
  return bytesToHex(digest);
}

async function decodeBitmap(file: File): Promise<ImageBitmap> {
  try {
    return await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {
    return await createImageBitmap(file);
  }
}

async function renderToDataUrl(
  file: File,
  width: number,
  height: number,
  squareCover: boolean
): Promise<string> {
  const bitmap = await decodeBitmap(file);
  try {
    let targetW = width;
    let targetH = height;
    let sx = 0;
    let sy = 0;
    let sw = bitmap.width;
    let sh = bitmap.height;

    if (squareCover) {
      const side = Math.min(bitmap.width, bitmap.height);
      sx = Math.floor((bitmap.width - side) / 2);
      sy = Math.floor((bitmap.height - side) / 2);
      sw = side;
      sh = side;
    } else {
      const scale = Math.min(1, width / bitmap.width, height / bitmap.height);
      targetW = Math.max(1, Math.round(bitmap.width * scale));
      targetH = Math.max(1, Math.round(bitmap.height * scale));
    }

    if (typeof OffscreenCanvas !== "undefined") {
      const canvas = new OffscreenCanvas(targetW, targetH);
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("Canvas unavailable");
      ctx.drawImage(bitmap, sx, sy, sw, sh, 0, 0, targetW, targetH);
      const blob = await canvas.convertToBlob({ type: "image/png" });
      return await blobToDataUrl(blob);
    }

    const canvas = document.createElement("canvas");
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas unavailable");
    ctx.drawImage(bitmap, sx, sy, sw, sh, 0, 0, targetW, targetH);
    return canvas.toDataURL("image/png");
  } finally {
    bitmap.close();
  }
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error("Failed to read preview"));
    reader.readAsDataURL(blob);
  });
}

async function computePixelFingerprint(
  file: File
): Promise<{ hashHex: string; width: number; height: number }> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await decodeBitmap(file);
  } catch (err) {
    const ext = getExtension(file.name);
    if (ext === "heic" || ext === "heif" || ext === "hif") {
      throw new Error(
        "HEIC/HEIF pixel decoding is not supported by this browser — use Fast mode or the native app"
      );
    }
    throw err;
  }
  try {
    const w = bitmap.width;
    const h = bitmap.height;
    if (w === 0 || h === 0) throw new Error("Image has zero dimension");
    const pixelBytes = w * h * 4;
    if (pixelBytes > 256 * 1024 * 1024) {
      throw new Error("Decoded image exceeds browser memory limit");
    }

    let rgba: Uint8ClampedArray;
    if (typeof OffscreenCanvas !== "undefined") {
      const canvas = new OffscreenCanvas(w, h);
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("Canvas unavailable");
      ctx.drawImage(bitmap, 0, 0);
      rgba = ctx.getImageData(0, 0, w, h).data;
    } else {
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("Canvas unavailable");
      ctx.drawImage(bitmap, 0, 0);
      rgba = ctx.getImageData(0, 0, w, h).data;
    }

    // Normalize invisible RGB channels under full transparency (alpha === 0).
    const payload = new Uint8Array(8 + rgba.byteLength);
    const view = new DataView(payload.buffer);
    view.setUint32(0, w, true);
    view.setUint32(4, h, true);
    for (let i = 0; i < rgba.length; i += 4) {
      const dst = 8 + i;
      if (rgba[i + 3] === 0) {
        payload[dst] = 0;
        payload[dst + 1] = 0;
        payload[dst + 2] = 0;
        payload[dst + 3] = 0;
      } else {
        payload[dst] = rgba[i];
        payload[dst + 1] = rgba[i + 1];
        payload[dst + 2] = rgba[i + 2];
        payload[dst + 3] = rgba[i + 3];
      }
    }
    const hashHex = await sha256Hex(payload);
    return { hashHex, width: w, height: h };
  } finally {
    bitmap.close();
  }
}

async function readBitmapDimensions(file: File): Promise<{ width: number; height: number }> {
  try {
    const bitmap = await decodeBitmap(file);
    const dims = { width: bitmap.width, height: bitmap.height };
    bitmap.close();
    return dims;
  } catch {
    return { width: 0, height: 0 };
  }
}

type DiscoveredWebItem = {
  path: string;
  name: string;
  rank: number;
  protected: boolean;
  rootKey: string;
  file: File;
  fileHandle?: WebFileSystemFileHandle;
  parentHandle?: WebFileSystemDirectoryHandle;
  dirChain: WebFileSystemDirectoryHandle[];
};

export async function scanWebFolders(
  roots: RootFolder[],
  options: {
    include_subfolders: boolean;
    extensions: string[];
    mode: ScanMode;
    include_hidden: boolean;
  },
  onProgress: (p: ProgressSnapshot) => void,
  isCancelled: () => boolean
): Promise<ScanReport> {
  if (roots.length === 0) throw new Error("Add at least one folder to scan");
  if (!roots.some((r) => !r.protected)) throw new Error("Add at least one target folder");

  const compareMode = roots.some((r) => r.protected);
  const allowed = new Set(options.extensions.map((e) => e.toLowerCase()));
  const errors: string[] = [];
  const discovered: DiscoveredWebItem[] = [];

  onProgress({ phase: "Finding images", done: 0, total: 0 });

  for (let rank = 0; rank < roots.length; rank++) {
    const root = roots[rank];
    const dirHandle = rootHandles.get(root.path);
    if (dirHandle) {
      const walk = async (
        dir: WebFileSystemDirectoryHandle,
        relPrefix: string,
        chain: WebFileSystemDirectoryHandle[]
      ) => {
        for await (const entry of dir.values()) {
          if (isCancelled()) throw new Error("Scan cancelled");
          if (!options.include_hidden && isHiddenName(entry.name)) continue;
          const relPath = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
          if (entry.kind === "directory") {
            if (options.include_subfolders) {
              await walk(entry as WebFileSystemDirectoryHandle, relPath, [
                ...chain,
                entry as WebFileSystemDirectoryHandle,
              ]);
            }
            continue;
          }
          if (!acceptsFile(entry.name, allowed)) continue;
          try {
            const fh = entry as WebFileSystemFileHandle;
            const file = await fh.getFile();
            if (options.mode === "fast" && file.size === 0) continue;
            discovered.push({
              path: relPath,
              name: entry.name,
              rank,
              protected: root.protected,
              rootKey: root.path,
              file,
              fileHandle: fh,
              parentHandle: dir,
              dirChain: chain,
            });
            onProgress({ phase: "Finding images", done: discovered.length, total: 0 });
          } catch (err) {
            errors.push(`${relPath} — ${String(err)}`);
          }
        }
      };
      await walk(dirHandle, root.path, [dirHandle]);
    } else {
      const roList = readOnlyFiles.get(root.path) ?? [];
      for (const file of roList) {
        if (isCancelled()) throw new Error("Scan cancelled");
        const rel =
          (file as File & { webkitRelativePath?: string }).webkitRelativePath ||
          `${root.path}/${file.name}`;
        const segments = rel.split("/").filter(Boolean);
        if (!options.include_hidden && segments.slice(1).some(isHiddenName)) continue;
        if (!options.include_subfolders && segments.length > 2) continue;
        if (!acceptsFile(file.name, allowed)) continue;
        if (options.mode === "fast" && file.size === 0) continue;
        discovered.push({
          path: rel,
          name: file.name,
          rank,
          protected: root.protected,
          rootKey: root.path,
          file,
          dirChain: [],
        });
        onProgress({ phase: "Finding images", done: discovered.length, total: 0 });
      }
    }
  }

  let workItems = discovered;
  if (options.mode === "fast") {
    const bySize = new Map<number, DiscoveredWebItem[]>();
    for (const item of discovered) {
      const list = bySize.get(item.file.size) ?? [];
      list.push(item);
      bySize.set(item.file.size, list);
    }
    workItems = [];
    for (const bucket of bySize.values()) {
      const valid =
        bucket.length >= 2 &&
        (!compareMode || (bucket.some((x) => x.protected) && bucket.some((x) => !x.protected)));
      if (valid) workItems.push(...bucket);
    }
  }

  const phase = options.mode === "fast" ? "Hashing files" : "Reading pixels";
  onProgress({ phase, done: 0, total: workItems.length });

  const buckets = new Map<string, WebFileEntry[]>();
  const entriesById = new Map<number, WebFileEntry>();

  for (let i = 0; i < workItems.length; i++) {
    if (isCancelled()) throw new Error("Scan cancelled");
    const item = workItems[i];
    try {
      let hashHex: string;
      let width = 0;
      let height = 0;
      if (options.mode === "fast") {
        const bytes = await item.file.arrayBuffer();
        hashHex = await sha256Hex(bytes);
      } else {
        const fp = await computePixelFingerprint(item.file);
        hashHex = fp.hashHex;
        width = fp.width;
        height = fp.height;
      }
      const id = nextId++;
      const entry: WebFileEntry = {
        id,
        photo: {
          id,
          path: item.path,
          name: item.name,
          rank: item.rank,
          protected: item.protected,
          size: item.file.size,
          modified: item.file.lastModified,
          created: item.file.lastModified,
          width,
          height,
          frames: 1,
        },
        rank: item.rank,
        rootKey: item.rootKey,
        file: item.file,
        fileHandle: item.fileHandle,
        parentHandle: item.parentHandle,
        dirChain: item.dirChain,
        fileName: item.name,
        hashHex,
        mode: options.mode,
      };
      entriesById.set(id, entry);
      const list = buckets.get(hashHex) ?? [];
      list.push(entry);
      buckets.set(hashHex, list);
    } catch (err) {
      errors.push(`${item.path} — ${err instanceof Error ? err.message : String(err)}`);
    }
    onProgress({ phase, done: i + 1, total: workItems.length });
  }

  const candidateGroups: WebFileEntry[][] = [];
  for (const list of buckets.values()) {
    if (
      list.length >= 2 &&
      (!compareMode || (list.some((x) => x.photo.protected) && list.some((x) => !x.photo.protected)))
    ) {
      candidateGroups.push(list);
    }
  }

  const verifiedGroups: WebFileEntry[][] = [];
  onProgress({ phase: "Verifying matches", done: 0, total: candidateGroups.length });

  for (let i = 0; i < candidateGroups.length; i++) {
    if (isCancelled()) throw new Error("Scan cancelled");
    const group = candidateGroups[i];
    if (options.mode === "fast") {
      for (const entry of group) {
        const dims = await readBitmapDimensions(entry.file);
        entry.photo.width = dims.width;
        entry.photo.height = dims.height;
      }
    }
    verifiedGroups.push(group);
    onProgress({ phase: "Verifying matches", done: i + 1, total: candidateGroups.length });
  }

  const usedRoots = new Map<string, WebFileSystemDirectoryHandle>();
  for (const r of roots) {
    const h = rootHandles.get(r.path);
    if (h) usedRoots.set(r.path, h);
  }

  currentSession = {
    mode: options.mode,
    entriesById,
    groups: verifiedGroups,
    rootHandles: usedRoots,
  };

  return {
    count: discovered.length,
    errors,
    groups: verifiedGroups.map((g) => g.map((e) => e.photo)),
  };
}

export async function getWebThumbnail(id: number): Promise<string> {
  const entry = currentSession?.entriesById.get(id);
  if (!entry) throw new Error("Unknown image");
  return renderToDataUrl(entry.file, 160, 160, true);
}

export async function getWebPreview(id: number): Promise<string> {
  const entry = currentSession?.entriesById.get(id);
  if (!entry) throw new Error("Unknown image");
  return renderToDataUrl(entry.file, 1024, 1024, false);
}

function splitName(fileName: string): [string, string] {
  const dot = fileName.lastIndexOf(".");
  if (dot > 0 && dot < fileName.length - 1) {
    return [fileName.slice(0, dot), fileName.slice(dot)];
  }
  return [fileName, ""];
}

async function fileExistsInDir(dir: WebFileSystemDirectoryHandle, name: string): Promise<boolean> {
  try {
    await dir.getFileHandle(name);
    return true;
  } catch {
    return false;
  }
}

async function findAvailableName(
  dir: WebFileSystemDirectoryHandle,
  desired: string
): Promise<string> {
  if (!(await fileExistsInDir(dir, desired))) return desired;
  const [stem, ext] = splitName(desired);
  for (let i = 1; i < 10_000; i++) {
    const candidate = `${stem} (${i})${ext}`;
    if (!(await fileExistsInDir(dir, candidate))) return candidate;
  }
  throw new Error("Too many filename collisions in destination folder");
}

async function verifyEntryMatches(keep: WebFileEntry, victim: WebFileEntry, mode: ScanMode): Promise<void> {
  if (!victim.fileHandle || !victim.parentHandle) {
    throw new Error("Read-only mode cannot modify files");
  }
  const keepFresh = keep.fileHandle ? await keep.fileHandle.getFile() : keep.file;
  const victimFresh = await victim.fileHandle.getFile();
  if (mode === "fast") {
    if (keepFresh.size !== victimFresh.size) throw new Error("File sizes differ");
    const [a, b] = await Promise.all([keepFresh.arrayBuffer(), victimFresh.arrayBuffer()]);
    const va = new Uint8Array(a);
    const vb = new Uint8Array(b);
    if (va.length !== vb.length) throw new Error("File lengths differ");
    for (let i = 0; i < va.length; i++) {
      if (va[i] !== vb[i]) throw new Error("File changed since scan");
    }
    const [ha, hb] = await Promise.all([sha256Hex(va), sha256Hex(vb)]);
    if (ha !== keep.hashHex || hb !== victim.hashHex) throw new Error("File hash changed since scan");
    return;
  }
  const [fk, fv] = await Promise.all([
    computePixelFingerprint(keepFresh),
    computePixelFingerprint(victimFresh),
  ]);
  if (fk.hashHex !== keep.hashHex || fv.hashHex !== victim.hashHex) {
    throw new Error("Decoded pixels changed since scan");
  }
}

async function isDirEmpty(dir: WebFileSystemDirectoryHandle): Promise<boolean> {
  for await (const _ of dir.values()) {
    return false;
  }
  return true;
}

async function pruneEmptyChain(chain: WebFileSystemDirectoryHandle[]): Promise<void> {
  for (let i = chain.length - 1; i >= 1; i--) {
    const child = chain[i];
    const parent = chain[i - 1];
    try {
      if (await isDirEmpty(child)) {
        await parent.removeEntry(child.name);
      } else {
        break;
      }
    } catch {
      break;
    }
  }
}

export async function runWebCleanup(
  ids: number[],
  action: { kind: "permanent" } | { kind: "folder"; path: string },
  pruneEmpty: boolean,
  onProgress: (p: ProgressSnapshot) => void,
  isCancelled: () => boolean
): Promise<ScanReport> {
  if (!currentSession) throw new Error("Scan folders first");
  const selected = new Set(ids);

  let destHandle: WebFileSystemDirectoryHandle | null = null;
  if (action.kind === "folder") {
    destHandle = destHandles.get(action.path) ?? null;
    if (!destHandle) {
      const restoredKey = await loadSavedWebDestination();
      if (restoredKey) {
        destHandle = destHandles.get(action.path) ?? destHandles.get(restoredKey) ?? null;
      }
    }
    if (!destHandle) throw new Error("Choose a destination folder first");
    if (!(await ensureReadWritePermission(destHandle))) {
      throw new Error("Write permission denied for destination folder");
    }
    for (const rootHandle of currentSession.rootHandles.values()) {
      try {
        const same = await rootHandle.isSameEntry(destHandle);
        const inside =
          typeof rootHandle.resolve === "function"
            ? (await rootHandle.resolve(destHandle)) !== null
            : false;
        if (same || inside) {
          throw new Error("Choose a folder outside your scan folders");
        }
      } catch (err) {
        if (err instanceof Error && err.message.includes("outside your scan folders")) throw err;
      }
    }
  }

  const plan: { victim: WebFileEntry; keep: WebFileEntry }[] = [];
  for (const group of currentSession.groups) {
    const victims = group.filter((e) => selected.has(e.id));
    if (victims.length === 0) continue;
    if (victims.some((v) => v.photo.protected)) {
      throw new Error("Protected reference files cannot be removed");
    }
    const keep =
      group.find((e) => e.photo.protected) ?? group.find((e) => !selected.has(e.id));
    if (!keep) throw new Error("Keep at least one copy in every group");
    for (const victim of victims) {
      plan.push({ victim, keep });
    }
  }

  const errors: string[] = [];
  let count = 0;
  onProgress({ phase: "Removing duplicates", done: 0, total: plan.length });

  for (let i = 0; i < plan.length; i++) {
    if (isCancelled()) {
      errors.push("Stopped by user");
      break;
    }
    const { victim, keep } = plan[i];
    try {
      await verifyEntryMatches(keep, victim, currentSession.mode);
      if (action.kind === "folder" && destHandle) {
        const freshFile = await victim.fileHandle!.getFile();
        const bytes = await freshFile.arrayBuffer();
        const targetName = await findAvailableName(destHandle, victim.fileName);
        const created = await destHandle.getFileHandle(targetName, { create: true });
        const writable = await created.createWritable();
        try {
          await writable.write(bytes);
          await writable.close();
        } catch (err) {
          await writable.abort?.().catch(() => {});
          await destHandle.removeEntry(targetName).catch(() => {});
          throw err;
        }
        const verifiedCopy = await created.getFile();
        if (verifiedCopy.size !== bytes.byteLength) {
          await destHandle.removeEntry(targetName).catch(() => {});
          throw new Error("Incomplete copy to destination");
        }
        await victim.parentHandle!.removeEntry(victim.fileName);
      } else {
        await victim.parentHandle!.removeEntry(victim.fileName);
      }

      if (pruneEmpty && victim.dirChain.length > 1) {
        await pruneEmptyChain(victim.dirChain);
      }
      count++;
    } catch (err) {
      errors.push(`${victim.photo.path} — ${err instanceof Error ? err.message : String(err)}`);
    }
    onProgress({ phase: "Removing duplicates", done: i + 1, total: plan.length });
  }

  currentSession = null;
  return { count, errors, groups: [] };
}
