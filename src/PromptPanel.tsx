/**
 * PromptPanel — single rendering engine: every prompt flows through the A2UI
 * renderer with the cenno catalog. Simple prompts are desugared to the v0.9
 * envelope; prompts carrying a native `a2ui` payload (vetted by the Rust
 * boundary guard) feed it to the processor as-is, skipping desugar.
 * External contract unchanged: {prompt, onAnswer}.
 *
 * Rich-path safety net: the Rust guard validates envelope SHAPE only, so a
 * guard-passing payload can still fail to build (unknown component type,
 * no surface, no "root" component — the React renderer mounts component id
 * "root") or throw mid-render. Either way the panel falls back to rendering
 * desugar(prompt) — title/body always exist, the user can still answer, and
 * the agent gets a real answer instead of a parked prompt burning timeout_s.
 * Build failures are caught in the memo; render failures by an error
 * boundary around <A2uiSurface>.
 *
 * Surface lifecycle: the processor (and its surface) is built per prompt.id
 * and the renderer subtree is keyed on it, so a second prompt fully rebuilds
 * the surface instead of patching stale components/data.
 *
 * Action contract (see src/a2ui/desugar.ts header): action names starting
 * with "submit" complete the prompt; context carries {value, via}. The
 * /choice binding resolves to a 1-element array (unwrapped here), /scale to a
 * number (stringified here). Empty answers stay allowed (ack/skip).
 */
import {
  Component,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { invoke } from "@tauri-apps/api/core";
import { MessageProcessor } from "@a2ui/web_core/v0_9";
import { injectBasicCatalogStyles } from "@a2ui/web_core/v0_9/basic_catalog";
import { A2uiSurface } from "@a2ui/react/v0_9";
import { cennoCatalog } from "./a2ui/catalog";
import { desugar, SURFACE_ID } from "./a2ui/desugar";
import { clearImageCache } from "./a2ui/image";
import { getAgentColors, getBoard, getWidgets } from "./userConfig";
import { PanelBoard, panelBoardFits } from "./flipdot/PanelBoard";
import { observePanelContent } from "./panelResize";
import { AgentMark } from "./agentLogos";
import { resolvePanelColor, type Flow } from "./panelColor";
import { AudioPlayer } from "./audio/AudioPlayer";

// Once at module level. Guarded: jsdom (vitest) has no adoptedStyleSheets,
// and the helper assumes it exists.
if (typeof document !== "undefined" && document.adoptedStyleSheets) {
  injectBasicCatalogStyles();
}

export interface Prompt {
  id: string;
  title: string;
  body_md: string;
  input: {
    kind: string;
    /** `kind: "secret"` only — storage name / handle for the credential. */
    secret_name?: string;
    /** `kind: "secret"` only — built-in format id driving live validation. */
    secret_format?: string;
    /** `kind: "secret"` only — label above the obscured field. */
    secret_label?: string;
  };
  choices?: string[];
  flow?: Flow;
  progress?: { step: number; total: number };
  /** Queue priority (low|normal|high); sound-out gates voice-out on it. */
  urgency?: string;
  /** Optional short spoken summary for sound-out (spoken instead of the body). */
  say?: string;
  /** Open silently (voice-mute default); the chrome offers unmute instead. */
  muted?: boolean;
  /** Asking agent's MCP clientInfo name (server-set); shown in the header. */
  agent?: string;
  source_session?: { provider: "codex" | "chatgpt" | "claude_desktop" };
  /**
   * Native A2UI v0.9 message array (the desugar envelope shape). When
   * present it REPLACES desugaring: the payload is fed to the processor
   * as-is. Shape is vetted by the Rust boundary guard
   * (src-tauri/src/a2ui_guard.rs) before it ever reaches the webview; if it
   * still fails to build/render, the panel falls back to desugar(prompt).
   */
  a2ui?: unknown;
  /**
   * Set only for prompts emitted by an `ask_sequence` run. When present with
   * `last === false`, answering this prompt keeps the panel up (no hide, no
   * "noted." linger) so the next step's event can swap in without a flash;
   * `last === true` (or absent) hides as usual. See handleAnswer in App.tsx.
   */
  seq?: {
    index: number;
    total: number;
    last: boolean;
    /** Identifies the ask_sequence call this question belongs to. */
    run: string;
    /** Name of the run, chosen by the agent. */
    title?: string;
    /** The agent suggests the full-screen board and the user hasn't chosen yet. */
    full_screen?: boolean;
    /** The user is on a call or in a full-screen app (first question only). */
    busy?: boolean;
  };
  /**
   * Validated `data:audio/…;base64,…` URI for the panel to play (server-set by
   * the MCP layer — the frontend never resolves paths or decodes base64 from
   * the agent's raw `audio` field). Absent when the request carried no audio.
   */
  audio_uri?: string;
  /**
   * Present only when the agent supplied audio that was refused as oversized.
   * The panel says so and offers to reveal the file instead of playing it.
   */
  audio_oversize?: {
    bytes: number;
    max: number;
    source_path?: string | null;
  };
}

export type Via = "text" | "choice" | "voice_text" | "secret";

/** The component id the React renderer mounts (@a2ui/react A2uiSurface). */
const ROOT_COMPONENT_ID = "root";

/**
 * Catches render-time throws from a native a2ui surface and renders the
 * desugared fallback instead of a blank panel. Keyed on prompt.id by the
 * caller so the error state resets for each new prompt.
 */
class SurfaceErrorBoundary extends Component<
  { fallback: ReactNode; children: ReactNode },
  { failed: boolean }
> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: unknown) {
    console.error(
      "cenno: a2ui surface threw while rendering; falling back to the desugared prompt:",
      error,
    );
  }

  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

