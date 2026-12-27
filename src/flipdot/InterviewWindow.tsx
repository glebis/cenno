/**
 * InterviewWindow — an ask_sequence run on a full-screen flip-dot or
 * split-flap board.
 *
 * Lives in its own window (label `interview`), opened by the user from the
 * small panel, never by an agent. Rust owns the run: it sends each question as
 * an `interview-prompt` event and keeps other agents' prompts waiting until
 * this window closes (src-tauri/src/interview.rs).
 *
 * The board is a picture; invisible real controls lie exactly over the printed
 * ones. Questions the board can't show whole (rich layouts, secrets, scripts
 * without a dot font, very long text) use the ordinary panel in the middle of
 * a dark board, so a run never gets stuck.
 */
import { type CSSProperties, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import PromptPanel, { type Prompt, type Via } from "../PromptPanel";
import { toPrompt, type PromptEvent } from "../promptEvent";
import { nextNotedWord } from "../notedWords";
import { resolvePanelColor } from "../panelColor";
import { getAgentColors, getBoard } from "../userConfig";
import { useVoiceDictation } from "../voice";
import { stashHandover } from "./handover";
import { Bitmap, type WriteMode } from "./board";
import { isArrow, moveFocus } from "./arrows";
import { EnlargedPanel } from "./EnlargedPanel";
import { fitBoard, FlipBoard, prefersReducedMotion } from "./FlipBoard";
import { schemeStyle } from "./schemes";
import { LINE_MS, TURN_MS } from "./motion";
import { boardKind, composeQuestion, composeWord, IDLE, placed, startsWriting, type ScreenState } from "./screen";
import { composeFlaps, flapWord } from "../splitflap/compose";
import { RUN_MS } from "../splitflap/flaps";
import { fitFlaps, SplitFlapBoard } from "../splitflap/SplitFlapBoard";
import "./flipdot.css";

/** Smallest disc field that holds a two-line question with its answers. The
 *  grain is fixed per display, so between questions only the discs move. */
const MIN_COLS = 184;
const MIN_ROWS = 108;
/** The same for split-flap letters. */
const MIN_LETTERS = 34;
const MIN_LINES = 12;
/** Kept free above and below the words, CSS px: the strips appear there, and a
 *  camera notch may cover part of the top. */
const TOP = 46;
const BOTTOM = 46;

/** Let the pressed answer be seen before the next question. */
const PRESS_MS = 320;
/** How long the closing word stands, and how long the board takes to clear. */
const WORD_MS = 2300;
const CLEAR_MS = 1300;

/** A question on this board doesn't expire while someone is there. */
const KEEPALIVE_S = 120;
const HEARTBEAT_MS = 30_000;
/** With no input for this long, stop holding the question open. */
const AWAY_MS = 20 * 60_000;

const call = (command: string, args?: Record<string, unknown>) =>
  invoke(command, args).catch((e) => console.error(`${command} failed:`, e));

/** Pressing a button in a strip must not take the keyboard from the answer. */
const keepFocus = (e: { preventDefault: () => void }) => e.preventDefault();

function useViewport() {
  const [size, set] = useState({ w: window.innerWidth, h: window.innerHeight });
  useEffect(() => {
    const on = () => set({ w: window.innerWidth, h: window.innerHeight });
    window.addEventListener("resize", on);
    return () => window.removeEventListener("resize", on);
  }, []);
  return size;
}

export default function InterviewWindow() {
  const view = useViewport();
  const config = getBoard();
  const [prompt, setPrompt] = useState<Prompt | null>(null);
  const [ui, setUi] = useState<ScreenState>(IDLE);
  const [ending, setEnding] = useState<string | null>(null);
  const [plain, setPlain] = useState(config.style === "plain");
  const [sound, setSound] = useState(config.sound !== "off");
  const [problem, setProblem] = useState<string | null>(null);
  const [mode, setMode] = useState<WriteMode>("lines");
  const lastInput = useRef(Date.now());
  const busy = useRef(false);
  /** When the current question started being written. */
  const askedAt = useRef(0);
  const field = useRef<HTMLTextAreaElement>(null);
  /** Everything that can be answered or pressed, without the strips. */
  const area = useRef<HTMLDivElement>(null);
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  const after = (ms: number, f: () => void) => {
    timers.current.push(setTimeout(f, prefersReducedMotion() ? Math.min(ms, 900) : ms));
  };
  useEffect(() => () => timers.current.forEach(clearTimeout), []);

  const install = useCallback((event: PromptEvent) => {
    const next = toPrompt(event);
    busy.current = false;
    askedAt.current = performance.now();
    setProblem(null);
    setMode("lines");
    setUi({ ...IDLE, writing: startsWriting(next) });
    setPrompt(next);
  }, []);

  useEffect(() => {
    let gone = false;
    const subscriptions = [
      listen<PromptEvent>("interview-prompt", (e) => install(e.payload)),
      // An agent withdrew questions. Ours only if nothing is open here shortly
      // after; the pause lets Rust move on to the next question first.
      listen("dismiss-panel", () => {
        after(400, () => {
          void invoke<PromptEvent | null>("interview_current").then((open) => {
            if (!gone && !open) void call("interview_close");
          });
        });
      }),
    ];
    // The first question was asked before this window existed.
    void Promise.all(subscriptions).then(async () => {
      const current = await invoke<PromptEvent | null>("interview_current").catch(() => null);
      if (gone) return;
      if (current) install(current);
      else void call("interview_close");
    });
    return () => {
      gone = true;
      subscriptions.forEach((s) => void s.then((off) => off()));
    };
  }, [install]);

  // Show the window only once there is something on it.
  const shown = prompt !== null;
  useEffect(() => {
    if (shown) void call("interview_ready");
  }, [shown]);

  useEffect(() => {
    const note = () => (lastInput.current = Date.now());
    const names = ["pointermove", "keydown", "pointerdown"] as const;
    names.forEach((n) => window.addEventListener(n, note));
    return () => names.forEach((n) => window.removeEventListener(n, note));
  }, []);

  const id = prompt?.id;
  useEffect(() => {
    if (!id || ending) return;
    void call("mark_shown", { id });
    void call("keepalive", { id, secs: KEEPALIVE_S });
    const beat = setInterval(() => {
      const away = Date.now() - lastInput.current;
      if (away < AWAY_MS) void call("keepalive", { id, secs: KEEPALIVE_S });
      else if (away > AWAY_MS + KEEPALIVE_S * 1000) void call("interview_close");
    }, HEARTBEAT_MS);
    return () => clearInterval(beat);
  }, [id, ending]);

  const finish = useCallback((word: string) => {
    setMode("sweep");
    setEnding(word);
    after(WORD_MS, () => {
      setMode("sweep");
      setEnding("");
      after(CLEAR_MS, () => void call("interview_close"));
    });
  }, []);

  const deliver = useCallback(
    async (answer: string, via: Via) => {
      if (!prompt) return;
      try {
        if (via === "secret" || prompt.input?.kind === "secret") {
          if (!answer) return void (busy.current = false);
          await invoke("store_secret", { id: prompt.id, value: answer });
        } else {
          const live = await invoke<boolean>("answer_prompt", { id: prompt.id, answer, via, muted: prompt.muted ?? false });
          if (!live) return finish("This question has expired");
        }
      } catch (e) {
        busy.current = false;
        setUi((s) => ({ ...s, pressed: null }));
        setProblem(`Your answer wasn’t saved. ${e instanceof Error ? e.message : String(e)}`);
        return;
      }
      // Otherwise the next question is already on its way from Rust.
      if (!prompt.seq || prompt.seq.last) finish(nextNotedWord());
    },
    [prompt, finish],
  );

  /** Back to the small panel; the question stays open there. */
  const leave = useCallback(() => {
    if (prompt && ui.draft) stashHandover(prompt, ui.draft);
    void call("interview_close");
  }, [prompt, ui.draft]);

  const boardH = Math.max(120, view.h - TOP - BOTTOM);
  const discs = config.style === "flip-dot";
  const layout = useMemo(() => {
    const dpr = window.devicePixelRatio || 1;
    const landscape = view.w >= view.h;
    const fit = (minCols: number, minRows: number, tall: number) =>
      landscape ? Math.max(minCols, Math.ceil((minRows * tall * view.w) / boardH)) : Math.round(minCols * 0.62);
    const cells = discs
      ? { ...fitBoard(view.w, view.h, fit(MIN_COLS, MIN_ROWS, 1), dpr), pitchY: undefined }
      : fitFlaps(view.w, view.h, fit(MIN_LETTERS, MIN_LINES, 1.5), dpr);
    // The board fills the screen; only the rows between the strips are used.
    const cellH = cells.pitchY ?? cells.pitch;
    const above = Math.max(0, Math.ceil((TOP - cells.originY) / cellH - 0.1));
    const used = Math.max(1, Math.floor((view.h - BOTTOM - cells.originY) / cellH + 0.1) - above);
    return { ...cells, above, used };
  }, [view.w, view.h, boardH, discs]);

  const { screen, dots, page } = useMemo(() => {
    const { cols, rows, above, used } = layout;
    const live = prompt && ending === null ? prompt : null;
    if (discs) {
      const small = live ? composeQuestion(live, ui, cols, used) : null;
      const screen = small && placed(small, small.picture.within(rows, above), above, rows);
      const dots = ending ? composeWord(ending, cols, rows) : (screen?.picture ?? new Bitmap(cols, rows));
      return { screen, dots, page: null };
    }
    const small = live ? composeFlaps(live, ui, cols, used) : null;
    const screen = small && placed(small, small.picture.within(rows, above), above, rows);
    return { screen, dots: null, page: screen?.picture ?? flapWord(ending ?? "", cols, rows) };
  }, [prompt, ui, ending, layout, discs]);

  /**
   * Whether a control is on the board yet. Until it has turned, the
   * previous question's answers still stand there, and a quick second click
   * meant for them would answer this one.
   */
  const written = (zone: string) => {
    const z = screen?.zones.find((o) => o.id === zone);
    if (!z || !screen || prefersReducedMotion()) return true;
    const at = screen.rowDelay[z.y] + (discs ? ((z.x + z.w) / layout.cols) * LINE_MS + TURN_MS : RUN_MS);
    return performance.now() - askedAt.current >= at;
  };

  const press = useCallback(
    (zone: string, value: string | undefined) => {
      if (busy.current || !prompt) return;
      if (!(zone === "send" && ui.draft.trim()) && !written(zone)) return;
      setMode("direct");
      if (zone === "write" || zone === "back") {
        setUi((s) => ({ ...s, writing: zone === "write", active: null }));
        return;
      }
      busy.current = true;
      setProblem(null);
      setUi((s) => ({ ...s, pressed: zone, active: null }));
      const kind = prompt.input?.kind;
      const typed = zone === "send";
      const via: Via = !typed ? "choice" : kind === undefined || kind === "text" ? "text" : "voice_text";
      const answer = typed ? ui.draft.trim() : (value ?? "");
      after(PRESS_MS, () => void deliver(answer, via));
    },
    // `written` reads only `screen`, `layout` and `discs`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [prompt, ui.draft, deliver, screen, layout, discs],
  );

  const writing = ui.writing && screen !== null && ending === null && !plain;
  useLayoutEffect(() => {
    if (writing) field.current?.focus();
  }, [writing, id]);

  // Answered on the iPhone, iPad or Watch. Rust has settled the question and
  // sends the next one, if there is one.
  useEffect(() => {
    const off = listen<string>("prompt-resolved", (e) => {
      if (!prompt || e.payload !== prompt.id || busy.current || ending !== null) return;
      busy.current = true;
      if (!prompt.seq || prompt.seq.last) finish(nextNotedWord());
    });
    return () => void off.then((stop) => stop());
  }, [prompt, ending, finish]);

  const voice = useVoiceDictation({
    enabled: writing,
    getBase: () => ui.draft,
    onText: (draft) => {
      setMode("direct");
      setUi((s) => ({ ...s, draft, selection: undefined }));
    },
  });

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        leave();
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey || e.isComposing) return;
      if (isArrow(e.key)) {
        const on = e.target instanceof HTMLElement ? e.target : document.body;
        const up = e.key === "ArrowUp";
        if (on instanceof HTMLTextAreaElement || (on instanceof HTMLInputElement && /^(text|password)$/.test(on.type))) {
          if (!up && e.key !== "ArrowDown") return;
          const [from, to, back] = [on.selectionStart ?? 0, on.selectionEnd ?? 0, on.selectionDirection === "backward"];
          if (on === field.current && screen?.acrossLines) {
            // The field doesn't know where the board breaks its lines.
            const next = screen.acrossLines(back ? from : to, up ? -1 : 1);
            if (next !== null) {
              e.preventDefault();
              const anchor = e.shiftKey ? (back ? to : from) : next;
              on.setSelectionRange(Math.min(anchor, next), Math.max(anchor, next), next < anchor ? "backward" : "forward");
              return;
            }
          } else if (up ? from > 0 : to < on.value.length) return;
          // Only past the last line does Down leave the text for the buttons.
          if (up || e.shiftKey || from !== to) return;
        } else if (e.shiftKey || on.closest("header, footer, select, input, [role=slider], [role=radiogroup]")) return;
        if (area.current && moveFocus(e.key, area.current)) e.preventDefault();
        return;
      }
      if (!screen || writing || plain) return;
      const zone = /^[1-9]$/.test(e.key) ? screen.zones.find((z) => z.id === (prompt?.input?.kind === "scale" ? `v${e.key}` : `v${Number(e.key) - 1}`)) : undefined;
      if (zone) press(zone.id, zone.value);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [screen, writing, plain, prompt, press, leave]);

  /** Follow the cursor and selection of the real field. */
  const follow = (el: HTMLTextAreaElement) => {
    const selection = { from: el.selectionStart, to: el.selectionEnd, backward: el.selectionDirection === "backward" };
    setMode("direct");
    setUi((s) =>
      s.selection?.from === selection.from && s.selection.to === selection.to && s.selection.backward === selection.backward
        ? s
        : { ...s, selection });
  };

  const hover = (active: string | null) => {
    if (busy.current) return;
    setMode("direct");
    setUi((s) => (s.active === active ? s : { ...s, active }));
  };

  const fallback = prompt !== null && ending === null && (plain || screen === null);
  const steps = prompt?.progress;
  const cellH = layout.pitchY ?? layout.pitch;
  // Only new questions are heard; typing and moving about stay silent.
  const volume = sound && mode !== "direct" ? config.volume : 0;
  const caret = screen?.caret;
  const hint =
    ending !== null || !screen || plain
      ? null
      : writing
        ? "Return for the next question, Shift and Return for a new line"
        : prompt && boardKind(prompt) === "scale"
          ? "Press 1 to 7"
          : screen.zones.length === 3
            ? "Press 1 or 2"
            : `Press 1 to ${Math.min(9, screen.zones.length - 1)}`;

  // Without a board, the whole screen takes the colour the panel would have.
  const surface =
    config.style === "plain"
      ? resolvePanelColor({ agent: prompt?.agent, flow: prompt?.flow, overrides: getAgentColors() })
      : null;

  return (
    <main
      className={surface ? "interview interview--panel" : "interview"}
      data-flow={surface?.flow}
      data-agent-color={surface?.fromAgent ? "true" : undefined}
      style={!surface ? schemeStyle(config.scheme) : surface.surface ? ({ "--cenno-surface": surface.surface } as CSSProperties) : undefined}
    >
      <header className="interview__strip" style={{ height: TOP }} onMouseDown={keepFocus}>
        <span className="interview__name">{prompt?.seq?.title ?? prompt?.agent ?? "cenno"}</span>
        <span>{steps && ending === null ? `Question ${steps.step} of ${steps.total}` : ""}</span>
        <span className="interview__tools">
          {!plain && (
            <button type="button" aria-pressed={sound} onClick={() => setSound(!sound)}>
              {sound ? "Sound on" : "Sound off"}
            </button>
          )}
          <button type="button" onClick={leave}>
            Small panel <kbd>esc</kbd>
          </button>
        </span>
      </header>

      <div
        ref={area}
        className="interview__board"
        // A click beside the text must not take the keyboard from it.
        onMouseDown={(e) => {
          if (writing && e.target !== field.current) e.preventDefault();
        }}
      >
        {!plain && page && layout.pitchY !== undefined && (
          <SplitFlapBoard
            width={view.w}
            height={view.h}
            layout={layout}
            picture={page}
            scheme={config.scheme}
            mode={mode}
            rowDelay={screen?.rowDelay}
            volume={volume}
            onUnavailable={() => setPlain(true)}
          />
        )}
        {!plain && dots && (
          <FlipBoard
            width={view.w}
            height={view.h}
            layout={layout}
            picture={dots}
            mode={mode}
            rowDelay={screen?.rowDelay}
            scheme={config.scheme}
            volume={volume}
            onUnavailable={() => setPlain(true)}
          />
        )}
        {ending !== null && (
          <p className={plain ? "interview__word" : "interview__spoken"} role="status">
            {ending}
          </p>
        )}
        {prompt && screen && ending === null && !plain && (
          <section key={prompt.id} aria-label="Question">
            <h1 className="interview__spoken" aria-live="polite">{prompt.title}</h1>
            {writing && (
              <textarea
                ref={field}
                className="interview__field"
                aria-label={prompt.title}
                // Its marks would be invisible, and checking costs time.
                spellCheck={false}
                style={caret && {
                  left: layout.originX + caret.x * layout.pitch,
                  top: layout.originY + caret.y * cellH,
                  height: caret.h * cellH,
                }}
                value={ui.draft}
                onChange={(e) => {
                  setMode("direct");
                  const draft = e.target.value;
                  setUi((s) => ({ ...s, draft }));
                  follow(e.target);
                }}
                onSelect={(e) => follow(e.currentTarget)}
                onKeyDown={(e) => {
                  if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
                  e.preventDefault();
                  press("send", undefined);
                }}
              />
            )}
            {screen.zones.map((z) => (
              <button
                key={z.id}
                type="button"
                className={discs ? "interview__zone" : "interview__zone interview__zone--lit"}
                aria-label={z.label}
                style={{
                  left: layout.originX + z.x * layout.pitch,
                  top: layout.originY + z.y * cellH,
                  width: z.w * layout.pitch,
                  height: z.h * cellH,
                }}
                onPointerEnter={() => hover(z.id)}
                onPointerLeave={() => hover(null)}
                onFocus={() => hover(z.id)}
                onBlur={() => hover(null)}
                onClick={() => press(z.id, z.value)}
              />
            ))}
          </section>
        )}
        {fallback && prompt && (
          <EnlargedPanel key={prompt.id} width={view.w} height={boardH} typing={startsWriting(prompt) || prompt.input?.kind === "secret"}>
            <PromptPanel
              key={prompt.id}
              prompt={prompt}
              embedded
              secretError={problem}
              onAnswer={(_, answer, via) => void deliver(answer, via)}
              onDismiss={leave}
              onAudioPlayingChange={(playing) => void call("mark_audio_playing", { id: prompt.id, playing })}
            />
          </EnlargedPanel>
        )}
      </div>

      <footer className={voice.recording ? "interview__strip interview__strip--held" : "interview__strip"} style={{ height: BOTTOM }} onMouseDown={keepFocus}>
        <span className="interview__body" role={problem || voice.error ? "alert" : undefined}>
          {problem ?? voice.error ?? (!fallback && ending === null ? prompt?.body_md : "")}
        </span>
        {writing && (
          <button type="button" aria-pressed={voice.recording} onClick={() => { voice.toggle(); field.current?.focus(); }}>
            {voice.recording ? "Stop dictation" : "Dictate"}
          </button>
        )}
        <span className="interview__hint">{hint}</span>
      </footer>
    </main>
  );
}
