import { useEffect, useRef, type ReactNode } from "react";
import { pushBackHandler } from "../backStack.ts";

type ModalProps = {
  children: ReactNode;
  onClose: () => void;
  ariaLabel: string;
  className?: string;
};

export function Modal({ children, onClose, ariaLabel, className }: ModalProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const onCloseRef = useRef(onClose);
  const pointerDownOnBackdrop = useRef(false);
  onCloseRef.current = onClose;

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (!el.open) el.showModal();
    el.focus({ preventScroll: true });
    const scroller = el.querySelector<HTMLElement>(".inspector-modal-scroll");
    if (scroller) scroller.scrollTop = 0;
    const popBack = pushBackHandler(() => {
      onCloseRef.current();
      return true;
    });
    return () => {
      popBack();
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
      onPointerDown={(e) => {
        pointerDownOnBackdrop.current = e.target === ref.current;
      }}
      onClick={(e) => {
        if (pointerDownOnBackdrop.current && e.target === ref.current) {
          onClose();
        }
        pointerDownOnBackdrop.current = false;
      }}
    >
      <div className="m3-dialog-body">{children}</div>
    </dialog>
  );
}
