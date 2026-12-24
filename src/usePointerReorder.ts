import { useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from "react";

type DragState = {
  index: number;
  offsetY: number;
};

/**
 * Touch- and mouse-friendly vertical drag-to-reorder helper using Pointer Events.
 * Keyboard users can press ArrowUp / ArrowDown while focusing any handle.
 */
export function usePointerReorder(
  itemCount: number,
  onMove: (from: number, to: number) => void
) {
  const [drag, setDrag] = useState<DragState | null>(null);
  const rowRefs = useRef<(HTMLElement | null)[]>([]);
  const activeRef = useRef<{ pointerId: number; index: number; startY: number } | null>(null);

  const setRowRef = (index: number) => (el: HTMLElement | null) => {
    rowRefs.current[index] = el;
  };

  const getHandleProps = (index: number) => ({
    onPointerDown: (e: PointerEvent<HTMLButtonElement>) => {
      if (itemCount < 2 || e.button > 0) return;
      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);
      activeRef.current = { pointerId: e.pointerId, index, startY: e.clientY };
      setDrag({ index, offsetY: 0 });
    },
    onPointerMove: (e: PointerEvent<HTMLButtonElement>) => {
      const state = activeRef.current;
      if (!state || state.pointerId !== e.pointerId) return;
      e.preventDefault();

      let currentIndex = state.index;
      let startY = state.startY;
      const currentEl = rowRefs.current[currentIndex];
      if (!currentEl) return;

      const deltaY = e.clientY - startY;
      const currentRect = currentEl.getBoundingClientRect();
      const currentMid = currentRect.top + currentRect.height / 2;

      if (deltaY > 0 && currentIndex < itemCount - 1) {
        const nextEl = rowRefs.current[currentIndex + 1];
        if (nextEl) {
          const nextRect = nextEl.getBoundingClientRect();
          const nextMid = nextRect.top + nextRect.height / 2;
          if (currentMid > nextMid - 4) {
            const step = nextRect.bottom - currentRect.bottom;
            onMove(currentIndex, currentIndex + 1);
            currentIndex += 1;
            startY += step > 0 ? step : nextRect.height;
            state.index = currentIndex;
            state.startY = startY;
            navigator.vibrate?.(10);
          }
        }
      } else if (deltaY < 0 && currentIndex > 0) {
        const prevEl = rowRefs.current[currentIndex - 1];
        if (prevEl) {
          const prevRect = prevEl.getBoundingClientRect();
          const prevMid = prevRect.top + prevRect.height / 2;
          if (currentMid < prevMid + 4) {
            const step = currentRect.top - prevRect.top;
            onMove(currentIndex, currentIndex - 1);
            currentIndex -= 1;
            startY -= step > 0 ? step : prevRect.height;
            state.index = currentIndex;
            state.startY = startY;
            navigator.vibrate?.(10);
          }
        }
      }

      setDrag({ index: currentIndex, offsetY: e.clientY - startY });
    },
    onPointerUp: (e: PointerEvent<HTMLButtonElement>) => {
      if (activeRef.current?.pointerId !== e.pointerId) return;
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
      activeRef.current = null;
      setDrag(null);
    },
    onPointerCancel: (e: PointerEvent<HTMLButtonElement>) => {
      if (activeRef.current?.pointerId !== e.pointerId) return;
      activeRef.current = null;
      setDrag(null);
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
