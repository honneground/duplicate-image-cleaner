import { CheckIcon } from "./Icons.tsx";

type SwitchProps = {
  checked: boolean;
  onChange: (checked: boolean) => void;
  ariaLabel: string;
};

/** Material 3 Expressive toggle switch with animated thumb and checkmark. */
export function Switch({ checked, onChange, ariaLabel }: SwitchProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      className={`m3-switch ${checked ? "is-checked" : ""}`}
      onClick={() => onChange(!checked)}
    >
      <span className="m3-switch-thumb">
        <CheckIcon className="m3-switch-check" />
      </span>
    </button>
  );
}
