import { useEffect, useState } from "react";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import {
  ChevronDownIcon,
  ChevronUpIcon,
  CloseIcon,
  DragHandleIcon,
  ExternalLinkIcon,
  HelpIcon,
  PlayIcon,
  PlusIcon,
  ShieldIcon,
  SwapIcon,
} from "./Icons.tsx";
import { Modal } from "./Modal.tsx";
import { ScanHeroArt } from "./ScanHeroArt.tsx";
import { SegmentedControl } from "./SegmentedControl.tsx";
import { formatWrappablePath, splitPathDisplay, type RootFolder } from "../types.ts";
import { usePointerReorder } from "../usePointerReorder.ts";

type ScanViewProps = {
  roots: RootFolder[];
  compare: boolean;
  isMobile: boolean;
  isWeb?: boolean;
  supportsWebDrop?: boolean;
  webBanner?: { message: string; actionLabel: string; onAction: () => void } | null;
  storageGranted: boolean;
  busy: boolean;
  onModeChange: (compare: boolean) => void;
  onAddPicker: (protect: boolean) => void;
  onAddPaths: (paths: string[]) => void;
  onAddDroppedItems?: (items: DataTransferItemList, protect: boolean) => void;
  onReorder: (from: number, to: number) => void;
  onToggleProtected: (path: string) => void;
  onRemove: (path: string) => void;
  onRequestStorageAccess: () => void;
  onStartScan: () => void;
};

export function ScanView({
  roots,
  compare,
  isMobile,
  isWeb = false,
  supportsWebDrop = false,
  webBanner = null,
  storageGranted,
  busy,
  onModeChange,
  onAddPicker,
  onAddPaths,
  onAddDroppedItems,
  onReorder,
  onToggleProtected,
  onRemove,
  onRequestStorageAccess,
  onStartScan,
}: ScanViewProps) {
  const [dragging, setDragging] = useState(false);
  const [showCompareHelp, setShowCompareHelp] = useState(false);
  const reorder = usePointerReorder(roots.length, onReorder);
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
        <div className="mode-cluster">
          {compare && (
            <button
              type="button"
              className="m3-icon-btn has-border help-btn"
              aria-label="About Compare mode"
              title="About Compare mode"
              onClick={() => setShowCompareHelp(true)}
            >
              <HelpIcon className="icon-18" />
            </button>
          )}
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
        </div>
      </header>

      {webBanner && (
        <div className="permission-banner web-guide-banner" role="note">
          <p className="permission-copy">{webBanner.message}</p>
          <button
            type="button"
            className="m3-btn m3-btn-filled"
            onClick={webBanner.onAction}
          >
            <ExternalLinkIcon className="btn-glyph" />
            {webBanner.actionLabel}
          </button>
        </div>
      )}

      {!isWeb && isMobile && !storageGranted && (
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

      <section
        className={`scan-surface ${roots.length === 0 ? "is-empty" : "has-items"} ${
          dragging ? "is-dragging" : ""
        }`}
        aria-label="Folders to scan"
        onDragOver={
          isWeb && supportsWebDrop
            ? (e) => {
                e.preventDefault();
                setDragging(true);
              }
            : undefined
        }
        onDragLeave={
          isWeb && supportsWebDrop
            ? (e) => {
                if (e.currentTarget === e.target) setDragging(false);
              }
            : undefined
        }
        onDrop={
          isWeb && supportsWebDrop && onAddDroppedItems
            ? (e) => {
                e.preventDefault();
                setDragging(false);
                if (e.dataTransfer?.items) {
                  onAddDroppedItems(e.dataTransfer.items, false);
                }
              }
            : undefined
        }
      >
        {roots.length === 0 ? (
          <div className="drop-content">
            <ScanHeroArt key={compare ? "compare" : "dup"} compare={compare} />
            <h2 className="drop-title">
              {compare
                ? "Compare folders"
                : isMobile || (isWeb && !supportsWebDrop)
                  ? "Choose folders"
                  : "Drop folders here"}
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
                const rowDragging = reorder.isDragging(index);
                return (
                  <div
                    ref={reorder.setRowRef(index)}
                    className={`folder-row ${rowDragging ? "is-dragging-row" : ""}`}
                    style={reorder.getRowStyle(index)}
                    key={root.path}
                  >
                    {roots.length > 1 && !busy && (
                      <button
                        type="button"
                        className={`m3-icon-btn drag-handle ${rowDragging ? "is-grabbing" : ""}`}
                        aria-label={`Drag to reorder ${display.name}`}
                        title="Drag to reorder"
                        {...reorder.getHandleProps(index)}
                      >
                        <DragHandleIcon className="icon-18" />
                      </button>
                    )}
                    {compare ? (
                      <button
                        type="button"
                        className={`m3-tag is-interactive ${root.protected ? "is-locked" : ""}`}
                        disabled={busy}
                        title={
                          root.protected
                            ? "Tap to switch to Target"
                            : "Tap to protect as Library"
                        }
                        aria-label={`Switch ${display.name} to ${root.protected ? "Target" : "Library"}`}
                        onClick={() => onToggleProtected(root.path)}
                      >
                        {root.protected ? (
                          <ShieldIcon className="tag-glyph" />
                        ) : (
                          <SwapIcon className="tag-glyph" />
                        )}
                        {root.protected ? "Library" : "Target"}
                      </button>
                    ) : (
                      <span className="m3-tag">{index + 1}</span>
                    )}
                    <div className="folder-info" title={display.full}>
                      <span className="folder-name">{display.name}</span>
                      <span className="folder-path">{formatWrappablePath(display.full)}</span>
                    </div>
                    <div className="folder-row-actions">
                      {roots.length > 1 && !busy && (
                        <div className="hover-reorder-btns">
                          <button
                            type="button"
                            className="m3-icon-btn"
                            aria-label={`Move ${display.name} up`}
                            title="Move up"
                            disabled={index === 0}
                            onClick={() => onReorder(index, index - 1)}
                          >
                            <ChevronUpIcon className="icon-16" />
                          </button>
                          <button
                            type="button"
                            className="m3-icon-btn"
                            aria-label={`Move ${display.name} down`}
                            title="Move down"
                            disabled={index === roots.length - 1}
                            onClick={() => onReorder(index, index + 1)}
                          >
                            <ChevronDownIcon className="icon-16" />
                          </button>
                        </div>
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

      {showCompareHelp && (
        <Modal ariaLabel="Compare mode" onClose={() => setShowCompareHelp(false)}>
          <h2 className="dialog-title">Compare mode</h2>
          <div className="compare-help-list">
            <div className="compare-help-item">
              <span className="m3-tag is-locked">
                <ShieldIcon className="tag-glyph" />
                Library
              </span>
              <p>
                Protected reference folders. Images inside a Library are never modified or removed.
              </p>
            </div>
            <div className="compare-help-item">
              <span className="m3-tag">
                <SwapIcon className="tag-glyph" />
                Target
              </span>
              <p>
                Folders you want to clean up. Only Target images that match a Library image are shown and can be removed.
              </p>
            </div>
          </div>
          <p className="muted-sm">
            Tip: Tap any folder&apos;s Library or Target badge in the list to switch its role.
          </p>
          <div className="dialog-actions">
            <span />
            <button
              type="button"
              className="m3-btn m3-btn-filled"
              onClick={() => setShowCompareHelp(false)}
            >
              Got it
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}
