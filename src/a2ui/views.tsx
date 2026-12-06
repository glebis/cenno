/**
 * cenno A2UI views — plain React components, no A2UI imports.
 *
 * These are the rendering half of the catalog: catalog.tsx wraps each view in
 * a thin A2UI adapter (createComponentImplementation). Views are tested
 * directly (views.test.tsx); the adapters are covered by the Task 6
 * integration.
 *
 * Styling contract: catalog.css, consuming ONLY semantic theme vars
 * (--cenno-text, --cenno-text-dim, --cenno-line, --cenno-surface) and token
 * vars (--cenno-type-*, --cenno-space-*, --cenno-radius-*). Background stays
 * transparent — the panel root owns --cenno-surface.
 */
import { useEffect, useRef, useState } from "react";
import { MIN_FIT_FONT_PX, fitFontSize } from "./fitFont";
import type {
  AnchorHTMLAttributes,
  CSSProperties,
  KeyboardEvent as ReactKeyboardEvent,
  MouseEvent,
  ReactNode,
  TableHTMLAttributes,
} from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { openUrl } from "@tauri-apps/plugin-opener";
import { ImageLoadError, resolveImageUrl } from "./image";
import type { FormatVerdict } from "../secretFormat";
import "./catalog.css";

export type TextRole = "question-l" | "question-m" | "body" | "caption";

/**
 * Markdown links must NEVER navigate the panel webview: a plain <a href>
 * click replaces the whole app with the linked page (CSP does not cover
 * top-level navigation — observed in Task 9 visual QA). Open externally
 * via the opener plugin instead.
 */
function ExternalLink(props: AnchorHTMLAttributes<HTMLAnchorElement>) {
  const { href, children, ...rest } = props;
  const onClick = (e: MouseEvent<HTMLAnchorElement>) => {
    e.preventDefault();
    if (href) {
      openUrl(href).catch((err) =>
        console.error("cenno: failed to open link externally:", err),
      );
    }
  };
  return (
    <a {...rest} href={href} onClick={onClick}>
      {children}
    </a>
  );
}

/**
 * Markdown tables are wrapped so a table wider than the panel scrolls
 * sideways instead of bleeding past the panel's right inset. A table
 * element cannot scroll itself (`overflow` on `display: table` is ignored),
 * so the scroll container has to be a parent — hence the component
 * override rather than pure CSS.
 */
function MarkdownTable(props: TableHTMLAttributes<HTMLTableElement>) {
  return (
    <div className="cenno-text__table-wrap">
      <table {...props} />
    </div>
  );
}

/** Markdown text. Role maps onto the type scale (TOKENS.md). */
export function TextView({
  markdown,
  role = "body",
}: {
  markdown: string;
  role?: TextRole;
}) {
  return (
    <div className={`cenno-text cenno-text--${role}`}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{ a: ExternalLink, table: MarkdownTable }}
      >
        {markdown}
      </ReactMarkdown>
    </div>
  );
}

/**
 * EMA scale: a row of large bare numerals (no boxes), end labels in caption
 * size. Selected numeral = full opacity + underline.
 */
export function ScaleView({
  min,
  max,
  value,
  minLabel,
  maxLabel,
  onSelect,
}: {
  min: number;
  max: number;
  value?: number;
  minLabel?: string;
  maxLabel?: string;
  onSelect: (n: number) => void;
}) {
  const steps: number[] = [];
  for (let n = min; n <= max; n++) steps.push(n);
  const groupLabel =
    minLabel && maxLabel
      ? `${min} (${minLabel}) to ${max} (${maxLabel})`
      : `${min} to ${max}`;
  return (
    <div className="cenno-scale">
      <div className="cenno-scale__row" role="group" aria-label={groupLabel}>
        {steps.map((n) => (
          <button
            key={n}
            type="button"
            className={`cenno-scale__num${n === value ? " is-selected" : ""}`}
            aria-pressed={n === value}
            onClick={() => onSelect(n)}
          >
            {n}
          </button>
        ))}
      </div>
      {(minLabel || maxLabel) && (
        <div className="cenno-scale__labels" aria-hidden="true">
          <span className="cenno-scale__label">{minLabel}</span>
          <span className="cenno-scale__label">{maxLabel}</span>
        </div>
      )}
    </div>
  );
}

/**
 * Choice chips. Identity is the choice VALUE (labels may collide); a tap
 * reports the value. `selected` carries every selected value — single-select
 * callers pass a 1-element array.
 *
 * Default `variant` = outline pills. `variant: "words"` renders bare oversized
 * words in one centered row, no border/background (panel-mood-checkin.png);
 * pressed = underlined. Both keep a >= 44px tap target via vertical padding.
 */
