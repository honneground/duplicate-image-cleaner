import { useState } from "react";
import { ChevronDownIcon, ChevronUpIcon, CloseIcon, PlusIcon } from "./Icons.tsx";
import { M3Select } from "./M3Select.tsx";
import { Modal } from "./Modal.tsx";
import { KEEP_CRITERIA, type KeepCriterion, type KeepRuleConfig } from "../rules.ts";
import { SegmentedControl } from "./SegmentedControl.tsx";

type KeepRuleModalProps = {
  value: KeepRuleConfig;
  title?: string;
  applyLabel?: string;
  onApply: (next: KeepRuleConfig) => void;
  onClose: () => void;
};

const MAX_LEVELS = 4;

export function KeepRuleModal({
  value,
  title = "Keep rules",
  applyLabel = "Apply",
  onApply,
  onClose,
}: KeepRuleModalProps) {
  const [manual, setManual] = useState(value.manual);
  const [criteria, setCriteria] = useState<KeepCriterion[]>(
    value.criteria.length > 0 ? [...value.criteria] : ["name_asc"]
  );

  const unused = KEEP_CRITERIA.filter((c) => !criteria.includes(c.id));

  function updateLevel(index: number, nextId: KeepCriterion) {
    setCriteria((prev) => prev.map((id, i) => (i === index ? nextId : id)));
  }

  function moveLevel(index: number, delta: number) {
    setCriteria((prev) => {
      const target = index + delta;
      if (target < 0 || target >= prev.length) return prev;
      const next = [...prev];
      const [moved] = next.splice(index, 1);
      next.splice(target, 0, moved);
      return next;
    });
  }

  function removeLevel(index: number) {
    setCriteria((prev) => (prev.length <= 1 ? prev : prev.filter((_, i) => i !== index)));
  }

  function addLevel() {
    if (criteria.length >= MAX_LEVELS || unused.length === 0) return;
    // Prefer a distinct-category tie-breaker (e.g. path_shallow after name_asc).
    const first = criteria[0];
    const smartPick =
      first === "name_asc" || first === "name_desc"
        ? unused.find((c) => c.id === "path_shallow") ?? unused[0]
        : first === "path_shallow" || first === "path_deep"
          ? unused.find((c) => c.id === "name_asc") ?? unused[0]
          : unused[0];
    setCriteria((prev) => [...prev, smartPick.id]);
  }

  return (
    <Modal ariaLabel={title} onClose={onClose}>
      <h2 className="dialog-title">{title}</h2>
      <p className="dialog-sub">
        When two copies tie on level 1, the next level decides which one to keep.
      </p>

      <div className="dialog-option">
        <span>Mode</span>
        <SegmentedControl
          ariaLabel="Keep selection mode"
          value={manual ? "manual" : "auto"}
          onChange={(mode) => setManual(mode === "manual")}
          options={[
            { label: "Auto", value: "auto" },
            { label: "Manual", value: "manual" },
          ]}
        />
      </div>

      {manual ? (
        <p className="muted-sm">
          Nothing is pre-selected for removal. Pick copies yourself in Results.
        </p>
      ) : (
        <div className="rule-levels">
          {criteria.map((criterion, index) => {
            const options = KEEP_CRITERIA.filter(
              (c) => c.id === criterion || !criteria.includes(c.id)
            ).map((c) => ({ value: c.id, label: c.label }));

            return (
              <div className="rule-level-row" key={`${index}-${criterion}`}>
                <span className="rule-level-badge tabular">{index + 1}</span>
                <div className="rule-level-select">
                  <M3Select
                    ariaLabel={`Priority level ${index + 1}`}
                    value={criterion}
                    options={options}
                    onChange={(next) => updateLevel(index, next)}
                    className="full-w"
                  />
                </div>
                <div className="rule-level-actions">
                  {criteria.length > 1 && (
                    <>
                      <button
                        type="button"
                        className="m3-icon-btn"
                        aria-label={`Move level ${index + 1} up`}
                        disabled={index === 0}
                        onClick={() => moveLevel(index, -1)}
                      >
                        <ChevronUpIcon className="icon-18" />
                      </button>
                      <button
                        type="button"
                        className="m3-icon-btn"
                        aria-label={`Move level ${index + 1} down`}
                        disabled={index === criteria.length - 1}
                        onClick={() => moveLevel(index, 1)}
                      >
                        <ChevronDownIcon className="icon-18" />
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    className="m3-icon-btn is-danger"
                    aria-label={`Remove level ${index + 1}`}
                    disabled={criteria.length <= 1}
                    onClick={() => removeLevel(index)}
                  >
                    <CloseIcon className="icon-18" />
                  </button>
                </div>
              </div>
            );
          })}

          {criteria.length < MAX_LEVELS && unused.length > 0 && (
            <button
              type="button"
              className="m3-btn m3-btn-tonal rule-add-btn"
              onClick={addLevel}
            >
              <PlusIcon className="btn-glyph" />
              Add tie-breaker
            </button>
          )}
        </div>
      )}

      <div className="dialog-actions">
        <button type="button" className="m3-btn m3-btn-text" onClick={onClose}>
          Cancel
        </button>
        <button
          type="button"
          className="m3-btn m3-btn-filled"
          onClick={() => onApply({ manual, criteria })}
        >
          {applyLabel}
        </button>
      </div>
    </Modal>
  );
}
