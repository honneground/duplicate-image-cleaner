import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { pushBackHandler } from "../backStack.ts";
import { CheckIcon, ChevronDownIcon } from "./Icons.tsx";
import { Modal } from "./Modal.tsx";

export type SelectOption<T extends string | number> = {
  value: T;
  label: string;
  disabled?: boolean;
};

type M3SelectProps<T extends string | number> = {
  value: T;
  options: SelectOption<T>[];
  onChange: (value: T) => void;
  ariaLabel: string;
  title?: string;
  disabled?: boolean;
  className?: string;
};

export function M3Select<T extends string | number>({
  value,
  options,
  onChange,
  ariaLabel,
  title,
  disabled,
  className,
}: M3SelectProps<T>) {
  const [open, setOpen] = useState(false);
  const [isMobile, setIsMobile] = useState(() =>
    typeof window !== "undefined" ? window.matchMedia("(max-width: 760px)").matches : false
  );
  const [pos, setPos] = useState<{
    top?: number;
    bottom?: number;
    left: number;
    minWidth: number;
    maxHeight: number;
    flipUp: boolean;
  } | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const selected = options.find((o) => o.value === value) ?? options[0];

  useEffect(() => {
    if (typeof window === "undefined") return;
    const mq = window.matchMedia("(max-width: 760px)");
    const listener = (e: MediaQueryListEvent) => setIsMobile(e.matches);
    setIsMobile(mq.matches);
    mq.addEventListener("change", listener);
    return () => mq.removeEventListener("change", listener);
  }, []);

  // Desktop popover handles Back, Escape, and outside clicks directly.
  // Mobile uses <Modal> (native <dialog>.showModal() Top Layer), which handles all three.
  useEffect(() => {
    if (!open || isMobile) return;

    const popBack = pushBackHandler(() => {
      setOpen(false);
      return true;
    });

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };

    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (triggerRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      setOpen(false);
    };

    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("pointerdown", onPointerDown, true);

    return () => {
      popBack();
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("pointerdown", onPointerDown, true);
    };
  }, [open, isMobile]);

  useLayoutEffect(() => {
    if (!open || isMobile || !triggerRef.current) {
      setPos(null);
      return;
    }
    const updatePosition = () => {
      if (!triggerRef.current) return;
      const rect = triggerRef.current.getBoundingClientRect();
      const estimatedH = Math.min(340, options.length * 44 + 16);
      const spaceBelow = window.innerHeight - rect.bottom - 12;
      const spaceAbove = rect.top - 12;
      const flipUp = spaceBelow < estimatedH && spaceAbove > spaceBelow;
      const maxHeight = Math.min(
        340,
        Math.max(120, Math.floor((flipUp ? spaceAbove : spaceBelow) - 6))
      );
      const minWidth = Math.max(rect.width, 190);
      const maxLeft = Math.max(8, window.innerWidth - minWidth - 12);
      setPos({
        top: flipUp ? undefined : rect.bottom + 6,
        bottom: flipUp ? Math.max(8, window.innerHeight - rect.top + 6) : undefined,
        left: Math.min(Math.max(8, rect.left), maxLeft),
        minWidth,
        maxHeight,
        flipUp,
      });
    };
    updatePosition();
    window.addEventListener("resize", updatePosition);
    window.addEventListener("scroll", updatePosition, true);
    return () => {
      window.removeEventListener("resize", updatePosition);
      window.removeEventListener("scroll", updatePosition, true);
    };
  }, [open, isMobile, options.length]);

  const handleSelect = (next: T) => {
    setOpen(false);
    onChange(next);
    triggerRef.current?.focus();
  };

  // On desktop, portal inside any enclosing <dialog> so the popover stays in the Top Layer.
  const desktopPortalTarget = triggerRef.current?.closest("dialog") ?? document.body;

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className={`m3-select-trigger ${open ? "is-open" : ""} ${className ?? ""}`.trim()}
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        title={title}
        disabled={disabled}
        onClick={() => setOpen((prev) => !prev)}
      >
        <span className="m3-select-label">{selected?.label ?? ""}</span>
        <ChevronDownIcon className="m3-select-chevron" />
      </button>

      {open && isMobile && (
        <Modal
          ariaLabel={ariaLabel}
          className="m3-select-dialog"
          onClose={() => setOpen(false)}
        >
          <div className="m3-select-sheet-title">{ariaLabel}</div>
          <div className="m3-select-sheet-list" role="listbox" aria-label={ariaLabel}>
            {options.map((opt) => {
              const active = opt.value === value;
              return (
                <button
                  key={String(opt.value)}
                  type="button"
                  role="option"
                  aria-selected={active}
                  disabled={opt.disabled}
                  className={`m3-menu-item ${active ? "is-selected" : ""}`}
                  onClick={() => handleSelect(opt.value)}
                >
                  <span className="m3-menu-check">
                    {active && <CheckIcon className="icon-16" />}
                  </span>
                  <span className="m3-menu-label">{opt.label}</span>
                </button>
              );
            })}
          </div>
        </Modal>
      )}

      {open &&
        !isMobile &&
        pos &&
        createPortal(
          <div
            ref={menuRef}
            className={`m3-menu ${pos.flipUp ? "is-flip-up" : ""}`}
            role="listbox"
            aria-label={ariaLabel}
            style={{
              top: pos.top !== undefined ? `${pos.top}px` : undefined,
              bottom: pos.bottom !== undefined ? `${pos.bottom}px` : undefined,
              left: `${pos.left}px`,
              minWidth: `${pos.minWidth}px`,
              maxHeight: `${pos.maxHeight}px`,
            }}
          >
            {options.map((opt) => {
              const active = opt.value === value;
              return (
                <button
                  key={String(opt.value)}
                  type="button"
                  role="option"
                  aria-selected={active}
                  disabled={opt.disabled}
                  className={`m3-menu-item ${active ? "is-selected" : ""}`}
                  onClick={() => handleSelect(opt.value)}
                >
                  <span className="m3-menu-check">
                    {active && <CheckIcon className="icon-16" />}
                  </span>
                  <span className="m3-menu-label">{opt.label}</span>
                </button>
              );
            })}
          </div>,
          desktopPortalTarget
        )}
    </>
  );
}