export function ChipsView({
  choices,
  selected = [],
  variant,
  onSelect,
}: {
  choices: { label: string; value: string }[];
  selected?: string[];
  variant?: "words";
  onSelect: (value: string) => void;
}) {
  const words = variant === "words";
  return (
    <div className={words ? "cenno-chips cenno-chips--words" : "cenno-chips"}>
      {choices.map(({ label, value }) => (
        <button
          key={value}
          type="button"
          className={words ? "cenno-word" : "cenno-chip"}
          aria-pressed={selected.includes(value)}
          onClick={() => onSelect(value)}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

/**
 * Choice list — the `displayStyle: "checkbox"` rendering: one row per choice,
 * each row a 44px tap target with a drawn mark (circle for single-select,
 * square for multi-select) and its label.
 *
 * Same identity rule as ChipsView: the VALUE is what gets reported (labels
 * may collide); `selected` carries every selected value and single-select
 * callers pass a 1-element array.
 *
 * Keyboard is explicit, not inherited. The rows are `<button>` elements with a
 * `role` override, so the browser hands them NONE of the native radio/checkbox
 * behaviour — everything below is the ARIA pattern implemented by hand:
 *
 * - `ArrowUp`/`ArrowDown` move focus, wrapping at the ends. In single-select
 *   they also select the neighbour, which is what makes the group a radiogroup
 *   rather than a list of unrelated buttons.
 * - `Space`/`Enter` select the focused row. A `role`-overridden `<button>` keeps
 *   its native click-on-Enter/Space keydown synthesis, so both keys are handled
 *   here with `preventDefault()` — that cancels the synthesised click and keeps
 *   exactly one report per press (jsdom does not synthesise it at all, so the
 *   double-fire would only ever show up in the real webview).
 * - Single-select keeps ONE tab stop (the selected row, else the first) so Tab
 *   skips past the group instead of walking every row; multi-select keeps every
 *   row tabbable, as independent checkboxes should.
 *
 * `label` (optional) names the group: a `radiogroup`/`group` with no accessible
 * name is announced as "group" by VoiceOver, which tells the user nothing.
 */
export function CheckListView({
  choices,
  selected = [],
  variant = "single",
  label,
  onSelect,
}: {
  choices: { label: string; value: string }[];
  selected?: string[];
  variant?: "single" | "multiple";
  /** Accessible name for the group (optional but recommended). */
  label?: string;
  onSelect: (value: string) => void;
}) {
  const multiple = variant === "multiple";
  const rowRefs = useRef<(HTMLButtonElement | null)[]>([]);

  // Tab stop for single-select: the selected row, falling back to the first
  // so the group is always reachable with a single Tab.
  const selectedIndex = choices.findIndex((c) => selected.includes(c.value));
  const tabStop = selectedIndex === -1 ? 0 : selectedIndex;

  const focusRow = (index: number) => {
    const row = rowRefs.current[index];
    if (!row) return;
    row.focus();
    // Single-select selects on focus move; multi-select only moves focus.
    if (!multiple) onSelect(choices[index].value);
  };

  const onKeyDown = (index: number) => (e: ReactKeyboardEvent) => {
    const last = choices.length - 1;
    switch (e.key) {
      case "ArrowDown":
        e.preventDefault();
        focusRow(index === last ? 0 : index + 1);
        return;
      case "ArrowUp":
        e.preventDefault();
        focusRow(index === 0 ? last : index - 1);
        return;
      case " ":
      case "Enter":
        // Do not double-fire: the native click path would report again.
        e.preventDefault();
        onSelect(choices[index].value);
        return;
      default:
    }
  };

  return (
    <div
      className="cenno-checklist"
      role={multiple ? "group" : "radiogroup"}
      aria-label={label}
    >
      {choices.map(({ label: choiceLabel, value }, i) => {
        const checked = selected.includes(value);
        return (
          <button
            key={value}
            ref={(el) => {
              rowRefs.current[i] = el;
            }}
            type="button"
            className="cenno-checklist__row"
            role={multiple ? "checkbox" : "radio"}
            aria-checked={checked}
            // Single-select: one tab stop. Multi-select: every row tabbable.
            tabIndex={multiple || i === tabStop ? 0 : -1}
            onClick={() => onSelect(value)}
            onKeyDown={onKeyDown(i)}
          >
            <span
              className={
                multiple
                  ? "cenno-checklist__mark cenno-checklist__mark--box"
                  : "cenno-checklist__mark"
              }
              aria-hidden="true"
            >
              {checked && (
                <svg viewBox="0 0 18 18" focusable="false" aria-hidden="true">
                  {multiple ? (
                    <path
                      d="M4 9.5 L7.5 13 L14 5.5"
                      fill="none"
                      stroke="var(--cenno-surface)"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  ) : (
                    <circle cx="9" cy="9" r="4" fill="var(--cenno-surface)" />
                  )}
                </svg>
              )}
            </span>
            <span className="cenno-checklist__label">{choiceLabel}</span>
          </button>
        );
      })}
    </div>
  );
}

/**
 * The ChoicePicker render decision, kept out of the A2UI adapter so it can be
 * tested without a surface.
 *
 * `displayStyle` reaches here exactly as the upstream zod schema parsed it:
 * `.enum([...]).default("checkbox").optional()` — the `.optional()` wraps the
 * `.default()`, so an OMITTED `displayStyle` parses to `undefined`, never to
 * the schema's `"checkbox"` default. cenno therefore treats `undefined` and
 * `"chips"` as chips: every payload shipped before this view existed keeps its
 * exact pill appearance. Only an explicit `"checkbox"` opts into the list.
 *
 * The cenno `"words"` variant always stays on chips — a bare-word mood row
 * must never turn into a list of rows.
 */
export function ChoicePickerView({
  choices,
  selected = [],
  displayStyle,
  variant,
  label,
  onSelect,
}: {
  choices: { label: string; value: string }[];
  selected?: string[];
  displayStyle?: "checkbox" | "chips";
  /** Selection behaviour plus the cenno "words" display variant. */
  variant?: "multipleSelection" | "mutuallyExclusive" | "words";
  /** Accessible name for the list group (list rendering only). */
  label?: string;
  onSelect: (value: string) => void;
}) {
  const words = variant === "words";
  if (displayStyle === "checkbox" && !words) {
    return (
      <CheckListView
        choices={choices}
        selected={selected}
        variant={variant === "multipleSelection" ? "multiple" : "single"}
        label={label}
        onSelect={onSelect}
      />
    );
  }
  return (
    <ChipsView
      choices={choices}
      selected={selected}
      variant={words ? "words" : undefined}
      onSelect={onSelect}
    />
  );
}

/**
 * Free-text input: bottom-border underline only (Reporter's "Alone ____"
 * pattern). Enter submits (IME composition guarded). When `voice` is set, a
 * mic circle toggles push-to-talk dictation: idle = circle with a mic glyph,
 * recording = pulsing dot (no waveforms — BRAND.md). A dictation failure
 * surfaces as a caption-size error line under the field.
 *
 * `obscured` renders a credential field: characters masked, no mic (a dictated
 * secret would be transcribed by a third-party speech service), no auto-grow
 * (a growing masked box leaks length), and a hold-to-reveal toggle.
 * `formatCheck` captions an advisory format verdict under the field.
 */
export function TextFieldView({
  value = "",
  label,
  placeholder,
  voice = false,
  recording = false,
  voiceError = null,
  obscured = false,
  formatCheck = null,
  onMicToggle,
  onChange,
  onSubmit,
}: {
  value?: string;
  /** Accessible name for the input (placeholder alone is a fragile accname). */
  label?: string;
  placeholder?: string;
  voice?: boolean;
  /** Live dictation in progress (drives the pulsing-dot state). */
  recording?: boolean;
  /** Graceful error state (permission denied, recognizer unavailable, …). */
  voiceError?: string | null;
  /** Mask the value; suppress dictation and auto-grow. For credentials. */
  obscured?: boolean;
  /**
   * Advisory format verdict to caption under the field, or null/undefined to
   * show nothing. A mismatch is shown but never blocks the submit.
   */
  formatCheck?: FormatVerdict | null;
  /** Mic tap handler; without one the mic renders disabled. */
  onMicToggle?: () => void;
  onChange?: (text: string) => void;
  onSubmit: (text: string) => void;
}) {
  // Internal draft seeded from (and re-synced to) the bound value, so the
  // input stays editable even when the host doesn't echo changes back.
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);

  // Auto-grow the textarea to fit its content (so dictated text is visible as
  // it streams in, not hidden off the right edge of a one-line field), then
  // scroll to the newest words once it hits its max height.
  const taRef = useRef<HTMLTextAreaElement>(null);
  // Reveal is momentary: holding the toggle unmasks, releasing re-masks, so a
  // credential cannot be left on screen by walking away. Declared before the
  // effects below because they all read it.
  const [revealed, setRevealed] = useState(false);

  // The width the shrink decision was made at. A window resize (or a token
  // change) invalidates the font size chosen for the old width, so the effect
  // re-runs against the new one.
  const [fieldWidth, setFieldWidth] = useState(0);
  useEffect(() => {
    const el = taRef.current;
    if (!el || !obscured || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => setFieldWidth(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, [obscured]);

  // Shrink-to-fit for a masked credential. A key is one long token; while it is
  // hidden the field must show all of it on one line, because a wrapped key
  // reads as two values and a clipped one cannot be glance-checked. Steps the
  // font down until the run fits, floored at 11px so an absurd value degrades to
  // a scroll rather than unreadable type.
  //
  // Not applied while revealed: unmasked glyphs are wider than the discs that
  // replace them, so the size chosen for the masked run is wrong for the visible
  // one — and at that moment the user is reading, so wrapping and growing is
  // better than shrinking further.
  useEffect(() => {
    const el = taRef.current;
    if (!el || !obscured) return;
    if (revealed) {
      el.style.fontSize = "";
      return;
    }
    const available = el.clientWidth;
    if (available <= 0) return;
    // Clear the inline size FIRST: reading computed style after a previous
    // shrink would return that shrunken size and the font would ratchet down
    // on every keystroke.
    el.style.fontSize = "";
    const base = parseFloat(getComputedStyle(el).fontSize) || 17;
    const fitted = fitFontSize(base, available, el.scrollWidth);
    if (fitted === base) return;
    // Nudge: glyph advance does not scale perfectly with font size, so the
    // linear estimate can land a pixel wide. Step down until it fits.
    let size = fitted;
    for (let i = 0; i < 5; i += 1) {
      el.style.fontSize = `${size}px`;
      if (el.scrollWidth <= available || size <= MIN_FIT_FONT_PX) break;
      size -= 1;
    }
  }, [draft, obscured, revealed, fieldWidth]);

  // Auto-grow, for ordinary text and for a credential the user is holding open.
  // A masked-but-hidden credential must NOT grow: its height would leak the
  // value's length to anyone glancing at the screen.
  const maskedButHidden = Boolean(obscured) && !revealed;
  useEffect(() => {
    const el = taRef.current;
    if (!el) return;
    if (maskedButHidden) {
      // Hand the height back to the stylesheet's fixed 44px.
      el.style.height = "";
      return;
    }
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
    el.scrollTop = el.scrollHeight; // keep the latest line in view
  }, [draft, maskedButHidden, fieldWidth]);

  return (
    <div className="cenno-field-wrap">
      <div className="cenno-field">
        <textarea
          ref={taRef}
          className={
            obscured
              ? // Masking lives in CSS (`.cenno-field__input--secret`), not an
                // inline style: React writes style props through the CSSOM and
                // silently drops unknown ones, and a browser that does not know
                // `-webkit-text-security` must still fall back to the class.
                revealed
                ? "cenno-field__input cenno-field__input--secret cenno-field__input--revealed"
                : "cenno-field__input cenno-field__input--secret"
              : "cenno-field__input"
          }
          value={draft}
          rows={1}
          aria-label={label}
          placeholder={placeholder ?? label}
          // Browsers and password managers must not offer to save a credential
          // typed into a floating agent panel.
          autoComplete={obscured ? "off" : undefined}
          autoCorrect={obscured ? "off" : undefined}
          autoCapitalize={obscured ? "off" : undefined}
          spellCheck={obscured ? false : undefined}
          onChange={(e) => {
            setDraft(e.target.value);
            onChange?.(e.target.value);
          }}
          onKeyDown={(e) => {
            // Enter submits; Shift+Enter inserts a newline. IME: Enter that
            // confirms a composition must not submit.
            if (
              e.key === "Enter" &&
              !e.shiftKey &&
              !e.nativeEvent.isComposing
            ) {
              e.preventDefault();
              onSubmit(e.currentTarget.value);
            }
          }}
        />
        {obscured && (
          <button
            type="button"
            className="cenno-field__reveal"
            aria-label={revealed ? "Hide the value" : "Hold to show the value"}
            aria-pressed={revealed}
            // Title carries the "hold" hint the label can't say in an icon.
            title="Hold to show"
            onMouseDown={() => setRevealed(true)}
            onMouseUp={() => setRevealed(false)}
            onMouseLeave={() => setRevealed(false)}
            onBlur={() => setRevealed(false)}
            // Keyboard equivalent of holding: press reveals, release hides.
            onKeyDown={(e) => {
              if (e.key === " " || e.key === "Enter") setRevealed(true);
            }}
            onKeyUp={(e) => {
              if (e.key === " " || e.key === "Enter") setRevealed(false);
            }}
          >
            {/* Eye / eye-with-slash, drawn inline so it follows currentColor
                and matches the mic glyph's weight. No text label: a control
                that says "show" next to a masked field reads as a button you
                press and leave pressed. */}
            {revealed ? (
              <svg
                viewBox="0 0 24 24"
                width="18"
                height="18"
                aria-hidden="true"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M3.5 12s3.2-5.5 8.5-5.5S20.5 12 20.5 12s-3.2 5.5-8.5 5.5S3.5 12 3.5 12Z" />
                <circle cx="12" cy="12" r="2.6" />
              </svg>
            ) : (
              <svg
                viewBox="0 0 24 24"
                width="18"
                height="18"
                aria-hidden="true"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M3.5 12s3.2-5.5 8.5-5.5S20.5 12 20.5 12s-3.2 5.5-8.5 5.5S3.5 12 3.5 12Z" />
                <circle cx="12" cy="12" r="2.6" />
                {/* The slash says "currently hidden" — the same convention as
                    password managers, and it costs no extra label. */}
                <line x1="4" y1="20" x2="20" y2="4" />
              </svg>
            )}
          </button>
        )}
        {/* Dictation is suppressed for obscured fields no matter what the
            caller passes: a dictated credential would be transcribed by a
            third-party speech service. Guarded here as well as in the catalog
            adapter, because this is the invariant, not a caller's choice. */}
        {voice && !obscured && (
          <button
            type="button"
            className={
              recording
                ? "cenno-field__mic cenno-field__mic--recording"
                : "cenno-field__mic"
            }
            disabled={!onMicToggle}
            aria-pressed={recording}
            aria-label={recording ? "Stop dictation" : "Dictate your answer"}
            onClick={onMicToggle}
          >
            {/* mic glyph (idle) — CSS swaps it for the pulsing dot while
                recording. Drawn inline so it follows currentColor. */}
            <svg
              className="cenno-field__mic-glyph"
              viewBox="0 0 24 24"
              width="18"
              height="18"
              aria-hidden="true"
            >
              <rect x="9" y="3" width="6" height="11" rx="3" fill="currentColor" />
              <path
                d="M 5.5 11.5 a 6.5 6.5 0 0 0 13 0"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinecap="round"
              />
              <line
                x1="12"
                y1="18"
                x2="12"
                y2="21"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinecap="round"
              />
            </svg>
          </button>
        )}
      </div>
      {voiceError && (
        <p className="cenno-field__voice-error" role="alert">
          {voiceError}
        </p>
      )}
      {formatCheck &&
        (formatCheck.state === "match" || formatCheck.state === "mismatch") && (
          <p
            className={
              formatCheck.state === "match"
                ? "cenno-field__format"
                : "cenno-field__format cenno-field__format--warn"
            }
            // role="status": announced politely as the value settles, and it
            // must never pull focus while the user is typing.
            role="status"
          >
            {formatCheck.message}
          </p>
        )}
    </div>
  );
}

/**
 * Continuous range slider: native input[type=range], end labels in caption
 * size (mirrors ScaleView). Dragging updates the bound value via onChange;
 * the commit (onCommit) fires on thumb release for pointer users and on
 * Enter for keyboard users — arrow keys only adjust the value, because
 * committing per keypress would answer on the FIRST arrow press, before
 * the user reaches their value. Enter matches the TextField/DateTimeInput
 * answer-on-Enter contract. The catalog adapter maps commit onto the
 * optional selectAction, so a slider can answer-on-commit or sit next to a
 * Send button, whichever the agent sends.
 */
export function SliderView({
  min,
  max,
  step,
  value,
  label,
  minLabel,
  maxLabel,
  onChange,
  onCommit,
}: {
  min: number;
  max: number;
  step?: number;
  value?: number;
  /** Accessible name; falls back to a range/end-label description. */
  label?: string;
  minLabel?: string;
  maxLabel?: string;
  onChange: (n: number) => void;
  onCommit: (n: number) => void;
}) {
  // Internal draft seeded from (and re-synced to) the bound value, same
  // pattern as TextFieldView: stays draggable when the host doesn't echo.
  const fallback = min + (max - min) / 2;
  const [draft, setDraft] = useState(value ?? fallback);
  useEffect(() => {
    if (value !== undefined) setDraft(value);
  }, [value]);
  const accName =
    label ??
    (minLabel && maxLabel
      ? `${min} (${minLabel}) to ${max} (${maxLabel})`
      : `${min} to ${max}`);
  return (
    <div className="cenno-slider">
      <input
        className="cenno-slider__input"
        type="range"
        min={min}
        max={max}
        step={step}
        value={draft}
        aria-label={accName}
        onChange={(e) => {
          const n = Number(e.target.value);
          setDraft(n);
          onChange(n);
        }}
        onPointerUp={(e) => onCommit(Number(e.currentTarget.value))}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            onCommit(Number(e.currentTarget.value));
          }
        }}
      />
      {(minLabel || maxLabel) && (
        <div className="cenno-slider__labels" aria-hidden="true">
          <span className="cenno-slider__label">{minLabel}</span>
          <span className="cenno-slider__label">{maxLabel}</span>
        </div>
      )}
    </div>
  );
}

/**
 * Date / time input: native picker (system UI), styled like the text-field
 * underline. `kind` maps onto the input type; values are the input's native
 * ISO-ish strings ("2026-06-15", "14:30", "2026-06-15T14:30") — the agent
 * receives them verbatim. Enter submits, same contract as TextFieldView.
 */
export function DateTimeView({
  kind,
  value = "",
  label,
  min,
  max,
  onChange,
  onSubmit,
}: {
  kind: "date" | "time" | "datetime";
  value?: string;
  /** Accessible name for the input. */
  label?: string;
  min?: string;
  max?: string;
  onChange: (value: string) => void;
  onSubmit?: (value: string) => void;
}) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  return (
    <div className="cenno-field">
      <input
        className="cenno-field__input cenno-datetime__input"
        type={kind === "datetime" ? "datetime-local" : kind}
        value={draft}
        aria-label={label}
        min={min}
        max={max}
        onChange={(e) => {
          setDraft(e.target.value);
          onChange(e.target.value);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.nativeEvent.isComposing) {
            onSubmit?.(e.currentTarget.value);
          }
        }}
      />
    </div>
  );
}

/**
 * Display-only image with three states in a fixed-size box, so the panel never
 * jumps between them: loading (shimmer), ok (the <img>), error (a caption-size
 * line naming the reason). A broken preview must not read as a missing option,
 * so the failed box stays put with the reason visible.
 *
 * Without a description it is presentational (alt="" → hidden from assistive
 * tech). Note for agents: bundled builds enforce CSP, so prefer app-served
 * assets or local file paths over arbitrary remote URLs — remote URLs are
 * rejected by resolveImageUrl with a named reason.
 */
export function ImageView({
  url,
  description,
  fit = "fill",
  variant = "mediumFeature",
}: {
  url: string;
  description?: string;
  fit?: "contain" | "cover" | "fill" | "none" | "scaleDown";
  variant?:
    | "icon"
    | "avatar"
    | "smallFeature"
    | "mediumFeature"
    | "largeFeature"
    | "header";
}) {
  const [state, setState] = useState<"loading" | "ok" | "error">("loading");
  const [src, setSrc] = useState<string | null>(null);
  const [reason, setReason] = useState("");

  useEffect(() => {
    // Results that land after a re-render for a different url (or after
    // unmount) must not overwrite the newer state.
    let live = true;
    setState("loading");
    setSrc(null);
    setReason("");

    if (!url) {
      setReason("no image URL was given");
      setState("error");
      return () => {
        live = false;
      };
    }

    resolveImageUrl(url).then(
      (resolved) => {
        if (!live) return;
        setSrc(resolved);
        setState("ok");
      },
      (err: unknown) => {
        if (!live) return;
        setReason(imageReason(err));
        setState("error");
      },
    );

    return () => {
      live = false;
    };
  }, [url]);

  const box = `cenno-image-box cenno-image-box--${variant}`;

  if (state === "ok" && src !== null) {
    return (
      <div className={box}>
        <img
          className="cenno-image"
          src={src}
          alt={description ?? ""}
          style={{ objectFit: fit === "scaleDown" ? "scale-down" : fit }}
          onError={() => {
            // A well-formed data: URI can still fail to decode in the webview.
            setReason("failed to decode");
            setState("error");
          }}
        />
      </div>
    );
  }

  if (state === "error") {
    return (
      <div
        className={box}
        data-testid="image-error"
        title={reason}
        // The description is dropped from the visible text on failure, so it
        // must ride on the label: a screen-reader user still needs to know
        // WHICH image failed. `role="img"` makes the box an accessible node.
        role="img"
        aria-label={
          description
            ? `${description}: image failed to load — ${reason}`
            : `image failed to load — ${reason}`
        }
      >
        <span className="cenno-image-box__error">
          <span className="cenno-image-box__error-glyph" aria-hidden="true">
            ⚠
          </span>
          <span className="cenno-image-box__error-text">
            {`image failed to load — ${reason}`}
          </span>
        </span>
      </div>
    );
  }

  return (
    <div className={box}>
      <div
        className="cenno-image-box__loading"
        data-testid="image-loading"
        // Same accessibility contract as the <img>: presentational without a
        // description, labelled by it when there is one.
        role={description ? "img" : undefined}
        aria-hidden={description ? undefined : true}
        aria-label={description ? `Loading ${description}` : undefined}
      />
    </div>
  );
}

/**
 * Adaptive column count for `ImageChoice` — the spec's table, indexed by
 * `count - 1`: [1,2,3,2,3,3,4,4,3,5].
 *
 * A lookup, not `auto-fill`: the rule behind the table is "keep tiles at least
 * ~58px and never leave the final row with a single orphan tile", and no
 * `auto-fill` expression can express it (5 tiles are 3+2 rather than 4+1, 9 are
 * 3×3 rather than 4+4+1). Counts outside 1..=10 are clamped: the guard rejects
 * them first, so this is only the render-time backstop.
 */
const IMAGE_CHOICE_COLUMNS = [1, 2, 3, 2, 3, 3, 4, 4, 3, 5];

export function imageChoiceColumns(n: number): number {
  if (!Number.isFinite(n)) return IMAGE_CHOICE_COLUMNS[0];
  const index =
    Math.min(Math.max(Math.round(n), 1), IMAGE_CHOICE_COLUMNS.length) - 1;
  return IMAGE_CHOICE_COLUMNS[index];
}

/**
 * Split a loader failure into the two things a tile can show at 58px: the FILE
 * it could not read, and the short verdict about it.
 *
 * `load_image` returns `"<verdict>: <path> — <hint for the agent>"`. The hint is
 * written for an agent to act on and is far too long for a tile, while the file
 * name is the one fact the user needs ("which picture is missing?"). So the
 * basename leads, the verdict is secondary, and the full string stays in the
 * tile's `title` and on `Image`'s own error line.
 *
 * A failure with no file (a malformed `data:` URI, a decode failure) yields
 * `{ name: null, status: <whatever was said> }`.
 */
function splitImageFailure(reason: string): {
  name: string | null;
  status: string;
} {
  const head = reason.split(" — ")[0];
  const cut = head.indexOf(": ");
  if (cut === -1) return { name: null, status: head };
  const verdict = head.slice(0, cut).trim();
  const rawPath = head.slice(cut + 2).trim();
  // Only a value that LOOKS like a path is one. `load_image` always reports
  // absolute paths, so anything without a "/" is the tail of a message about
  // something else ("malformed data: URI …") and naming it would put the word
  // "URI" on the tile as if it were a file.
  if (!rawPath.includes("/")) return { name: null, status: head };
  const name = rawPath.split("/").filter(Boolean).pop();
  return name
    ? { name, status: verdict }
    : { name: null, status: verdict || rawPath };
}

/**
 * One tile of an `ImageChoice` grid: a square preview with a selection mark and
 * the label UNDER it.
 *
 * Image resolution goes through `resolveImageUrl` directly (not through
 * `ImageView`) so a failure can render a one-line reason inside the tile box
 * instead of the variant box's glyph + three-line block. A failed tile keeps
 * its box and stays selectable — a missing preview is not a missing option
 * (the agent-judging-images case must not silently drop a candidate).
 */
function ImageChoiceTile({
  option,
  checked,
  multiple,
  fit,
  onSelect,
}: {
  option: { value: string; label?: string; image: string };
  checked: boolean;
  multiple: boolean;
  fit?: "cover" | "contain";
  onSelect: (value: string) => void;
}) {
  const [state, setState] = useState<"loading" | "ok" | "error">("loading");
  const [src, setSrc] = useState<string | null>(null);
  const [reason, setReason] = useState("");

  useEffect(() => {
    // Same guard as ImageView: a resolution that lands after the image prop
    // changed (or after unmount) must not overwrite the newer state.
    let live = true;
    setState("loading");
    setSrc(null);
    setReason("");

    if (!option.image) {
      setReason("no image URL was given");
      setState("error");
      return () => {
        live = false;
      };
    }

    resolveImageUrl(option.image).then(
      (resolved) => {
        if (!live) return;
        setSrc(resolved);
        setState("ok");
      },
      (err: unknown) => {
        if (!live) return;
        setReason(imageReason(err));
        setState("error");
      },
    );

    return () => {
      live = false;
    };
  }, [option.image]);

  const label = option.label ?? option.value;
  const failure = splitImageFailure(reason);

  return (
    <button
      type="button"
      className={`cenno-ichoice__tile${checked ? " is-selected" : ""}`}
      role={multiple ? "checkbox" : "radio"}
      aria-checked={checked}
      onClick={() => onSelect(option.value)}
    >
      <span
        className={`cenno-ichoice__box${state === "error" ? " cenno-ichoice__box--error" : ""}`}
      >
        {state === "ok" && src !== null ? (
          <img
            className="cenno-ichoice__img"
            src={src}
            // The visible label below names the tile; a second copy on the
            // <img> would make a screen reader read the option twice.
            alt=""
            style={{ objectFit: fit === "contain" ? "contain" : "cover" }}
            onError={() => {
              // A well-formed data: URI can still fail to decode in the webview.
              setReason("failed to decode");
              setState("error");
            }}
          />
        ) : state === "error" ? (
          <span className="cenno-ichoice__error" title={reason}>
            {/* Glyph first: at 58px the ✕ is what makes a failed tile readable
                at a glance. It is `aria-hidden` because the words beside it
                say the same thing. */}
            <span className="cenno-ichoice__error-glyph" aria-hidden="true">
              ✕
            </span>
            {/* The FILE NAME is the whole message when there is one: "which
                picture is missing" is the question the user actually has, and
                every verdict ("file not found", "not readable", "too large")
                only repeats what the ✕ already said. The verdict appears only
                when no file can be named (a malformed data: URI, a decode
                failure) — otherwise the tile stacks three lines of text in
                space for one. The full reason stays in `title`. */}
            {failure.name ? (
              <span className="cenno-ichoice__error-name">{failure.name}</span>
            ) : (
              <span className="cenno-ichoice__error-status">{failure.status}</span>
            )}
          </span>
        ) : (
          <span className="cenno-image-box__loading" aria-hidden="true" />
        )}
        <span
          className={`cenno-ichoice__mark${multiple ? " cenno-ichoice__mark--square" : ""}`}
          aria-hidden="true"
        >
          {checked && (
            <svg viewBox="0 0 14 14" focusable="false" aria-hidden="true">
              {multiple ? (
                <path
                  d="M3 7.5 L6 10.5 L11 4.5"
                  fill="none"
                  stroke="var(--cenno-surface)"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              ) : (
                <circle cx="7" cy="7" r="3" fill="var(--cenno-surface)" />
              )}
            </svg>
          )}
        </span>
      </span>
      <span className="cenno-ichoice__label">{label}</span>
    </button>
  );
}

/**
 * Choose from up to 10 images. The answer is the option VALUE (labels are
 * display only and may collide), unwrapped by PromptPanel for
 * `mutuallyExclusive` and comma-joined for `multipleSelection` — which is why
 * the guard rejects a comma inside a value in the multi-select case.
 *
 * The grid sets `--cenno-ichoice-cols`, so tiles COMPRESS (track sizes are
 * `minmax(0, 1fr)`) instead of overflowing the panel. The `columns` prop
 * overrides the adaptive lookup when the agent knows better.
 */
export function ImageChoiceView({
  options,
  selected = [],
  variant,
  fit,
  columns,
  onSelect,
}: {
  options: { value: string; label?: string; image: string }[];
  selected?: string[];
  variant?: "mutuallyExclusive" | "multipleSelection";
  fit?: "cover" | "contain";
  columns?: number;
  onSelect: (value: string) => void;
}) {
  const multiple = variant === "multipleSelection";
  const cols = columns ?? imageChoiceColumns(options.length);

  return (
    <div
      className="cenno-ichoice"
      style={
        {
          "--cenno-ichoice-cols": String(cols),
          // Repeated from catalog.css on purpose: vitest stubs stylesheet
          // imports, so the track list has to ride inline for the "tiles
          // compress, never collapse" contract to be observable at all. The
          // stylesheet keeps the same declaration for the bundled build.
          gridTemplateColumns:
            "repeat(var(--cenno-ichoice-cols), minmax(0, 1fr))",
        } as CSSProperties
      }
    >
      {options.map((option) => (
        <ImageChoiceTile
          key={option.value}
          option={option}
          checked={selected.includes(option.value)}
          multiple={multiple}
          fit={fit}
          onSelect={onSelect}
        />
      ))}
    </div>
  );
}

/** `reason` is shown verbatim in the panel; never decorate it here. */
function imageReason(err: unknown): string {
  if (err instanceof ImageLoadError) return err.reason;
  if (typeof err === "string" && err.trim()) return err;
  if (err instanceof Error && err.message) return err.message;
  return "unknown error";
}

/**
 * primary  = solid white pill on the flow color.
 * secondary = text-only dim (borderless link-like).
 * quiet    = text-only Send, --cenno-text, pinned bottom-right
 *            (panel-free-text.png) — no pill background, no border.
 */
export function ButtonView({
  variant = "primary",
  disabled = false,
  onClick,
  children,
}: {
  variant?: "primary" | "secondary" | "quiet";
  disabled?: boolean;
  onClick: () => void;
  children?: ReactNode;
}) {
  return (
    <button
      type="button"
      className={`cenno-button cenno-button--${variant}`}
      disabled={disabled}
      onClick={onClick}
    >
      {children}
    </button>
  );
}

/**
 * Display-only table: real `<table>` semantics with an optional `<caption>`
 * (which supplies the accessible name), a `columns`-driven header row, and
 * one `<tr>` per record. No input cells, no sorting, no filtering — an
 * answer must flatten to one string (protocol.rs), so an editable cell would
 * need cell→binding validation for no gain.
 *
 * Design rules (TOKENS.md / the rich-panel spec): hairlines only — a bottom
 * border per row, never an outer border, zebra striping, or a background; the
 * header sits at caption size, dim, uppercase, with `.08em` tracking, the same
 * treatment as the ScaleView end labels. Per-column `align` puts numbers in an
 * `is-end` cell with tabular numerals, so digits line up.
 *
 * A row SHORTER than `columns` renders `—` for the missing cells rather than a
 * hole; the guard allows short rows on purpose and rejects long ones (see the
 * `Table` arm in a2ui_guard.rs). `header: false` drops the header row and keeps
 * the body (a legend-less key/value block).
 */
export function TableView({
  header = true,
  columns,
  rows,
  dense = false,
  caption,
}: {
  /** Render the header row (default true). */
  header?: boolean;
  columns: { label: string; align?: "start" | "end" }[];
  rows: string[][];
  /** Halve the vertical cell padding (~40px rows → ~32px); hairlines stay. */
  dense?: boolean;
  /** Accessible name for the table; rendered as a real `<caption>`. */
  caption?: string;
}) {
  // Which COLUMN the pointer is over, tracked in state rather than with CSS
  // `:has(...:hover)` + one rule per column: the guard caps tables at 4
  // columns, so this is bounded, and it keeps the highlight logic in one place
  // instead of duplicating it four times in the stylesheet.
  const [hoverCol, setHoverCol] = useState<number | null>(null);
  const colClass = (i: number) => (hoverCol === i ? " is-col-hover" : "");
  return (
    <table
      className={`cenno-table${dense ? " is-dense" : ""}${hoverCol !== null ? " is-column-hover" : ""}`}
      // Leaving the table clears the column wash; each `<th>` re-sets it, so
      // the highlight follows the pointer without a per-cell handler.
      onMouseLeave={() => setHoverCol(null)}
    >
      {caption && <caption className="cenno-table__caption">{caption}</caption>}
      {header && (
        <thead>
          <tr>
            {columns.map((col, i) => (
              <th
                key={i}
                scope="col"
                className={`cenno-table__head${col.align === "end" ? " is-end" : ""}${colClass(i)}`}
                onMouseEnter={() => setHoverCol(i)}
              >
                {col.label}
              </th>
            ))}
          </tr>
        </thead>
      )}
      <tbody>
        {rows.map((row, r) => (
          <tr key={r} className="cenno-table__row">
            {columns.map((col, c) => (
              <td
                key={c}
                className={`cenno-table__cell${col.align === "end" ? " is-end" : ""}${colClass(c)}`}
                // `overflow-wrap: break-word` inline as well as in catalog.css:
                // a long unbroken token (a hash, a url) must wrap inside its
                // column, never widen the panel.
                style={{ overflowWrap: "break-word" }}
              >
                {/* A blank cell is the same hole as a missing one. */}
                {row[c]?.trim() ? row[c] : "—"}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/**
 * Multi-item evaluation: one row per item, `mode` picks the presentation.
 *
 * `matrix` gives each row its own radiogroup of numeral targets so one tap
 * answers that row; the numerals themselves only show on hover/select, which
 * is why the shared header row exists — the scale is readable without
 * counting dots. Header numerals are `aria-hidden` because each target
 * carries its own `aria-label`, so a screen reader says "Usefulness, 3"
 * rather than reading every numeral twice.
 *
 * `sliders` reuses SliderView per row with the row label as the slider's
 * accessible name. It deliberately does NOT get `minLabel`/`maxLabel`: those
 * describe the scale, not the row, so they render once under the whole stack
 * instead of under all three sliders.
 *
 * In sliders mode `onSelect` fires on every move (the readout must track the
 * thumb) while `onCommit` fires on release/Enter — SliderView's own contract,
 * so a drag does not answer the prompt on its first pixel of travel.
 *
 * NEITHER mode answers from a row gesture. Both accumulate into `draft` and
 * only `onDone` (the explicit submit button) completes the prompt: answering
 * on the first row tap closed the panel before the remaining rows could be
 * rated, which made a multi-item evaluation impossible to fill in. `onDone`
 * receives the merged map, so the submit does not depend on the host having
 * echoed an earlier `setValue`.
 *
 * Answers are `(row.value, n)` — the row VALUE, never the label (labels are
 * display only) — so the bound object stays stable when rows are reordered.
 */
export function MatrixView({
  rows,
  mode,
  min,
  max,
  minLabel,
  maxLabel,
  value,
  onSelect,
  onCommit,
  onDone,
  doneLabel = "Done",
}: {
  rows: { value: string; label: string }[];
  mode: "matrix" | "sliders";
  min: number;
  max: number;
  minLabel?: string;
  maxLabel?: string;
  value?: Record<string, number>;
  /**
   * Writes the WHOLE map (seed + every gesture so far) to the bound object.
   * Never completes the prompt.
   *
   * The full map, not `(key, n)`: the caller would have to merge one key into
   * whatever it last received from the host, and a host that never echoes an
   * `updateDataModel` leaves that stale — so rating pace then useful used to
   * leave the data model holding only `useful`. The view already has the
   * accumulated map, so it writes all of it every time.
   */
  onSelect: (all: Record<string, number>) => void;
  /** Sliders mode: the commit gesture (release/Enter). Defaults to onSelect. */
  onCommit?: (all: Record<string, number>) => void;
  /** The explicit submit: receives every answered row, keyed by row value. */
  onDone: (all: Record<string, number>) => void;
  doneLabel?: string;
}) {
  // Readout state for sliders mode; the bound value wins when the host echoes
  // it, the draft keeps the number live when it does not (SliderView's own
  // contract).
  const [draft, setDraft] = useState<Record<string, number>>({});
  // The DRAFT wins. It holds the user's gestures and is written on every tap;
  // `value` is only the seed (a payload may pre-populate `/items`, and an
  // echoing host repeats what the draft already has). Spreading `value` last
  // let a pre-seeded row override the tap that just changed it, so a host that
  // never echoes an `updateDataModel` — an agent that just renders and waits —
  // answered with the seed instead of the user's actual rating.
  const merged = { ...(value ?? {}), ...draft };
  // Only a ROW key counts as an answer. A key that matches no row (a stale or
  // misspelled seed) used to enable Done, which then submitted the agent's own
  // leftover key as if the user had confirmed it.
  const answered = rows.some((row) => merged[row.value] !== undefined);

  if (mode === "sliders") {
    return (
      <div className="cenno-matrix cenno-matrix--sliders">
        {rows.map((row) => {
          const current = merged[row.value];
          return (
            <div className="cenno-matrix__slider" key={row.value}>
              <div className="cenno-matrix__slider-head">
                <span className="cenno-matrix__label">{row.label}</span>
                {/* Unrated reads as a dash, not the thumb's resting midpoint:
                    Done stays disabled until a row is rated, so a number here
                    made the panel look answered when it was not. Tapping the
                    thumb in place commits the midpoint. */}
                <span
                  className={`cenno-matrix__readout${current === undefined ? " is-unrated" : ""}`}
                >
                  {current ?? "–"}
                </span>
              </div>
              <SliderView
                min={min}
                max={max}
                value={value?.[row.value]}
                label={row.label}
                onChange={(n) => {
                  const next = { ...draft, [row.value]: n };
                  setDraft(next);
                  onSelect({ ...(value ?? {}), ...next });
                }}
                onCommit={(n) => {
                  const next = { ...draft, [row.value]: n };
                  setDraft(next);
                  (onCommit ?? onSelect)({ ...(value ?? {}), ...next });
                }}
              />
            </div>
          );
        })}
        {(minLabel || maxLabel) && (
          <div className="cenno-slider__labels" aria-hidden="true">
            <span className="cenno-slider__label">{minLabel}</span>
            <span className="cenno-slider__label">{maxLabel}</span>
          </div>
        )}
        <DoneBar answered={answered} onDone={() => onDone(merged)}>
          {doneLabel}
        </DoneBar>
      </div>
    );
  }

  // Materialised HERE, inside the matrix branch, and never for sliders: the
  // guard caps matrix points at 7 but deliberately leaves a slider's range
  // free, so building this list before the branch turned a guard-passing
  // `sliders min:0 max:1e9` into a billion-element array on every render and
  // hung the webview for the prompt's whole timeout.
  const steps: number[] = [];
  for (let n = min; n <= max; n++) steps.push(n);
  // The header numerals only earn their space while the targets still fit on
  // the panel's width; past the guard's 7-value cap they would be a second set
  // of numbers the user has to align by eye.
  const showHeader = steps.length <= 7;
  // A header click sets EVERY row to that column: rating three items on the
  // same scale is the common case, and doing it three times by hand is the
  // tedium the matrix exists to remove. Individual rows stay independently
  // adjustable afterwards.
  const setAll = (n: number) => {
    const next: Record<string, number> = {};
    for (const row of rows) next[row.value] = n;
    setDraft((d) => ({ ...d, ...next }));
    onSelect({ ...merged, ...next });
  };
  return (
    <div className="cenno-matrix">
      {showHeader && (
        <div className="cenno-matrix__row cenno-matrix__row--head">
          <span className="cenno-matrix__label" />
          <div className="cenno-matrix__nums">
            {steps.map((n) => (
              <button
                key={n}
                type="button"
                className="cenno-matrix__headnum"
                aria-label={`Set every row to ${n}`}
                onClick={() => setAll(n)}
              >
                {n}
              </button>
            ))}
          </div>
        </div>
      )}
      {rows.map((row) => (
        <div className="cenno-matrix__row" key={row.value}>
          <span className="cenno-matrix__label">{row.label}</span>
          <div
            className="cenno-matrix__nums"
            role="radiogroup"
            aria-label={row.label}
          >
            {steps.map((n) => {
              const selected = merged[row.value] === n;
              return (
                <button
                  key={n}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  aria-label={String(n)}
                  className={`cenno-matrix__dot${selected ? " is-selected" : ""}`}
                  onClick={() => {
                    const next = { ...draft, [row.value]: n };
                    setDraft(next);
                    onSelect({ ...(value ?? {}), ...next });
                  }}
                >
                  <span className="cenno-matrix__dotnum">{n}</span>
                </button>
              );
            })}
          </div>
        </div>
      ))}
      <DoneBar answered={answered} onDone={() => onDone(merged)}>
        {doneLabel}
      </DoneBar>
    </div>
  );
}

/**
 * The submit bar every `RatingMatrix` mode ends with. Disabled until at least
 * one row has a number, so an empty submit cannot reach the agent as `{}`;
 * deliberately NOT disabled for a partial answer — rating two of three rows is
 * a legitimate verdict and must not be forced into a timeout.
 */
function DoneBar({
  answered,
  onDone,
  leading,
  children,
}: {
  answered: boolean;
  onDone: () => void;
  /** Controls set before the button on the same bar (StepScore's flags). */
  leading?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className={`cenno-matrix__done${leading ? " has-leading" : ""}`}>
      {leading}
      <ButtonView variant="primary" disabled={!answered} onClick={onDone}>
        {children}
      </ButtonView>
    </div>
  );
}

/** One ordinal dimension of a `StepScore`: scored 0..max. */
export interface StepScoreDimension {
  value: string;
  label: string;
  max: number;
  decisive?: boolean;
}

/** One boolean flag of a `StepScore`, shown as a toggle chip. */
export interface StepScoreFlag {
  value: string;
  label: string;
}

export type StepScoreAnswer = Record<string, number | boolean>;

/**
 * Done is enabled only once EVERY dimension has a number. Unlike RatingMatrix,
 * a partial score is not a verdict here: the consumer ranks steps on all
 * dimensions at once, and 0 ("none") is a real score, so an unscored
 * dimension must never be read as 0. Flags never block — a chip is always
 * visibly on or off.
 */
export function isStepScoreComplete(
  answer: StepScoreAnswer,
  dimensions: StepScoreDimension[],
): boolean {
  return dimensions.every((d) => typeof answer[d.value] === "number");
}

/**
 * Scores ONE work-step on several ordinal dimensions plus boolean flags — the
 * the-goal constraint diagnostic, one step per panel. Several steps chain
 * through `ask_sequence`; a single panel holding every step does not fit the
 * 240-560px panel height (that was the archived ScoreMatrix's problem).
 *
 * The decisive dimension leads, full width, with its label as the question;
 * the rest sit on the RatingMatrix grid (fixed label column, 44px targets) so
 * their numerals line up. Like MatrixView, no tap answers the prompt: taps
 * accumulate in `draft` and write the whole answer through `onSelect`; only
 * Done completes, handing over the merged answer so a host that never echoes
 * an `updateDataModel` still gets every score. The draft wins over the seed.
 */
export function StepScoreView({
  step,
  dimensions,
  flags = [],
  value,
  onSelect,
  onDone,
  doneLabel = "Done",
}: {
  step: string;
  dimensions: StepScoreDimension[];
  flags?: StepScoreFlag[];
  value?: StepScoreAnswer;
  onSelect: (answer: StepScoreAnswer) => void;
  onDone: (answer: StepScoreAnswer) => void;
  doneLabel?: string;
}) {
  const [draft, setDraft] = useState<StepScoreAnswer>({});
  // The latest draft, readable by a handler that fires before the re-render
  // (two taps in one frame): merging into the closure's `draft` would drop
  // the first tap.
  const draftRef = useRef<StepScoreAnswer>({});
  // Only declared keys reach the answer: a stale or misspelled seed key must
  // not be submitted as if the user had confirmed it.
  const build = (d: StepScoreAnswer): StepScoreAnswer => {
    const merged = { ...(value ?? {}), ...d };
    const out: StepScoreAnswer = {};
    for (const dim of dimensions) {
      if (typeof merged[dim.value] === "number") out[dim.value] = merged[dim.value];
    }
    for (const flag of flags) out[flag.value] = merged[flag.value] === true;
    return out;
  };
  const answer = build(draft);
  const update = (key: string, v: number | boolean) => {
    const next = { ...draftRef.current, [key]: v };
    draftRef.current = next;
    setDraft(next);
    onSelect(build(next));
  };

  // Decisive first, whatever order the payload lists them in.
  const ordered = [
    ...dimensions.filter((d) => d.decisive),
    ...dimensions.filter((d) => !d.decisive),
  ];
  const dots = (dim: StepScoreDimension) => (
    <div className="cenno-matrix__nums" role="radiogroup" aria-label={dim.label}>
      {Array.from({ length: Math.max(0, dim.max) + 1 }, (_, n) => {
        const selected = answer[dim.value] === n;
        return (
          <button
            key={n}
            type="button"
            role="radio"
            aria-checked={selected}
            aria-label={String(n)}
            className={`cenno-matrix__dot${selected ? " is-selected" : ""}`}
            onClick={() => update(dim.value, n)}
          >
            <span className="cenno-matrix__dotnum">{n}</span>
          </button>
        );
      })}
    </div>
  );

  return (
    <div className="cenno-stepscore">
      <div className="cenno-text cenno-text--question-m cenno-stepscore__step">{step}</div>
      {ordered.map((dim) =>
        dim.decisive ? (
          <div className="cenno-stepscore__dim is-decisive" key={dim.value}>
            <span className="cenno-stepscore__question">{dim.label}</span>
            {dots(dim)}
          </div>
        ) : (
          <div className="cenno-matrix__row cenno-stepscore__dim" key={dim.value}>
            <span className="cenno-matrix__label">{dim.label}</span>
            {dots(dim)}
          </div>
        ),
      )}
      {/* Flags share the done bar: a row of their own pushed the panel past
          the 560px clamp at the 5-dimension cap. */}
      <DoneBar
        answered={isStepScoreComplete(answer, dimensions)}
        onDone={() => onDone(answer)}
        leading={
          flags.length > 0 && (
            <div className="cenno-chips cenno-stepscore__flags">
              {flags.map((flag) => (
                <button
                  key={flag.value}
                  type="button"
                  className="cenno-chip"
                  aria-pressed={answer[flag.value] === true}
                  onClick={() => update(flag.value, answer[flag.value] !== true)}
                >
                  {flag.label}
                </button>
              ))}
            </div>
          )
        }
      >
        {doneLabel}
      </DoneBar>
    </div>
  );
}

/** EMA step pagination: 6px dots, active full white, inactive 40%. */
export function DotsView({ step, total }: { step: number; total: number }) {
  return (
    <ol className="cenno-dots" aria-label={`step ${step} of ${total}`}>
      {Array.from({ length: total }, (_, i) => (
        <li
          key={i}
          className={`cenno-dot${i + 1 === step ? " is-active" : ""}`}
          aria-current={i + 1 === step ? "step" : undefined}
        />
      ))}
    </ol>
  );
}
