import { CheckIcon, CopyIcon } from "./Icons.tsx";

type ActivityViewProps = {
  errors: string[];
  onClear: () => void;
  onCopy: () => void;
};

export function ActivityView({ errors, onClear, onCopy }: ActivityViewProps) {
  return (
    <div className="view">
      <header className="view-header">
        <div className="title-cluster">
          <h1 className="view-title">Activity</h1>
          {errors.length > 0 && <span className="count-chip is-error tabular">{errors.length}</span>}
        </div>
        {errors.length > 0 && (
          <div className="inline-actions">
            <button type="button" className="m3-btn m3-btn-tonal" onClick={onCopy}>
              <CopyIcon className="btn-glyph" />
              Copy
            </button>
            <button type="button" className="m3-btn m3-btn-text" onClick={onClear}>
              Clear
            </button>
          </div>
        )}
      </header>

      <section className="panel-surface">
        {errors.length === 0 ? (
          <div className="empty-pane">
            <CheckIcon className="empty-glyph" />
            <h2>No issues</h2>
          </div>
        ) : (
          <ul className="activity-list">
            {errors.map((entry, idx) => (
              <li className="activity-row" key={`${idx}-${entry.slice(0, 24)}`}>
                {entry}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
