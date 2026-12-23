import { useEffect, useRef, type ReactNode } from "react";

type ModalProps = {
  children: ReactNode;
  onClose: () => void;
  ariaLabel: string;
  className?: string;
};

export function Modal({ children, onClose, ariaLabel, className }: ModalProps) {
  const ref = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (!el.open) el.showModal();
    el.focus({ preventScroll: true });
    const scroller = el.querySelector<HTMLElement>(".inspector-modal-scroll");
    if (scroller) scroller.scrollTop = 0;
    return () => {
      if (el.open) el.close();
    };
  }, []);

  return (
    <dialog
      ref={ref}
      tabIndex={-1}
      className={`m3-dialog ${className ?? ""}`.trim()}
      aria-label={ariaLabel}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (e.target === ref.current) onClose();
      }}
    >
      <div className="m3-dialog-body">{children}</div>
    </dialog>
  );
}
