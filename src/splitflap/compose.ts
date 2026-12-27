/**
 * Lays out one interview question like a departure board: the question on top,
 * every answer on its own numbered row.
 *
 * Pure. Same contract as flipdot/screen.ts: returns null when a question can't
 * be shown whole, never shortens text, never shows a credential.
 */
import type { Prompt } from "../PromptPanel";
import { lineDelays } from "../flipdot/motion";
import { boardKind, type Screen, type ScreenState, type Spot, type Zone } from "../flipdot/screen";
import { acrossLines, breakLines, firstShown, lineAt, selectionIn } from "../flipdot/typing";
import { canFlap, toFlaps, wrapFlaps } from "./drum";
import { Page } from "./flaps";

export interface FlapScreen {
  picture: Page;
  zones: Zone[];
  rowDelay: Float32Array;
  /** Where the typing is; see the disc board's Screen. */
  caret?: Spot;
  acrossLines?: Screen["acrossLines"];
}

/** Empty modules at either side. */
const MARGIN = 2;
const YELLOW = 1;

interface Row {
  id: string;
  /** Printed text, number included. */
  text: string;
  label: string;
  value?: string;
}

const width = (text: string) => [...text].length;

/** Rows in as few columns as the height allows; null when they can't fit. */
function table(rows: Row[], x: number, y: number, cols: number, room: number): Zone[] | null {
  for (let columns = 1; columns <= 3; columns++) {
    const deep = Math.ceil(rows.length / columns);
    if (deep > room) continue;
    const wide = Math.floor((cols - (columns - 1)) / columns);
    if (rows.some((r) => width(r.text) > wide)) return null;
    const longest = Math.max(...rows.map((r) => width(r.text)));
    return rows.map((r, i) => ({
      id: r.id,
      label: r.label,
      value: r.value,
      x: x + Math.floor(i / deep) * (wide + 1),
      y: y + (i % deep),
      w: columns === 1 ? longest : wide,
      h: 1,
    }));
  }
  return null;
}

export function composeFlaps(prompt: Prompt, state: ScreenState, cols: number, rows: number): FlapScreen | null {
  const kind = boardKind(prompt);
  if (kind === null || !canFlap(prompt.title) || (state.writing && !canFlap(state.draft))) return null;
  const x = MARGIN;
  const wide = cols - 2 * MARGIN;
  const title = wrapFlaps(prompt.title, wide);
  // Air above when there is room; the question always starts at one of two rows.
  for (const top of [1, 0]) {
    const page = new Page(cols, rows);
    const y = top + title.length + 1;
    const room = rows - top - y;
    if (room < 1) continue;
    title.forEach((l, i) => page.print(x, top + i, l));
    const typed = state.writing ? writing(page, state, kind !== "text", x, y, wide, room) : null;
    const answers = state.writing ? typed?.zones : choices(page, prompt, state, kind, x, y, wide, room);
    if (!answers) continue;
    return {
      picture: page,
      zones: answers,
      caret: typed?.caret,
      acrossLines: typed?.acrossLines,
      rowDelay: lineDelays(
        rows,
        title.map((_, i) => top + i),
        [...new Set([y, ...answers.map((z) => z.y)])].sort((a, b) => a - b),
      ),
    };
  }
  return null;
}

function print(page: Page, rows: Row[], zones: Zone[], state: ScreenState): void {
  zones.forEach((z, i) => page.print(z.x, z.y, rows[i].text, state.pressed === z.id ? YELLOW : 0));
}

