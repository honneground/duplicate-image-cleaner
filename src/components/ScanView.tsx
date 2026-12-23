import { useEffect, useState } from "react";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import {
  ChevronDownIcon,
  ChevronUpIcon,
  CloseIcon,
  PlayIcon,
  PlusIcon,
  ShieldIcon,
} from "./Icons.tsx";
import { ScanHeroArt } from "./ScanHeroArt.tsx";
import { SegmentedControl } from "./SegmentedControl.tsx";
import { formatWrappablePath, splitPathDisplay, type RootFolder } from "../types.ts";

type ScanViewProps = {
  roots: RootFolder[];
  compare: boolean;
  isMobile: boolean;
  storageGranted: boolean;
  busy: boolean;
  onModeChange: (compare: boolean) => void;
  onAddPicker: (protect: boolean) => void;
  onAddPaths: (paths: string[]) => void;
  onShift: (index: number, delta: number) => void;
  onRemove: (path: string) => void;
  onRequestStorageAccess: () => void;
  onStartScan: () => void;
};

export function ScanView({
  roots,
  compare,
  isMobile,
  storageGranted,
  busy,
  onModeChange,
  onAddPicker,
  onAddPaths,
  onShift,
  onRemove,
  onRequestStorageAccess,
  onStartScan,
}: ScanViewProps) {
  const [dragging, setDragging] = useState(false);
  const hasProtected = roots.some((r) => r.protected);
  const hasTarget = roots.some((r) => !r.protected);
  const canScan = !busy && hasTarget && (!compare || hasProtected);

  useEffect(() => {
    if (isMobile || typeof window === "undefined" || !("__TAURI_INTERNALS__" in window)) return;
    let unlisten: (() => void) | undefined;
    let active = true;

    getCurrentWebview()
      .onDragDropEvent((event) => {
        if (!active) return;
        const payload = event.payload;
        if (payload.type === "over" || payload.type === "enter") {
          setDragging(true);
        } else if (payload.type === "leave") {
          setDragging(false);
        } else if (payload.type === "drop") {
          setDragging(false);
          if (payload.paths.length > 0) {
            onAddPaths(payload.paths);
          }
        }
      })
      .then((fn) => {
        if (active) unlisten = fn;
        else fn();
      })
      .catch(() => {});

    return () => {
      active = false;
      unlisten?.();
    };
  }, [isMobile, onAddPaths]);

  return (
    <div className="view">
      <header className="view-header">
        <h1 className="view-title">Scan</h1>
        <SegmentedControl
          ariaLabel="Scan mode"
          value={compare ? "compare" : "duplicates"}
          onChange={(mode) => onModeChange(mode === "compare")}
          options={[
            {
              label: "Duplicates",
              value: "duplicates",
              disabled: hasProtected || busy,
            },
            {
              label: "Compare",
              value: "compare",
              disabled: busy,
            },
          ]}
        />
      </header>

      {isMobile && !storageGranted && (
        <div className="permission-banner" role="alert">
          <p className="permission-copy">
            All files access is needed to scan and remove photos on Android.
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

      <section
        className={`scan-surface ${roots.length === 0 ? "is-empty" : "has-items"} ${
          dragging ? "is-dragging" : ""
        }`}
        aria-label="Folders to scan"
      >
        {roots.length === 0 ? (
          <div className="drop-content">
            <ScanHeroArt key={compare ? "compare" : "dup"} compare={compare} />
            <h2 className="drop-title">
              {compare ? "Compare folders" : isMobile ? "Choose folders" : "Drop folders here"}
            </h2>
            <div className="drop-actions">
              <button
                type="button"
                className="m3-btn m3-btn-filled m3-btn-lg"
                disabled={busy}
                onClick={() => onAddPicker(false)}
              >
                <PlusIcon className="btn-glyph" />
                {compare ? "Add target" : "Add folder"}
              </button>
              {compare && (
                <button
                  type="button"
                  className="m3-btn m3-btn-tonal m3-btn-lg"
                  disabled={busy}
                  onClick={() => onAddPicker(true)}
                >
                  <ShieldIcon className="btn-glyph" />
                  Add library
                </button>
              )}
            </div>
          </div>
        ) : (
          <div className="folder-list-wrap">
            <div className="folder-list-top">
              <span className="section-label">
                {roots.length} {roots.length === 1 ? "folder" : "folders"}
              </span>
              <div className="inline-actions">
                <button
                  type="button"
                  className="m3-btn m3-btn-text"
                  disabled={busy}
                  onClick={() => onAddPicker(false)}
                >
                  <PlusIcon className="btn-glyph" />
                  {compare ? "Target" : "Add"}
                </button>
                {compare && (
                  <button
                    type="button"
                    className="m3-btn m3-btn-text"
                    disabled={busy}
                    onClick={() => onAddPicker(true)}
                  >
                    <ShieldIcon className="btn-glyph" />
                    Library
                  </button>
                )}
              </div>
            </div>

            <div className="folder-list">
              {roots.map((root, index) => {
                const display = splitPathDisplay(root.path);
                return (
                  <div className="folder-row" key={root.path}>
                    <span className={`m3-tag ${root.protected ? "is-locked" : ""}`}>
                      {root.protected ? "Library" : compare ? "Target" : `${index + 1}`}
                    </span>
                    <div className="folder-info" title={display.full}>
                      <span className="folder-name">{display.name}</span>
                      <span className="folder-path">{formatWrappablePath(display.full)}</span>
                    </div>
                    <div className="folder-row-actions">
                      {roots.length > 1 && (
                        <>
                          <button
                            type="button"
                            className="m3-icon-btn"
                            aria-label={`Move ${display.name} up`}
                            disabled={busy || index === 0}
                            onClick={() => onShift(index, -1)}
                          >
                            <ChevronUpIcon className="icon-18" />
                          </button>
                          <button
                            type="button"
                            className="m3-icon-btn"
                            aria-label={`Move ${display.name} down`}
                            disabled={busy || index === roots.length - 1}
                            onClick={() => onShift(index, 1)}
                          >
                            <ChevronDownIcon className="icon-18" />
                          </button>
                        </>
                      )}
                      <button
                        type="button"
                        className="m3-icon-btn is-danger"
                        aria-label={`Remove ${display.name}`}
                        disabled={busy}
                        onClick={() => onRemove(root.path)}
                      >
                        <CloseIcon className="icon-18" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {dragging && <div className="drop-scrim-pill">Release to add</div>}
      </section>

      {roots.length > 0 && (
        <div className="fab-row">
          <button
            type="button"
            className="m3-fab"
            disabled={!canScan}
            onClick={onStartScan}
          >
            <PlayIcon className="btn-glyph" />
            Start scan
          </button>
        </div>
      )}
    </div>
  );
}
