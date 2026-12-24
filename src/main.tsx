import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import { loadSettings } from "./settings.ts";
import { applyMaterialTheme } from "./theme.ts";
import { getWebCapabilities, isTauriRuntime } from "./webEngine.ts";
import "./style.css";

// Apply Material 3 Expressive tokens synchronously before first paint to avoid unstyled flash.
const initialSettings = loadSettings();
applyMaterialTheme(initialSettings.seedColor, initialSettings.themeMode);

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>
);

if (
  typeof window !== "undefined" &&
  !isTauriRuntime() &&
  !getWebCapabilities().isMobileBrowser
) {
  if (!document.querySelector('link[rel="manifest"]')) {
    const manifestLink = document.createElement("link");
    manifestLink.rel = "manifest";
    manifestLink.href = "./manifest.webmanifest";
    document.head.appendChild(manifestLink);
  }
  if ("serviceWorker" in navigator) {
    window.addEventListener("load", () => {
      navigator.serviceWorker.register("./sw.js").catch(() => {});
    });
  }
}
