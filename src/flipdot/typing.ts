/**
 * An answer being typed, broken into the board's lines.
 *
 * Lines are ranges of the draft, not copies of it, so that a cursor position in
 * the real (invisible) field can be found on the board and the other way round.
 */

export interface Selection {
  from: number;
  to: number;
  /** The end that moves is `from`. */
  backward?: boolean;
}

export interface Line {
  start: number;
  end: number;
}

/** Selection inside the draft; without one the cursor stands at the end. */
export function selectionIn(draft: string, selection: Selection | undefined): Required<Selection> {
  const at = (n: number) => Math.min(draft.length, Math.max(0, n));
  if (!selection) return { from: draft.length, to: draft.length, backward: false };
  return { from: at(selection.from), to: at(selection.to), backward: selection.backward === true };
}

/** Break at spaces, or inside a word that is longer than a line. */
export function breakLines(draft: string, fits: (text: string) => boolean): Line[] {
  const lines: Line[] = [];
  let start = 0;
  let space = -1; // where the line may break: just after its last space
  for (let i = 0; i < draft.length; ) {
    const ch = String.fromCodePoint(draft.codePointAt(i)!);
    if (ch === "\n") {
      lines.push({ start, end: i });
      start = ++i;
      space = -1;
      continue;
    }
    if (ch === " ") {
      // Spaces at the end of a line may hang over; they never start a new one.
      space = ++i;
      continue;
    }
    if (i > start && !fits(draft.slice(start, i + ch.length))) {
      const at = space > start ? space : i;
      lines.push({ start, end: at });
      start = at;
      space = -1;
      continue; // look at this letter again, now on the new line
    }
    i += ch.length;
  }
  lines.push({ start, end: draft.length });
  return lines;
}

/** The line a cursor position is on. A position at a soft break belongs to the next. */
export function lineAt(lines: Line[], index: number): number {
  let n = 0;
  while (n + 1 < lines.length && lines[n + 1].start <= index) n++;
  return n;
}

/** First line shown when only `room` fit: the cursor always stays in view. */
export function firstShown(lines: Line[], index: number, room: number): number {
  return Math.max(0, lineAt(lines, index) - room + 1);
}

/** Position one line up (-1) or down (1), nearest in width; null past the ends. */
export function acrossLines(draft: string, lines: Line[], index: number, by: -1 | 1, width: (text: string) => number): number | null {
  const here = lineAt(lines, index);
  const line = lines[here + by];
  if (!line) return null;
  const x = width(draft.slice(lines[here].start, index));
  // The end of a softly broken line is the start of the next, so stop before it.
  const soft = lines[here + by + 1]?.start === line.end;
  let best = line.start;
  for (let i = line.start; i <= line.end - (soft ? 1 : 0); i++) {
    if (isLowSurrogate(draft, i)) continue;
    if (Math.abs(width(draft.slice(line.start, i)) - x) < Math.abs(width(draft.slice(line.start, best)) - x)) best = i;
  }
  return best;
}

function isLowSurrogate(text: string, i: number): boolean {
  const c = text.charCodeAt(i);
  return c >= 0xdc00 && c <= 0xdfff;
}
