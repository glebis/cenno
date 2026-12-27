import React from "react";
import ReactDOM from "react-dom/client";
import { getCurrentWindow } from "@tauri-apps/api/window";
import "./styles/tokens.css";
import "./styles/theme.css";
import App, { sweepForeignDrafts } from "./App";
import InterviewWindow from "./flipdot/InterviewWindow";
import SettingsWindow from "./SettingsWindow";
import HelpWindow from "./HelpWindow";
import { loadUserConfig, refreshUserConfig } from "./userConfig";

// One frontend bundle serves four windows. The `main` window is the floating
// prompt panel (App); `settings` and `help` (both opened from the tray) and
// `interview` (the full-screen board) render their own UI. Branch on the Tauri window label.
function rootFor(label: string) {
  if (label === "settings") return <SettingsWindow />;
  if (label === "help") return <HelpWindow />;
  if (label === "interview") return <InterviewWindow />;
  return <App />;
}

function mount() {
  let label = "main";
  try {
    label = getCurrentWindow().label;
  } catch {
    // Non-Tauri context (e.g. plain Vite preview) → default to the panel.
  }
  if (label === "main") sweepForeignDrafts();
  ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
    <React.StrictMode>{rootFor(label)}</React.StrictMode>,
  );
}

// Apply external config (~/.cenno tokens + widgets) before first paint so the
// theme override and custom widgets are in place; never block startup on it.
// That is the snapshot from launch. A later window, such as the full-screen
// interview, also takes over what was changed in Settings since.
loadUserConfig().then(refreshUserConfig).finally(mount);
