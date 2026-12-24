import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";

type DragState = {
  index: number;
  offsetY: number;
};

type ActiveDrag = {
  pointerId: number;
  index: number;
  startY: number;
  offsetY: number;
};

/**
 * Touch- and mouse-friendly vertical drag-to-reorder helper using window-level
 * Pointer Events so DOM reparenting during row swaps never drops the drag.
 * Keyboard users can press ArrowUp / ArrowDown while focusing any handle.
 */
export function usePointerReorder(
  itemCount: number,
  onMove: (from: number, to: number) => void
) {
  const [drag, setDrag] = useState<DragState | null>(null);
  const rowRefs = useRef<(HTMLElement | null)[]>([]);
  const activeRef = useRef<ActiveDrag | null>(null);
  const itemCountRef = useRef(itemCount);
  const onMoveRef = useRef(onMove);
  const cleanupListenersRef = useRef<(() => void) | null>(null);

  itemCountRef.current = itemCount;
  onMoveRef.current = onMove;

  useEffect(() => {
    rowRefs.current.length = itemCount;
  }, [itemCount]);

  const endDrag = useCallback(() => {
    cleanupListenersRef.current?.();
    cleanupListenersRef.current = null;
    activeRef.current = null;
    setDrag(null);
    document.body.classList.remove("is-reordering");
  }, []);

  useEffect(() => endDrag, [endDrag]);

  const setRowRef = (index: number) => (el: HTMLElement | null) => {
    rowRefs.current[index] = el;
  };

  const getHandleProps = (index: number) => ({
    onPointerDown: (e: ReactPointerEvent<HTMLButtonElement>) => {
      if (itemCount < 2 || e.button > 0) return;
      e.preventDefault();
      endDrag();
      window.getSelection()?.removeAllRanges();
      document.body.classList.add("is-reordering");
      activeRef.current = { pointerId: e.pointerId, index, startY: e.clientY, offsetY: 0 };
      setDrag({ index, offsetY: 0 });

      const onWindowMove = (ev: PointerEvent) => {
        const state = activeRef.current;
        if (!state || state.pointerId !== ev.pointerId) return;
        ev.preventDefault();

        const count = itemCountRef.current;
        rowRefs.current.length = count;
        let currentIndex = state.index;
        const currentEl = rowRefs.current[currentIndex];
        if (!currentEl) return;

        const currentRect = currentEl.getBoundingClientRect();
        let slotTop = currentRect.top - state.offsetY;
        let slotBottom = currentRect.bottom - state.offsetY;
        const slotHeight = currentRect.height;

        const firstEl = rowRefs.current[0];
        const lastEl = rowRefs.current[count - 1];
        const listTop =
          currentIndex === 0 || !firstEl ? slotTop : firstEl.getBoundingClientRect().top;
        const listBottom =
          currentIndex === count - 1 || !lastEl
            ? slotBottom
            : lastEl.getBoundingClientRect().bottom;

        const clampOffset = (raw: number, sTop: number, sBottom: number) =>
          Math.max(listTop - sTop, Math.min(listBottom - sBottom, raw));

        let clamped = clampOffset(ev.clientY - state.startY, slotTop, slotBottom);
        const dragMid = slotTop + clamped + slotHeight / 2;

        if (clamped > 0 && currentIndex < count - 1) {
          const nextEl = rowRefs.current[currentIndex + 1];
          if (nextEl) {
            const nextRect = nextEl.getBoundingClientRect();
            const nextMid = nextRect.top + nextRect.height / 2;
            if (dragMid >= nextMid - 1) {
              const rawStride = nextRect.bottom - slotBottom;
              const stride = rawStride > 0 ? rawStride : nextRect.height;
              onMoveRef.current(currentIndex, currentIndex + 1);
              currentIndex += 1;
              state.startY += stride;
              slotTop += stride;
              slotBottom += stride;
              clamped = clampOffset(ev.clientY - state.startY, slotTop, slotBottom);
              navigator.vibrate?.(10);
            }
          }
        } else if (clamped < 0 && currentIndex > 0) {
          const prevEl = rowRefs.current[currentIndex - 1];
          if (prevEl) {
            const prevRect = prevEl.getBoundingClientRect();
            const prevMid = prevRect.top + prevRect.height / 2;
            if (dragMid <= prevMid + 1) {
              const rawStride = slotTop - prevRect.top;
              const stride = rawStride > 0 ? rawStride : prevRect.height;
              onMoveRef.current(currentIndex, currentIndex - 1);
              currentIndex -= 1;
              state.startY -= stride;
              slotTop -= stride;
              slotBottom -= stride;
              clamped = clampOffset(ev.clientY - state.startY, slotTop, slotBottom);
              navigator.vibrate?.(10);
            }
          }
        }

        state.index = currentIndex;
        state.offsetY = clamped;
        setDrag({ index: currentIndex, offsetY: clamped });
      };

      const onWindowUp = (ev: PointerEvent) => {
        if (activeRef.current?.pointerId !== ev.pointerId) return;
        endDrag();
      };

      const onWindowBlur = () => {
        endDrag();
      };

      window.addEventListener("pointermove", onWindowMove, { passive: false });
      window.addEventListener("pointerup", onWindowUp);
      window.addEventListener("pointercancel", onWindowUp);
      window.addEventListener("blur", onWindowBlur);
      cleanupListenersRef.current = () => {
        window.removeEventListener("pointermove", onWindowMove);
        window.removeEventListener("pointerup", onWindowUp);
        window.removeEventListener("pointercancel", onWindowUp);
        window.removeEventListener("blur", onWindowBlur);
      };
    },
    onKeyDown: (e: KeyboardEvent<HTMLButtonElement>) => {
      if (e.key === "ArrowUp" && index > 0) {
        e.preventDefault();
        onMove(index, index - 1);
      } else if (e.key === "ArrowDown" && index < itemCount - 1) {
        e.preventDefault();
        onMove(index, index + 1);
      }
    },
  });

  const isDragging = (index: number) => drag?.index === index;

  const getRowStyle = (index: number): CSSProperties | undefined => {
    if (!drag || drag.index !== index) return undefined;
    return { transform: `translateY(${drag.offsetY}px)` };
  };

  return { setRowRef, getHandleProps, isDragging, getRowStyle };
}