const SOURCE_PROVIDER_LABEL = {
  codex: "Codex",
  chatgpt: "ChatGPT",
  claude_desktop: "Claude Desktop",
} as const;

/**
 * Opens the conversation that asked this prompt. A failure is reported up to
 * the panel, which shows it as a caption: a reason confined to a tooltip is
 * only readable by hovering, which a glance-and-answer panel never invites.
 */
function SourceSessionButton({ id, provider, failed, onResult }: {
  id: string;
  provider: NonNullable<Prompt["source_session"]>["provider"];
  failed: boolean;
  onResult: (error: string | null) => void;
}) {
  const label = SOURCE_PROVIDER_LABEL[provider];
  const name = failed
    ? `Try opening the original session in ${label} again`
    : `Open original session in ${label}`;
  return <button
    type="button"
    // Shares the chrome-button look; __source only fixes its placement
    // (see App.css: one auto margin per header row).
    className="prompt-panel__mute prompt-panel__source"
    title={name}
    aria-label={name}
    onClick={async () => {
      onResult(null);
      try { await invoke("open_source_session", { id }); }
      catch {
        onResult(`Couldn’t open the session in ${label}. Check that ${label} is installed and signed in, then try again.`);
      }
    }}
  >
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor"
      strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M7 4H4v8h8V9M9 3h4v4M7 9l6-6" />
    </svg>
  </button>;
}

