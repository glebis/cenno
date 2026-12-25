/**
 * The small panel's offer of a full-screen interview. It says how long the run
 * is and lets the user decline as easily as accept: "Later" ends the run as
 * unanswered, "Answer here" keeps it in the panel.
 */
import { useEffect } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { Prompt } from "../PromptPanel";
import "./flipdot.css";

export function InterviewNudge({ prompt, onBegin, onStay, onLater }: {
  prompt: Prompt;
  onBegin: () => void;
  onStay: () => void;
  onLater: () => void;
}) {
  // Nothing is read aloud here, so the panel may appear straight away.
  useEffect(() => {
    void invoke("panel_ready").catch(() => {});
    void invoke("resize_panel", { height: 240 }).catch(() => {});
  }, [prompt.id]);
  const total = prompt.seq?.total ?? 1;
  return (
    <div className="prompt-panel" data-flow={prompt.flow ?? "ema"} data-tauri-drag-region>
      <div className="prompt-panel__chrome" data-tauri-drag-region>
        <span className="prompt-panel__wordmark" data-tauri-drag-region>{prompt.agent ?? "cenno"}</span>
      </div>
      <div className="nudge" data-tauri-drag-region>
        <h1>{prompt.seq?.title ?? "Do you have a moment?"}</h1>
        <p>{total === 1 ? "One question" : `${total} questions`}, full screen. Esc brings you back here.</p>
        <div className="nudge__row">
          <button type="button" className="nudge__begin" onClick={onBegin}>Begin</button>
          <button type="button" onClick={onStay}>Answer here</button>
          <button type="button" onClick={onLater}>Later</button>
        </div>
      </div>
    </div>
  );
}
