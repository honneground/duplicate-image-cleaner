import { useEffect, useState } from "react";
import {
  CheckIcon,
  CloseIcon,
  FolderOpenIcon,
  SearchIcon,
  TrashIcon,
  UndoIcon,
} from "./Icons.tsx";
import { Modal } from "./Modal.tsx";
import { rules, toggle, type Photo } from "../rules.ts";
import { formatBytes, formatDate, formatPath, formatWrappablePath, splitPathDisplay } from "../types.ts";

type ResultsViewProps = {
  groups: Photo[][];
  compare: boolean;
  supportsOpenFolder: boolean;
  search: string;
  sort: number;
  rule: number;
  checked: Set<number>;
  historyLength: number;
  activePhoto: Photo | undefined;
  preview: string;
  onSearchChange: (value: string) => void;
  onSortChange: (value: number) => void;
  onRuleChange: (value: number) => void;
  onUndo: () => void;
  onSelectionChange: (ids: Set<number>, nextRule?: number) => void;
  onSelectPhoto: (photo: Photo) => void;
  onOpenFolder: (path: string) => void;
  onReviewChanges: () => void;
};

export function ResultsView({
  groups,
  compare,
  supportsOpenFolder,
  search,
  sort,
  rule,
  checked,
  historyLength,
  activePhoto,
  preview,
  onSearchChange,
  onSortChange,
  onRuleChange,
  onUndo,
  onSelectionChange,
  onSelectPhoto,
  onOpenFolder,
  onReviewChanges,
}: ResultsViewProps) {
  const [isCompact, setIsCompact] = useState(() =>
    typeof window !== "undefined" ? window.matchMedia("(max-width: 760px)").matches : false
  );
  const [sheetOpen, setSheetOpen] = useState(false);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const mq = window.matchMedia("(max-width: 760px)");
    const listener = (e: MediaQueryListEvent) => {
      setIsCompact(e.matches);
      if (!e.matches) setSheetOpen(false);
    };
    setIsCompact(mq.matches);
    mq.addEventListener("change", listener);
    return () => mq.removeEventListener("change", listener);
  }, []);

  const groupBytes = (g: Photo[]) => g.reduce((sum, p) => sum + (checked.has(p.id) ? p.size : 0), 0);
  const sortKey = (g: Photo[]) => {
    if (sort === 0) return g.length;
    if (sort === 1) return g.reduce((max, p) => Math.max(max, p.size), 0);
    return groupBytes(g);
  };

  const ordered = [...groups].sort((a, b) => sortKey(b) - sortKey(a));
  const query = search.trim().toLowerCase();
  const filtered = query
    ? ordered.filter((g) => g.some((p) => formatPath(p.path).toLowerCase().includes(query)))
    : ordered;

  const totalBytes = ordered.flat().reduce((sum, p) => sum + (checked.has(p.id) ? p.size : 0), 0);

  const renderInspectorDetails = () => {
    if (!activePhoto) return null;
    return (
      <>
        <div className={`preview-stage ${preview && preview !== "error" ? "" : "is-placeholder"}`}>
          {preview && preview !== "error" ? (
            <img src={preview} alt={activePhoto.name} />
          ) : (
            <span className="muted-sm">
              {preview === "error" ? "No preview" : "Loading…"}
            </span>
          )}
        </div>

        <div className="inspector-body">
          <div className="inspector-title-row">
            <h2 className="inspector-title">{activePhoto.name}</h2>
            {activePhoto.frames && activePhoto.frames > 1 && (
              <span className="m3-tag">{activePhoto.frames}f</span>
            )}
          </div>

          <div className="inspector-stats tabular">
            {activePhoto.width} × {activePhoto.height} · {formatBytes(activePhoto.size)}
          </div>

          <dl className="inspector-meta">
            <div>
              <dt>Path</dt>
              <dd className="path-wrap" title={formatPath(activePhoto.path)}>
                {formatWrappablePath(activePhoto.path)}
              </dd>
            </div>
            <div className="meta-pair">
              <div>
                <dt>Created</dt>
                <dd>{formatDate(activePhoto.created)}</dd>
              </div>
              <div>
                <dt>Modified</dt>
                <dd>{formatDate(activePhoto.modified)}</dd>
              </div>
            </div>
          </dl>
        </div>
      </>
    );
  };

  return (
    <div className="view">
      <header className="view-header results-header">
        <div className="title-cluster">
          <h1 className="view-title">Results</h1>
          <span className="count-chip tabular">
            {groups.length} {groups.length === 1 ? "group" : "groups"}
          </span>
        </div>

        <div className="results-controls">
          <div className="m3-search">
            <SearchIcon className="search-glyph" />
            <input
              type="search"
              aria-label="Filter groups"
              placeholder="Filter"
              value={search}
              onChange={(e) => onSearchChange(e.target.value)}
            />
            {search && (
              <button
                type="button"
                className="m3-icon-btn search-clear"
                aria-label="Clear filter"
                onClick={() => onSearchChange("")}
              >
                <CloseIcon className="icon-16" />
              </button>
            )}
          </div>

          <button
            type="button"
            className="m3-icon-btn has-border"
            aria-label="Undo selection"
            title="Undo"
            disabled={historyLength === 0}
            onClick={onUndo}
          >
            <UndoIcon className="icon-18" />
          </button>

          <select
            className="m3-select"
            aria-label="Sort groups"
            value={sort}
            onChange={(e) => onSortChange(Number(e.target.value))}
          >
            <option value={0}>Most copies</option>
            <option value={1}>Largest file</option>
            <option value={2}>Reclaimable</option>
          </select>

          {!compare && (
            <select
              className="m3-select"
              aria-label="Retention rule"
              value={rule}
              onChange={(e) => onRuleChange(Number(e.target.value))}
            >
              {rules.map((label, idx) => (
                <option key={label} value={idx}>
                  {label}
                </option>
              ))}
            </select>
          )}
        </div>
      </header>

      <div className="results-split">
        <section className="results-list" aria-label="Duplicate groups">
          {groups.length === 0 && (
            <div className="empty-pane">
              <CheckIcon className="empty-glyph" />
              <h2>No duplicates</h2>
            </div>
          )}

          {groups.length > 0 && filtered.length === 0 && (
            <div className="empty-pane">
              <SearchIcon className="empty-glyph" />
              <h2>No matches</h2>
              <button
                type="button"
                className="m3-btn m3-btn-tonal"
                onClick={() => onSearchChange("")}
              >
                Clear filter
              </button>
            </div>
          )}

          {filtered.map((group, idx) => (
            <article className="group-card" key={group[0].id}>
              <header className="group-head">
                <span>
                  Group {idx + 1} · {group.length} copies
                </span>
                <span className="tabular">{formatBytes(groupBytes(group))}</span>
              </header>

              {group.map((item) => {
                const isChecked = checked.has(item.id);
                const isLastKeeper =
                  !isChecked && group.every((other) => other.id === item.id || checked.has(other.id));
                const isActive = activePhoto?.id === item.id;
                const display = splitPathDisplay(item.path);
                const parentDisplay = display.parent || display.full;

                return (
                  <div className={`item-row ${isActive ? "is-active" : ""}`} key={item.id}>
                    <input
                      type="checkbox"
                      className="m3-checkbox"
                      aria-label={`Mark ${item.name} for removal`}
                      disabled={item.protected || isLastKeeper}
                      checked={isChecked}
                      onChange={() => onSelectionChange(toggle(group, item, checked))}
                    />
                    <div className="item-main">
                      <button
                        type="button"
                        className="item-select"
                        onClick={() => {
                          onSelectPhoto(item);
                          if (isCompact) setSheetOpen(true);
                        }}
                      >
                        <span className="item-name">{item.name}</span>
                        <span className="item-path" title={display.full}>
                          {formatWrappablePath(parentDisplay)}
                        </span>
                      </button>
                      <div className="item-meta">
                        <span
                          className={`m3-tag ${
                            item.protected ? "is-locked" : isChecked ? "is-move" : "is-keep"
                          }`}
                        >
                          {item.protected ? "Library" : isChecked ? "Remove" : "Keep"}
                        </span>
                        <span className="item-size tabular">{formatBytes(item.size)}</span>
                      </div>
                    </div>
                  </div>
                );
              })}
            </article>
          ))}
        </section>

        {!isCompact && activePhoto && (
          <aside className="inspector" aria-label="Selected image">
            {renderInspectorDetails()}
            {supportsOpenFolder && (
              <div className="inspector-actions">
                <button
                  type="button"
                  className="m3-btn m3-btn-tonal full-w"
                  onClick={() => onOpenFolder(activePhoto.path)}
                >
                  <FolderOpenIcon className="btn-glyph" />
                  Open folder
                </button>
              </div>
            )}
          </aside>
        )}
      </div>

      {isCompact && sheetOpen && activePhoto && (
        <Modal
          ariaLabel={activePhoto.name}
          className="is-inspector-modal"
          onClose={() => setSheetOpen(false)}
        >
          <div className="inspector-modal-scroll">{renderInspectorDetails()}</div>
          <div className="inspector-modal-footer">
            {supportsOpenFolder && (
              <button
                type="button"
                className="m3-btn m3-btn-tonal"
                onClick={() => onOpenFolder(activePhoto.path)}
              >
                <FolderOpenIcon className="btn-glyph" />
                Open folder
              </button>
            )}
            <button
              type="button"
              className="m3-btn m3-btn-text"
              onClick={() => setSheetOpen(false)}
            >
              Close
            </button>
          </div>
        </Modal>
      )}

      {checked.size > 0 && (
        <div className="fab-row split-bar">
          <span className="summary-text tabular">
            {checked.size} selected · {formatBytes(totalBytes)}
            {query ? " (all groups)" : ""}
          </span>
          <button type="button" className="m3-fab" onClick={onReviewChanges}>
            <TrashIcon className="btn-glyph" />
            Remove {checked.size}
          </button>
        </div>
      )}
    </div>
  );
}