function choices(
  page: Page, prompt: Prompt, state: ScreenState, kind: string, x: number, y: number, wide: number, room: number,
): Zone[] | null {
  const own: Row = { id: "write", text: "→ IN MY OWN WORDS", label: "In my own words" };
  if (kind === "scale") {
    // One flap per number with an empty one either side, as a wide button.
    const step = Math.min(5, Math.floor((wide + 1) / 7));
    if (step < 3 || room < 4 || width(own.text) > wide) return null;
    const zones: Zone[] = [1, 2, 3, 4, 5, 6, 7].map((n) => ({
      id: `v${n}`,
      label: n === 1 ? "1, not at all" : n === 7 ? "7, completely" : String(n),
      value: String(n),
      x: x + (n - 1) * step,
      y,
      w: Math.min(3, step - 1),
      h: 1,
    }));
    for (const z of zones) page.print(z.x + 1, y, z.value!, state.pressed === z.id ? YELLOW : 0);
    const end = zones[6].x + zones[6].w;
    page.print(x + 1, y + 1, "NOT AT ALL");
    page.print(end - 1 - "COMPLETELY".length + (step === 5 ? 1 : 0), y + 1, "COMPLETELY");
    page.print(x, y + 3, own.text);
    return [...zones, { id: own.id, label: own.label, x, y: y + 3, w: width(own.text), h: 1 }];
  }
  const labels = kind === "confirm" ? ["Yes", "No"] : (prompt.choices ?? []);
  if (labels.some((c) => !canFlap(c) || c.includes("\n"))) return null;
  const rows: Row[] = labels.map((c, i) => ({
    id: `v${i}`,
    // Only 1 to 9 are keys on the keyboard, so only they are printed.
    text: `${i < 9 ? i + 1 : " "} ${toFlaps(c)}`,
    label: c,
    value: kind === "confirm" ? c.toLowerCase() : c,
  }));
  // The way out has the row below all answers, so it never forces them wide.
  const zones = width(own.text) <= wide ? table(rows, x, y, wide, room - 1) : null;
  if (!zones) return null;
  const below = Math.max(y - 1, ...zones.map((z) => z.y)) + 1;
  zones.push({ id: own.id, label: own.label, x, y: below, w: width(own.text), h: 1 });
  print(page, [...rows, own], zones, state);
  return zones;
}

function writing(
  page: Page, state: ScreenState, back: boolean, x: number, y: number, wide: number, room: number,
): Pick<FlapScreen, "zones" | "caret" | "acrossLines"> | null {
  const send = state.draft.trim() ? "Next" : "Skip";
  const rows: Row[] = [{ id: "send", text: `→ ${send.toUpperCase()}`, label: send === "Next" ? send : "Skip this question" }];
  if (back) rows.push({ id: "back", text: "← CHOICES", label: "Back to choices" });
  const space = room - 2;
  if (space < 1) return null;
  const { draft } = state;
  const selection = selectionIn(draft, state.selection);
  const head = selection.backward ? selection.from : selection.to;
  const flapsOf = (text: string) => width(toFlaps(text));
  // One flap stays free at the end of a line, for the cursor.
  const all = breakLines(draft, (text) => flapsOf(text) < wide);
  // A long answer scrolls: the part with the cursor stays in view. The whole
  // text stays in the real field and is what gets sent.
  const first = firstShown(all, head, space);
  const lines = all.slice(first, first + space);
  lines.forEach((l, i) => {
    page.print(x, y + i, toFlaps(draft.slice(l.start, l.end)).slice(0, wide));
    const from = Math.max(l.start, selection.from);
    const to = Math.min(l.end, selection.to);
    // Selected letters are yellow.
    if (from < to) page.print(x + flapsOf(draft.slice(l.start, from)), y + i, toFlaps(draft.slice(from, to)), YELLOW);
  });
  const line = all[lineAt(all, head)];
  const caret = { x: x + Math.min(wide - 1, flapsOf(draft.slice(line.start, head))), y: y + lineAt(all, head) - first, h: 1 };
  if (selection.from === selection.to) {
    // On a letter the cursor is the letter itself, in yellow.
    const under = page.chars[caret.y * page.cols + caret.x];
    page.print(caret.x, caret.y, under === " " ? "_" : under, under === " " ? 0 : YELLOW);
  }
  const at = y + Math.min(space, Math.max(3, lines.length)) + 1;
  let cx = x;
  const zones = rows.map((r) => {
    const zone: Zone = { id: r.id, label: r.label, x: cx, y: at, w: width(r.text), h: 1 };
    cx += zone.w + 3;
    return zone;
  });
  if (cx - 3 - x > wide) return null;
  print(page, rows, zones, state);
  return { zones, caret, acrossLines: (index, by) => acrossLines(draft, all, index, by, flapsOf) };
}

/** A closing word in the middle of the board. */
export function flapWord(word: string, cols: number, rows: number): Page {
  const page = new Page(cols, rows);
  if (!word) return page;
  const lines = wrapFlaps(word, cols - 2 * MARGIN);
  const top = Math.max(0, Math.floor((rows - lines.length) / 2));
  lines.forEach((l, i) => page.print(Math.floor((cols - width(l)) / 2), top + i, l));
  return page;
}

/** The title band of the small panel; as many rows as the text needs. */
export function flapTitle(title: string, cols: number, maxRows: number): Page | null {
  if (!canFlap(title)) return null;
  const lines = wrapFlaps(title, cols - 2);
  if (lines.length > maxRows) return null;
  const page = new Page(cols, lines.length);
  lines.forEach((l, i) => page.print(1, i, l));
  return page;
}
