import { useState } from "react";
import { ChevronDownIcon, ChevronUpIcon, CloseIcon, DragHandleIcon, PlusIcon } from "./Icons.tsx";
import { M3Select } from "./M3Select.tsx";
import { Modal } from "./Modal.tsx";
import {
  KEEP_CRITERIA,
  nextTieBreakerCriterion,
  type KeepCriterion,
  type KeepRuleConfig,
} from "../rules.ts";
import { usePointerReorder } from "../usePointerReorder.ts";
import { SegmentedControl } from "./SegmentedControl.tsx";

type KeepRuleModalProps = {
  value: KeepRuleConfig;
  title?: string;
  applyLabel?: string;
  onApply: (next: KeepRuleConfig) => void;
  onClose: () => void;
};

const MAX_LEVELS = 5;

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

  const nextSuggestion = nextTieBreakerCriterion(criteria);

  function updateLevel(index: number, nextId: KeepCriterion) {
    setCriteria((prev) => prev.map((id, i) => (i === index ? nextId : id)));
  }

  function reorderLevel(from: number, to: number) {
    setCriteria((prev) => {
      if (from === to || from < 0 || to < 0 || from >= prev.length || to >= prev.length) {
        return prev;
      }
      const next = [...prev];
      const [moved] = next.splice(from, 1);
      next.splice(to, 0, moved);
      return next;
    });
  }

  function removeLevel(index: number) {
    setCriteria((prev) => (prev.length <= 1 ? prev : prev.filter((_, i) => i !== index)));
  }

  function addLevel() {
    if (criteria.length >= MAX_LEVELS || !nextSuggestion) return;
    setCriteria((prev) => [...prev, nextSuggestion]);
  }

  const reorder = usePointerReorder(criteria.length, reorderLevel);

  return (
    <Modal ariaLabel={title} onClose={onClose}>
      <h2 className="dialog-title">{title}</h2>
      <p className="dialog-sub">
        When two copies tie, the next rule decides which one to keep.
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
            const dragging = reorder.isDragging(index);

            return (
              <div
                ref={reorder.setRowRef(index)}
                className={`rule-level-row ${dragging ? "is-dragging-row" : ""}`}
                style={reorder.getRowStyle(index)}
                key={criterion}
              >
                {criteria.length > 1 && (
                  <button
                    type="button"
                    className={`m3-icon-btn drag-handle ${dragging ? "is-grabbing" : ""}`}
                    aria-label={`Drag to reorder level ${index + 1}`}
                    title="Drag to reorder"
                    {...reorder.getHandleProps(index)}
                  >
                    <DragHandleIcon className="icon-18" />
                  </button>
                )}
                <span className="rule-level-badge tabular">{index + 1}</span>
                <div className="rule-level-select">
                  <M3Select
                    ariaLabel={`Priority level ${index + 1}`}
                    value={criterion}
                    options={options}
                    onChange={(next) => updateLevel(index, next)}
                    className="full-w"
                  />
                  {criteria.length > 1 && (
                    <div className="hover-reorder-btns">
                      <button
                        type="button"
                        className="m3-icon-btn"
                        aria-label={`Move level ${index + 1} up`}
                        title="Move up"
                        disabled={index === 0}
                        onClick={(e) => {
                          e.stopPropagation();
                          reorderLevel(index, index - 1);
                        }}
                      >
                        <ChevronUpIcon className="icon-16" />
                      </button>
                      <button
                        type="button"
                        className="m3-icon-btn"
                        aria-label={`Move level ${index + 1} down`}
                        title="Move down"
                        disabled={index === criteria.length - 1}
                        onClick={(e) => {
                          e.stopPropagation();
                          reorderLevel(index, index + 1);
                        }}
                      >
                        <ChevronDownIcon className="icon-16" />
                      </button>
                    </div>
                  )}
                </div>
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
            );
          })}

          {criteria.length < MAX_LEVELS && nextSuggestion !== null && (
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
