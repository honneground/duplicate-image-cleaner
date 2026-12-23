import { useEffect, useRef, type ReactNode } from "react";

type ModalProps = {
  children: ReactNode;
  onClose: () => void;
  ariaLabel: string;
};

export function Modal({ children, onClose, ariaLabel }: ModalProps) {
  const ref = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (!el.open) el.showModal();
    return () => {
      if (el.open) el.close();
    };
  }, []);

  return (
    <dialog
      ref={ref}
      className="m3-dialog"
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
