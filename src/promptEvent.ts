/**
 * The prompt event as Rust sends it, and its mapping to the panel's Prompt.
 * Shared by the panel window and the full-screen interview window.
 */
import type { Prompt } from "./PromptPanel";
import { getDefaults } from "./userConfig";

// The Rust side emits the whole AskRequest as `request` (see PromptEvent in
// src-tauri/src/lib.rs); we pick out the fields the panel renders.
export interface PromptEvent {
  id: string;
  request: {
    title: string;
    body_md: string;
    input: {
      kind: string;
      secret_name?: string;
      secret_format?: string;
      secret_label?: string;
    };
    choices?: string[];
    flow?: Prompt["flow"];
    progress?: { step: number; total: number };
    // Queue priority (low|normal|high). Reused by sound-out to gate voice-out.
    urgency?: string;
    // Optional short spoken summary for sound-out (spoken instead of the body).
    say?: string;
    // Voice-mute: open the panel silently; user can unmute in the chrome.
    muted?: boolean;
    // MCP clientInfo name of the asking agent (set server-side), for the header.
    agent?: string;
    source_session?: Prompt["source_session"];
    // Native A2UI payload (already vetted by src-tauri/src/a2ui_guard.rs).
    a2ui?: unknown;
    // Server-set: validated audio, already a ready-to-decode data URI.
    audio_uri?: string;
    // Server-set: the agent's audio was refused as oversized.
    audio_oversize?: {
      bytes: number;
      max: number;
      source_path?: string | null;
    };
  };
  // Seconds until the Rust side times this prompt out. Full timeout_s on a
  // live event; partially elapsed on a prompt replayed via pending_prompts.
  remaining_s: number;
  // Set only for prompts emitted by an `ask_sequence` run (sibling to id/
  // request/remaining_s on the Rust PromptEvent). Tells the panel to swap
  // content instead of hiding between steps; absent for plain ask_user.
  seq?: Prompt["seq"];
}

const FLOWS = ["mood", "question", "ema", "reminder", "ambient"] as const;

export function toPrompt({ id, request, seq }: PromptEvent): Prompt {
  // Fall back to the configured default flow (~/.cenno) when the agent omits
  // one; ignore an invalid configured value.
  const fallbackFlow = getDefaults()?.flow;
  const flow =
    request.flow ??
    (FLOWS.includes(fallbackFlow as (typeof FLOWS)[number])
      ? (fallbackFlow as Prompt["flow"])
      : undefined);
  return {
    id,
    title: request.title,
    body_md: request.body_md,
    input: request.input,
    choices: request.choices,
    flow,
    progress: request.progress,
    urgency: request.urgency,
    say: request.say,
    muted: request.muted,
    agent: request.agent,
    source_session: request.source_session,
    a2ui: request.a2ui,
    audio_uri: request.audio_uri,
    audio_oversize: request.audio_oversize,
    seq,
  };
}