export default function PromptPanel({
  prompt,
  onAnswer,
  onDismiss,
  onStopReading,
  onReadAloud,
  onAudioPlayingChange,
  onFullScreen,
  embedded = false,
  secretError = null,
}: {
  prompt: Prompt;
  onAnswer: (id: string, answer: string, via: Via) => void;
  /**
   * The ✕ chrome dismisses the prompt: App invokes dismiss_prompt(id), which
   * ends the parked ask() as a no-answer (TimedOut) — the same wire contract
   * the agent already handles on timeout. Optional so existing callers/tests
   * that only answer keep working.
   */
  onDismiss?: (id: string) => void;
  /**
   * Present only while sound-out is reading this prompt aloud. Renders a mute
   * control in the chrome that stops the speech without dismissing the prompt
   * (the user can still read and answer). Absent → no control shown.
   */
  onStopReading?: () => void;
  /**
   * Present when the prompt opened muted and is not currently speaking.
   * Renders a speaker-on control that reads the prompt aloud now (unmute).
   */
  onReadAloud?: () => void;
  /**
   * Report real audio playback transitions so App can tell Rust to suspend or
   * resume this prompt's countdown. Absent → audio still plays, the countdown
   * just keeps running.
   */
  onAudioPlayingChange?: (playing: boolean) => void;
  /** Continue this run on the full-screen board. Present for sequences only. */
  onFullScreen?: () => void;
  /** Rendered inside another window: never resizes the window to its content. */
  embedded?: boolean;
  /**
   * Failed credential store (e.g. sops unavailable, bad name). Shown inside the
   * panel because a failed secret save keeps the panel up for a retry — the
   * error must not be confined to the console.
   */
  secretError?: string | null;
}) {
  // Why "open original session" failed, if it did. Cleared on the next try;
  // the panel is keyed on prompt.id, so it never leaks into another prompt.
  const [sourceError, setSourceError] = useState<string | null>(null);
  // Refs keep the action handler (created once per prompt.id) pointed at the
  // latest props without rebuilding the processor on every render.
  const onAnswerRef = useRef(onAnswer);
  onAnswerRef.current = onAnswer;
  const promptIdRef = useRef(prompt.id);
  promptIdRef.current = prompt.id;
  // Latest prompt for the action handler: whether a "secret" via is honored
  // depends on the server-declared kind, read at dispatch time.
  const promptRef = useRef(prompt);
  promptRef.current = prompt;

  // Question set on a mechanical board above the answer controls (opt-in). Only for
  // plain prompts: a rich layout owns its own title.
  const [boardFailed, setBoardFailed] = useState(false);
  const board = getBoard();
  const onBoard =
    board.panel && board.style !== "plain" && !embedded && !boardFailed && prompt.a2ui == null && panelBoardFits(prompt.title, board.style);

  const { surface, fallback } = useMemo(
    () => {
      const build = (messages: unknown) => {
        const processor = new MessageProcessor([cennoCatalog], (action) => {
          // Only "submit*" actions complete the prompt (desugar contract; rich
          // a2ui payloads use the same action contract).
          if (!action.name.startsWith("submit")) return;
          // Harden against payload-authored contexts: via defaults to "text"
          // unless it is one of the literals cenno defines; value is coerced
          // via String() with null/undefined → "" (ack).
          const ctx = action.context as
            | { value?: unknown; via?: unknown }
            | null
            | undefined;
          const via: Via =
            ctx?.via === "choice" || ctx?.via === "voice_text"
              ? ctx.via
              : // "secret" is honored ONLY for a prompt the server actually
                // declared secret: otherwise a rich payload could route an
                // ordinary answer down the credential path.
                ctx?.via === "secret" && promptRef.current.input?.kind === "secret"
                ? "secret"
                : "text";
          // A binding that resolves to an array is either a single choice
          // (ChoicePicker/Scale always bind arrays) or a real multi-selection.
          // Unwrap the 1-element case so the answer stays a plain token; JOIN
          // the multi-element case. Taking only `[0]` here silently discarded
          // every selection but the first — a multi-select panel answered "v1"
          // whether the user picked one option or three.
          const raw = Array.isArray(ctx?.value)
            ? ctx.value.length === 1
              ? ctx.value[0]
              : ctx.value.map((v) => (v == null ? "" : String(v))).join(",")
            : ctx?.value;
          // /scale arrives as a number; stringify. null/undefined → "" (ack).
          const answer = raw == null ? "" : String(raw);
          onAnswerRef.current(promptIdRef.current, answer, via);
        });
        processor.processMessages(
          messages as Parameters<typeof processor.processMessages>[0],
        );
        // Desugar always targets SURFACE_ID; native payloads may pick their
        // own surfaceId, so fall back to the first created surface.
        const created =
          processor.model.surfacesMap.get(SURFACE_ID) ??
          processor.model.surfacesMap.values().next().value;
        if (!created) throw new Error("payload created no surface");
        // The renderer mounts component id "root"; without it the surface
        // renders blank — treat that as a build failure so we fall back.
        if (!created.componentsModel.get(ROOT_COMPONENT_ID)) {
          throw new Error(
            `payload has no "${ROOT_COMPONENT_ID}" component to mount`,
          );
        }
        return created;
      };

      const desugared = () => build(desugar(prompt, getWidgets(), { title: !onBoard }));
      if (prompt.a2ui == null) {
        return { surface: desugared(), fallback: null };
      }
      try {
        // Eagerly build the desugared fallback too: the error boundary needs
        // it ready if the rich surface throws mid-render.
        return { surface: build(prompt.a2ui), fallback: desugared() };
      } catch (e) {
        console.error(
          "cenno: a2ui payload failed to build; falling back to the desugared prompt:",
          e,
        );
        return { surface: desugared(), fallback: null };
      }
    },
    // Keyed by prompt.id: a replacing prompt rebuilds processor + surface.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [prompt.id, onBoard],
  );

  // Resolved image reads are memoised across tiles (src/a2ui/image.ts), so a
  // prompt swap must drop them: a stale tile (or a stale failure) must never
  // survive into the next prompt. Done during render, not in an effect — a
  // child's effect runs BEFORE the parent's, so an effect here would let the
  // new prompt's images resolve against the old prompt's cache first.
  const imagePromptRef = useRef<string | null>(null);
  if (imagePromptRef.current !== prompt.id) {
    imagePromptRef.current = prompt.id;
    clearImageCache();
  }

  // Content-driven window height: after this prompt's surface mounts (and
  // whenever its content box changes — e.g. the error boundary swapping in
  // the fallback), measure the natural content height and ask Rust to fit
  // the window to it (resize_panel, clamped to [240, 560]). Keyed on
  // prompt.id like the surface memo: each prompt gets a fresh fit.
  const rootRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const root = rootRef.current;
    const content = contentRef.current;
    if (!root || !content || embedded) return;
    return observePanelContent(content, root);
  }, [prompt.id, embedded]);

  // Surface color: explicit per-agent override → agent's flow → per-agent
  // default → question blue (see src/panelColor.ts). The flow value also
  // drives layout/semantics (mood choice words, EMA dots), so it is always
  // set; only the hue comes from the agent when there is no flow.
  const panelColor = useMemo(
    () =>
      resolvePanelColor({
        agent: prompt.agent,
        flow: prompt.flow,
        overrides: getAgentColors(),
      }),
    // Keyed by prompt.id like the surface memo: config is launch-scoped.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [prompt.id],
  );
  const panelStyle: CSSProperties | undefined = panelColor.surface
    ? ({ ["--cenno-surface" as string]: panelColor.surface } as CSSProperties)
    : undefined;

  // The panel root owns the surface color (catalog components stay
  // transparent); data-flow switches the semantic theme.
  //
  // Dragging: data-tauri-drag-region only works on the EXACT element under
  // the cursor (Tauri 2 checks the mousedown target, no bubbling), so the
  // attribute on the root covers padding/empty areas while chips, inputs and
  // links stay clickable. Title/body text are attribute-less children, so an
  // invisible top strip (over padding + the title's first line — nothing
  // interactive lives up there) guarantees an always-grabbable handle.
  // Requires core:window:allow-start-dragging (capabilities/default.json).
  return (
    <div
      ref={rootRef}
      className="prompt-panel"
      data-flow={panelColor.flow}
      data-agent-color={panelColor.fromAgent ? "true" : undefined}
      style={panelStyle}
      data-tauri-drag-region
    >      <div className="prompt-panel__drag-strip" data-tauri-drag-region aria-hidden="true" />
      {/* Chrome layer — OUTSIDE the A2UI surface so simple and rich payloads
          both get the wordmark + dismiss ✕. Absolutely positioned across the
          top (App.css). The row and the caller name ARE drag regions (Tauri
          matches the exact mousedown target, so each needs the attribute);
          the buttons are not, so with acceptFirstMouse a single click on ✕
          both keys the panel and dismisses. z-index above the drag strip. */}
      <div className="prompt-panel__chrome" data-tauri-drag-region>
        <span
          className="prompt-panel__wordmark"
          data-tauri-drag-region
          title={prompt.agent ? `Asked by ${prompt.agent}` : undefined}
        >
          <AgentMark agent={prompt.agent} />
          {prompt.agent ?? "cenno"}
        </span>
        {prompt.source_session && (
          <SourceSessionButton
            key={prompt.id}
            id={prompt.id}
            provider={prompt.source_session.provider}
            failed={sourceError !== null}
            onResult={setSourceError}
          />
        )}
        {onReadAloud && !onStopReading && (
          <button
            type="button"
            className="prompt-panel__mute"
            aria-label="Read aloud"
            title="Read aloud"
            onClick={onReadAloud}
          >
            {/* Speaker-on glyph — mirrors the mute control's styling. */}
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <path
                d="M4 9v6h4l5 4V5L8 9H4z"
                fill="currentColor"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinejoin="round"
              />
              <path
                d="M16.5 8.5a5 5 0 010 7M19 6a8.5 8.5 0 010 12"
                stroke="currentColor"
                strokeWidth="1.7"
                strokeLinecap="round"
              />
            </svg>
          </button>
        )}
        {onStopReading && (
          <button
            type="button"
            className="prompt-panel__mute"
            aria-label="Stop reading aloud"
            title="Stop reading aloud"
            onClick={onStopReading}
          >
            {/* Monochrome speaker-off glyph; inherits chrome color like the ✕. */}
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <path
                d="M4 9v6h4l5 4V5L8 9H4z"
                fill="currentColor"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinejoin="round"
              />
              <path d="M17 9l5 5M22 9l-5 5" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
            </svg>
          </button>
        )}
        {onFullScreen && (
          <button
            type="button"
            className="prompt-panel__mute"
            aria-label="Full screen"
            title="Full screen"
            onClick={onFullScreen}
          >
            <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor"
              strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M9.5 2.5h4v4M13.5 2.5l-4.5 4.5M6.5 13.5h-4v-4M2.5 13.5L7 9" />
            </svg>
          </button>
        )}
        {/* The full-screen window has its own way out, which only leaves. */}
        {!embedded && (
          <button
            type="button"
            className="prompt-panel__dismiss"
            aria-label="Dismiss"
            onClick={() => onDismiss?.(prompt.id)}
          >
            ✕
          </button>
        )}
      </div>
      {/* Measurement wrapper (flex:none → always its natural height); the
          root itself is 100vh so its scrollHeight can't size DOWN.
          Deliberately NOT a drag region: with acceptFirstMouse the very
          first click lands here, and a draggable wrapper would turn a tap
          on body text into a window drag. Root + top strip cover dragging. */}
      <div ref={contentRef} className="prompt-panel__content">
        {onBoard && (
          <PanelBoard title={prompt.title} style={board.style} scheme={board.scheme} volume={board.sound === "everywhere" && !prompt.muted ? board.volume : 0}
            onUnavailable={() => setBoardFailed(true)} />
        )}
        {/* Audio sits above the body, below the title — the clip is part of the
            question, so it must not be buried under the answer controls. The
            component renders nothing when the prompt carries no audio. */}
        <AudioPlayer
          dataUri={prompt.audio_uri}
          oversize={prompt.audio_oversize}
          autoplay={!prompt.muted}
          onPlayingChange={onAudioPlayingChange}
        />
        <SurfaceErrorBoundary
          key={prompt.id}
          fallback={fallback ? <A2uiSurface surface={fallback} /> : null}
        >
          <A2uiSurface surface={surface} />
        </SurfaceErrorBoundary>
        {secretError && (
          <p className="prompt-panel__secret-error" role="alert">
            {secretError}
          </p>
        )}
        {sourceError && (
          <p className="prompt-panel__secret-error" role="alert">
            {sourceError}
          </p>
        )}
      </div>
    </div>
  );
}
