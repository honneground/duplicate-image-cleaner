import { LayersIcon, LogIcon, ScanIcon, SettingsIcon } from "./Icons.tsx";

export type NavDestination = "scan" | "results" | "activity" | "settings";

type NavRailProps = {
  active: NavDestination;
  groupCount: number | null;
  errorCount: number;
  disabled: boolean;
  onSelect: (dest: NavDestination) => void;
};

export function NavRail({ active, groupCount, errorCount, disabled, onSelect }: NavRailProps) {
  return (
    <aside className="nav-rail" aria-label="Primary navigation">
      <nav className="rail-items">
        <button
          type="button"
          className={`rail-item ${active === "scan" ? "is-active" : ""}`}
          aria-current={active === "scan" ? "page" : undefined}
          disabled={disabled}
          onClick={() => onSelect("scan")}
        >
          <span className="rail-pill">
            <ScanIcon className="rail-icon" />
          </span>
          <span className="rail-label">Scan</span>
        </button>

        <button
          type="button"
          className={`rail-item ${active === "results" ? "is-active" : ""}`}
          aria-current={active === "results" ? "page" : undefined}
          disabled={disabled || groupCount === null}
          onClick={() => onSelect("results")}
        >
          <span className="rail-pill">
            <LayersIcon className="rail-icon" />
            {groupCount !== null && groupCount > 0 && (
              <span className="rail-badge">{groupCount > 99 ? "99+" : groupCount}</span>
            )}
          </span>
          <span className="rail-label">Results</span>
        </button>

        <button
          type="button"
          className={`rail-item ${active === "activity" ? "is-active" : ""}`}
          aria-current={active === "activity" ? "page" : undefined}
          disabled={disabled}
          onClick={() => onSelect("activity")}
        >
          <span className="rail-pill">
            <LogIcon className="rail-icon" />
            {errorCount > 0 && (
              <span className="rail-badge is-error">{errorCount > 99 ? "99+" : errorCount}</span>
            )}
          </span>
          <span className="rail-label">Activity</span>
        </button>
      </nav>

      <div className="rail-footer">
        <button
          type="button"
          className={`rail-item ${active === "settings" ? "is-active" : ""}`}
          aria-current={active === "settings" ? "page" : undefined}
          disabled={disabled}
          onClick={() => onSelect("settings")}
        >
          <span className="rail-pill">
            <SettingsIcon className="rail-icon" />
          </span>
          <span className="rail-label">Settings</span>
        </button>
      </div>
    </aside>
  );
}
