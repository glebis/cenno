// The full-screen interview, playable on the site. This mounts the app's own
// InterviewWindow; only the Rust side is replaced (backend.ts). The landing page
// shows it in an iframe, because it owns its window: keys, size and page colours.
import { createRoot } from "react-dom/client";
import "@app/styles/tokens.css";
import "@app/styles/theme.css";
import "@app/App.css";
import InterviewWindow from "@app/flipdot/InterviewWindow";
import { loadUserConfig } from "@app/userConfig";
import "./demo.css";

void loadUserConfig().then(() =>
  createRoot(document.getElementById("root")!).render(<InterviewWindow />),
);
