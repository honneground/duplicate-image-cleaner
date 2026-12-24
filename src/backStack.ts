type BackHandler = () => boolean;

const stack: BackHandler[] = [];

declare global {
  interface Window {
    __handleAndroidBack?: () => boolean;
  }
}

export function pushBackHandler(handler: BackHandler): () => void {
  stack.push(handler);
  return () => {
    const idx = stack.lastIndexOf(handler);
    if (idx !== -1) stack.splice(idx, 1);
  };
}

export function handleAndroidBack(): boolean {
  for (let i = stack.length - 1; i >= 0; i--) {
    try {
      if (stack[i]()) return true;
    } catch {
      // Continue down stack if a handler throws.
    }
  }
  return false;
}

if (typeof window !== "undefined") {
  window.__handleAndroidBack = handleAndroidBack;
}
