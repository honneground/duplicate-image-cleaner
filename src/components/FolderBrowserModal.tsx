import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { ChevronUpIcon, FolderOpenIcon } from "./Icons.tsx";
import { Modal } from "./Modal.tsx";
import type { DirectoryListing } from "../types.ts";

type FolderBrowserModalProps = {
  title: string;
  suggestedFolders: string[];
  initialPath?: string;
  allowNewPath?: boolean;
  helperNote?: string;
  validatePath?: (path: string) => string | null;
  storageGranted: boolean;
  onRequestStorageAccess: () => void;
  onSelect: (path: string) => void;
  onClose: () => void;
};

function labelForPreset(path: string): string {
  const parts = path.replace(/[\\/]+$/, "").split(/[\\/]/);
  const last = parts[parts.length - 1];
  if (last === "0") return "Root";
  return last || path;
}

export function FolderBrowserModal({
  title,
  suggestedFolders,
  initialPath,
  allowNewPath = false,
  helperNote,
  validatePath,
  storageGranted,
  onRequestStorageAccess,
  onSelect,
  onClose,
}: FolderBrowserModalProps) {
  const initial = initialPath || suggestedFolders[0] || "/storage/emulated/0";
  const [pathInput, setPathInput] = useState(initial);
  const [listing, setListing] = useState<DirectoryListing | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  const selectedCandidate = allowNewPath
    ? pathInput.trim()
    : listing?.current ?? pathInput.trim();
  const validationError =
    validatePath && selectedCandidate ? validatePath(selectedCandidate) : null;

  async function loadDir(target: string) {
    setLoading(true);
    setError("");
    try {
      const result = await invoke<DirectoryListing>("list_subdirectories", { path: target });
      setListing(result);
      setPathInput(result.current);
    } catch (err) {
      if (allowNewPath) {
        setListing(null);
      } else {
        setError(String(err));
      }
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

      {helperNote && <p className="browser-summary">{helperNote}</p>}

      {!storageGranted && (
        <div className="permission-banner" role="alert">
          <p className="permission-copy">
            Photos access is needed to scan and clean duplicate images.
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

      {(validationError || error) && <p className="danger-note">{validationError || error}</p>}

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
        {!loading && allowNewPath && !listing && !validationError && selectedCandidate && (
          <div className="browser-empty">New subfolder will be created when moving files</div>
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

      {listing && storageGranted && (!allowNewPath || pathInput.trim() === listing.current) && (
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
          disabled={!selectedCandidate || Boolean(validationError)}
          onClick={() => onSelect(selectedCandidate)}
        >
          Select folder
        </button>
      </div>
    </Modal>
  );
}
