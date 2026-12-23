import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { ChevronUpIcon, FolderOpenIcon } from "./Icons.tsx";
import { Modal } from "./Modal.tsx";
import type { DirectoryListing } from "../types.ts";

type FolderBrowserModalProps = {
  title: string;
  suggestedFolders: string[];
  storageGranted: boolean;
  onRequestStorageAccess: () => void;
  onSelect: (path: string) => void;
  onClose: () => void;
};

function labelForPreset(path: string): string {
  const parts = path.replace(/[\\/]+$/, "").split(/[\\/]/);
  const last = parts[parts.length - 1];
  if (last === "0") return "Internal Storage";
  return last || path;
}

export function FolderBrowserModal({
  title,
  suggestedFolders,
  storageGranted,
  onRequestStorageAccess,
  onSelect,
  onClose,
}: FolderBrowserModalProps) {
  const initial = suggestedFolders[0] ?? "/storage/emulated/0";
  const [pathInput, setPathInput] = useState(initial);
  const [listing, setListing] = useState<DirectoryListing | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  async function loadDir(target: string) {
    setLoading(true);
    setError("");
    try {
      const result = await invoke<DirectoryListing>("list_subdirectories", { path: target });
      setListing(result);
      setPathInput(result.current);
    } catch (err) {
      setError(String(err));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadDir(initial);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (storageGranted) {
      void loadDir(pathInput.trim() || initial);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storageGranted]);

  return (
    <Modal ariaLabel={title} onClose={onClose}>
      <h2 className="dialog-title">{title}</h2>

      {!storageGranted && (
        <div className="permission-banner" role="alert">
          <p className="permission-copy">
            All files access is needed to browse and scan folders on Android.
          </p>
          <button
            type="button"
            className="m3-btn m3-btn-filled"
            onClick={onRequestStorageAccess}
          >
            Grant access
          </button>
        </div>
      )}

      {suggestedFolders.length > 0 && (
        <div className="browser-presets">
          {suggestedFolders.map((folder) => (
            <button
              key={folder}
              type="button"
              className={`m3-filter-chip ${listing?.current === folder ? "is-selected" : ""}`}
              onClick={() => void loadDir(folder)}
            >
              {labelForPreset(folder)}
            </button>
          ))}
        </div>
      )}

      <div className="browser-path-row">
        <input
          type="text"
          className="browser-path-input"
          aria-label="Folder path"
          value={pathInput}
          onChange={(e) => setPathInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") void loadDir(pathInput.trim());
          }}
        />
        <button
          type="button"
          className="m3-btn m3-btn-tonal"
          onClick={() => void loadDir(pathInput.trim())}
        >
          Go
        </button>
      </div>

      {error && <p className="danger-note">{error}</p>}

      <div className="browser-list" aria-busy={loading}>
        {listing?.parent && (
          <button
            type="button"
            className="browser-row"
            onClick={() => void loadDir(listing.parent!)}
          >
            <ChevronUpIcon className="icon-18" />
            <span>Up</span>
          </button>
        )}
        {!loading && listing && listing.entries.length === 0 && !error && (
          <div className="browser-empty">No subfolders</div>
        )}
        {listing?.entries.map((entry) => (
          <button
            key={entry.path}
            type="button"
            className="browser-row"
            onClick={() => void loadDir(entry.path)}
          >
            <FolderOpenIcon className="icon-18" />
            <span className="browser-name">{entry.name}</span>
          </button>
        ))}
      </div>

      {listing && storageGranted && (
        <p className="browser-summary tabular">
          {listing.image_count} {listing.image_count === 1 ? "image" : "images"} in this folder
        </p>
      )}

      <div className="dialog-actions">
        <button type="button" className="m3-btn m3-btn-text" onClick={onClose}>
          Cancel
        </button>
        <button
          type="button"
          className="m3-btn m3-btn-filled"
          disabled={!listing && !pathInput.trim()}
          onClick={() => onSelect(listing?.current ?? pathInput.trim())}
        >
          Select folder
        </button>
      </div>
    </Modal>
  );
}
