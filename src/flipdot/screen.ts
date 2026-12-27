/**
 * Screens — lays out one interview question as discs.
 *
 * Pure: a prompt plus the current answer state in, a picture and its clickable
 * zones out. Everything the user reads or presses is part of the picture; the
 * component puts invisible real buttons over the zones, so mouse, keyboard and
 * VoiceOver all work on ordinary controls.
 *
 * Returns null when a question can't be shown whole (unsupported script, too
 * long, a rich layout). The caller then uses the ordinary panel. Text is never
 * shortened to make it fit.
 */
import type { Prompt } from "../PromptPanel";
import { lineDelays } from "./motion";
import { Bitmap } from "./board";
import { canSet, drawText, FONT_SIZES, metrics, normalize, textWidth, wrap, type FontSize } from "./font";
import { acrossLines, breakLines, firstShown, lineAt, selectionIn, type Selection } from "./typing";

export interface Zone {
  id: string;
  label: string;
  /** Answer this zone gives; absent for zones that only change the screen. */
  value?: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface ScreenState {
  /** Typing an answer in one's own words. */
  writing: boolean;
  draft: string;
  /** What is selected in the draft; absent means the cursor is at its end. */
  selection?: Selection;
  /** Zone under the pointer or holding focus. */
  active: string | null;
  /** Zone just pressed, shown filled until the next question arrives. */
  pressed: string | null;
}

export const IDLE: ScreenState = { writing: false, draft: "", active: null, pressed: null };

/** A place on the board, in cells. */
export interface Spot {
  x: number;
  y: number;
  h: number;
}

export interface Screen {
  picture: Bitmap;
  zones: Zone[];
  /** When each row is written: the question first, then the answers. */
  rowDelay: Float32Array;
  /** Where the typing is, so that macOS puts its input bubbles there. */
  caret?: Spot;
  /** Cursor position one line up or down; null when there is none. */
  acrossLines?: (index: number, by: -1 | 1) => number | null;
}

const SCALE = [1, 2, 3, 4, 5, 6, 7];

/** Kinds the board draws itself. Secrets must never be spelled out on it. */
export function boardKind(prompt: Prompt): "text" | "choice" | "scale" | "confirm" | null {
  if (prompt.a2ui != null || prompt.audio_uri || prompt.audio_oversize) return null;
  switch (prompt.input?.kind) {
    case "scale":
    case "confirm":
      return prompt.input.kind;
    case "choice":
      return prompt.choices?.length ? "choice" : "text";
    case undefined:
    case "text":
    case "voice":
    case "voice_text":
      return "text";
    default:
      return null;
  }
}

export function startsWriting(prompt: Prompt): boolean {
  return boardKind(prompt) === "text";
}

function lineHeight(size: FontSize): number {
  const f = metrics(size);
  return f.cap + f.down + (size === "small" ? 2 : 3);
}

/** Outline, doubled while active, filled with dark lettering when pressed. */
function box(pic: Bitmap, z: Zone, text: string, size: FontSize, state: ScreenState): void {
  const pressed = state.pressed === z.id;
  const { x, y, w, h } = z;
  const ring = (t: number) => {
    pic.fill(x + t, y + t, w - 2 * t, 1);
    pic.fill(x + t, y + h - 1 - t, w - 2 * t, 1);
    pic.fill(x + t, y + t, 1, h - 2 * t);
    pic.fill(x + w - 1 - t, y + t, 1, h - 2 * t);
  };
  if (pressed) {
    pic.accented(() => pic.fill(x, y, w, h));
  } else {
    ring(0);
    // Only the inner ring is coloured, so the outer discs need not turn.
    if (state.active === z.id) pic.accented(() => ring(1));
  }
  // Corners off: discs make a softer box than a hard square one.
  for (const [cx, cy] of [[x, y], [x + w - 1, y], [x, y + h - 1], [x + w - 1, y + h - 1]]) pic.clear(cx, cy);
  const f = metrics(size);
  drawText(
    pressed ? pic.clear : pic.set,
    text,
    size,
    x + Math.round((w - textWidth(text, size)) / 2),
    y + Math.round((h - f.cap) / 2),
  );
}

interface Block {
  height: number;
  /** Draws with its first row at `top` and returns its zones. */
  draw: (pic: Bitmap, top: number) => Zone[];
  /** The typing cursor, its row counted from the block's top. */
  caret?: Spot;
  acrossLines?: Screen["acrossLines"];
}

/** Boxes in rows, left to right; null when one is wider than the board. */
function boxes(
  items: { id: string; label: string; value?: string; aria?: string }[],
  size: FontSize,
  x: number,
  width: number,
  state: ScreenState,
  equal = false,
): Block | null {
  const h = metrics(size).cap + (size === "small" ? 6 : 8);
  const pad = size === "small" ? 4 : 6;
  const widest = Math.max(...items.map((i) => textWidth(i.label, size))) + 2 * pad;
  const placed: { item: (typeof items)[number]; x: number; row: number; w: number }[] = [];
  let cx = 0;
  let row = 0;
  for (const item of items) {
    const w = equal ? widest : textWidth(item.label, size) + 2 * pad;
    if (w > width) return null;
    if (cx > 0 && cx + w > width) {
      cx = 0;
      row++;
    }
    placed.push({ item, x: cx, row, w });
    cx += w + 3;
  }
  return {
    height: (row + 1) * (h + 3) - 3,
    draw: (pic, top) =>
      placed.map(({ item, x: ix, row: r, w }) => {
        const zone: Zone = { id: item.id, label: item.aria ?? item.label, value: item.value, x: x + ix, y: top + r * (h + 3), w, h };
        box(pic, zone, item.label, size, state);
        return zone;
      }),
  };
}

function answers(prompt: Prompt, state: ScreenState, x: number, width: number, room: number): Block | null {
  const kind = boardKind(prompt);
  const back = kind !== "text";

  if (state.writing) {
    const { draft } = state;
    const selection = selectionIn(draft, state.selection);
    const head = selection.backward ? selection.from : selection.to;
    const broken = (s: FontSize) => breakLines(draft, (text) => textWidth(normalize(text), s) <= width - 3);
    const size = (["medium", "small"] as const).find((s) => broken(s).length * lineHeight(s) <= room - 20) ?? "small";
    const all = broken(size);
    // A long answer scrolls: the board shows the part with the cursor.
    // The whole text stays in the real field and is what gets sent.
    const space = Math.max(1, Math.floor((room - 20) / lineHeight(size)));
    const first = firstShown(all, head, space);
    const lines = all.slice(first, first + space);
    /** Column where the letter at `index` starts. */
    const column = (start: number, index: number) => {
      const before = normalize(draft.slice(start, index));
      return before === "" ? 0 : Math.min(width - 2, textWidth(before, size) + 1);
    };
    const f = metrics(size);
    const shown = Math.max(2, lines.length);
    const actions = boxes(
      [
        { id: "send", label: state.draft.trim() ? "Next" : "Skip", aria: state.draft.trim() ? "Next" : "Skip this question" },
        ...(back ? [{ id: "back", label: "Back to choices" }] : []),
      ],
      "small", x, width, state,
    );
    if (!actions) return null;
    const h = shown * lineHeight(size) + 4;
    const at = lineAt(all, head);
    const inside = head < all[at].end;
    // Between two letters there is a single column, so the cursor is thin there
    // and stands out by its height.
    const caret = {
      x: x + Math.max(0, column(all[at].start, head) + (inside ? -1 : head > all[at].start ? 1 : 0)),
      y: (at - first) * lineHeight(size),
      h: f.cap,
    };
    return {
      height: h + 4 + actions.height,
      caret,
      acrossLines: (index, by) => acrossLines(draft, all, index, by, (text) => textWidth(normalize(text), size)),
      draw: (pic, top) => {
        // The user's own words stand in the accent colour, the question doesn't.
        pic.accented(() => {
          lines.forEach((l, i) => {
            const y = top + i * lineHeight(size);
            drawText(pic.set, normalize(draft.slice(l.start, l.end)), size, x, y);
            const from = Math.max(l.start, selection.from);
            const to = Math.min(l.end, selection.to);
            if (from >= to) return;
            // Selected letters stand dark on a lit block.
            const left = column(l.start, from);
            pic.fill(x + left - 1, y - 2, column(l.start, to) - left + 1, f.cap + 4);
            drawText(pic.clear, normalize(draft.slice(from, to)), size, x + left, y);
          });
          // A solid cursor. A blinking one would keep real discs clattering.
          if (selection.from === selection.to) {
            if (inside) pic.fill(caret.x, top + caret.y - 2, 1, caret.h + 4);
            else pic.fill(caret.x, top + caret.y, 2, caret.h);
          }
        });
        for (let i = 0; i < width; i += 2) pic.set(x + i, top + h - 1);
        return actions.draw(pic, top + h + 4);
      },
    };
  }

  const own = { id: "write", label: "In my own words" };
  let main: Block | null = null;
  let ends = 0;
  if (kind === "scale") {
    const items = SCALE.map((n) => ({ id: `v${n}`, label: String(n), value: String(n), aria: n === 1 ? "1, not at all" : n === 7 ? "7, completely" : String(n) }));
    for (const size of ["medium", "small"] as const) {
      main = boxes(items, size, x, width, state, true);
      if (main && main.height <= metrics(size).cap + 8) break;
    }
    ends = 10;
  } else {
    const items =
      kind === "confirm"
        ? [{ id: "v0", label: "Yes", value: "yes" }, { id: "v1", label: "No", value: "no" }]
        : (prompt.choices ?? []).map((c, i) => ({ id: `v${i}`, label: c, value: c }));
    if (items.some((i) => !canSet(i.label) || i.label.includes("\n"))) return null;
    // The way out sits after the last choice, so it costs no row of its own.
    for (const size of ["medium", "small"] as const) {
      main = boxes([...items, own], size, x, width, state);
      if (main && main.height <= room) return main;
    }
    return null;
  }
  const extra = boxes([own], "small", x, width, state);
  if (!main || !extra) return null;
  const m = main;
  return {
    height: m.height + ends + 5 + extra.height,
    draw: (pic, top) => {
      const zones = m.draw(pic, top);
      if (ends) {
        const l = zones[0];
        const r = zones[zones.length - 1];
        const y = top + m.height + 3;
        drawText(pic.set, "not at all", "small", l.x, y);
        drawText(pic.set, "completely", "small", r.x + r.w - textWidth("completely", "small"), y);
      }
      return [...zones, ...extra.draw(pic, top + m.height + ends + 5)];
    },
  };
}

function margin(cols: number): number {
  return Math.max(3, Math.round(cols * 0.045));
}

export function composeQuestion(prompt: Prompt, state: ScreenState, cols: number, rows: number): Screen | null {
  if (boardKind(prompt) === null || !canSet(prompt.title) || (state.writing && !canSet(state.draft))) return null;
  const mx = margin(cols);
  const my = Math.max(3, Math.round(rows * 0.075));
  const width = cols - 2 * mx;
  const progress = prompt.progress && prompt.progress.total > 1 ? 7 : 0;
  const inner = rows - 2 * my - progress;

  for (const size of FONT_SIZES) {
    const lines = wrap(prompt.title, size, width);
    const lh = lineHeight(size);
    const titleH = lines.length * lh;
    // Big letters only while a question stays a glance, not a wall.
    if (size !== "small" && (lines.length > 3 || titleH > inner * 0.56)) continue;
    const block = answers(prompt, state, mx, width, inner - titleH - 5);
    if (!block || titleH + 5 + block.height > inner) continue;
    const pic = new Bitmap(cols, rows);
    const free = inner - titleH - block.height;
    const top = my + Math.min(Math.round(free * 0.36), Math.round(rows * 0.14));
    lines.forEach((l, i) => drawText(pic.set, l, size, mx, top + i * lh));
    const blockTop = my + inner - block.height;
    const zones = block.draw(pic, blockTop);
    // A line starts just above its capitals, leaving room for accents.
    const rowDelay = lineDelays(
      rows,
      lines.map((_, i) => top + i * lh - 2),
      [...new Set([blockTop, ...zones.map((z) => z.y)])].sort((a, b) => a - b).map((y) => y - 1),
    );
    if (progress && prompt.progress) drawProgress(pic, prompt.progress, mx, width, rows - my - 2);
    const caret = block.caret && { ...block.caret, y: blockTop + block.caret.y };
    return { picture: pic, zones, rowDelay, caret, acrossLines: block.acrossLines };
  }
  return null;
}

/** One bar per question: solid when answered or current, a single row ahead. */
function drawProgress(pic: Bitmap, p: { step: number; total: number }, x: number, width: number, y: number): void {
  const each = Math.min(10, Math.floor((width + 2) / p.total));
  if (each < 3) {
    pic.fill(x, y + 1, width, 1);
    pic.fill(x, y, Math.round((width * p.step) / p.total), 2);
    return;
  }
  for (let i = 0; i < p.total; i++) {
    if (i < p.step) pic.fill(x + i * each, y, each - 2, 2);
    else pic.fill(x + i * each, y + 1, each - 2, 1);
  }
}

/** A closing word in the middle of the board. */
export function composeWord(word: string, cols: number, rows: number): Bitmap {
  const pic = new Bitmap(cols, rows);
  const width = cols - 2 * margin(cols);
  for (const size of FONT_SIZES) {
    const lines = wrap(word, size, width);
    if (size !== "small" && lines.length > 2) continue;
    const lh = lineHeight(size);
    let y = Math.round((rows - lines.length * lh) / 2) + 1;
    for (const l of lines) {
      drawText(pic.set, l, size, Math.round((cols - textWidth(l, size)) / 2), y);
      y += lh;
    }
    break;
  }
  return pic;
}

/** Dark discs left of the band's text, lining it up with the panel's margin. */
const BAND_INSET = 7;

/** The title band of the small panel; as many rows as the text needs. */
export function composeTitle(title: string, cols: number, maxRows: number): Bitmap | null {
  if (!canSet(title)) return null;
  for (const size of ["medium", "small"] as const) {
    const lines = wrap(title, size, cols - 2 * BAND_INSET);
    const lh = lineHeight(size);
    const f = metrics(size);
    const rows = (lines.length - 1) * lh + f.cap + f.down + 5;
    if (rows > maxRows || (size === "medium" && lines.length > 2)) continue;
    const pic = new Bitmap(cols, rows);
    lines.forEach((l, i) => drawText(pic.set, l, size, BAND_INSET, 3 + i * lh));
    return pic;
  }
  return null;
}

/**
 * The same screen on a taller board: `above` empty rows, then the screen, then
 * empty rows down to `rows`.
 */
export function placed<P, S extends { picture: P; zones: Zone[]; rowDelay: Float32Array; caret?: Spot }>(
  screen: S, picture: P, above: number, rows: number,
): S {
  const { rowDelay, caret } = screen;
  return {
    ...screen,
    picture,
    zones: screen.zones.map((z) => ({ ...z, y: z.y + above })),
    caret: caret && { ...caret, y: caret.y + above },
    rowDelay: Float32Array.from({ length: rows }, (_, y) => rowDelay[Math.min(rowDelay.length - 1, Math.max(0, y - above))]),
  };
}
