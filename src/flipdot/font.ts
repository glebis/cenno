/**
 * Dot-matrix lettering for the flip-dot board.
 *
 * Three sizes, like the font set of a real sign controller. Letters are set
 * proportionally on whole discs. Anything outside the built-in set (Latin,
 * Greek, Cyrillic, common punctuation) makes `canSet` false, and the caller
 * falls back to ordinary text rather than showing gaps.
 */
import { FONT_DATA } from "./fontData";

export type FontSize = keyof typeof FONT_DATA;
export const FONT_SIZES: readonly FontSize[] = ["large", "medium", "small"];

interface Glyph {
  width: number;
  /** Bit masks from the top row; bit 0 is the leftmost disc. */
  rows: number[];
}

export interface FontMetrics {
  /** Rows above the baseline kept for accents and tall letters. */
  up: number;
  /** Rows below the baseline. */
  down: number;
  /** Height of a capital letter. */
  cap: number;
  /** Dark columns between letters. */
  gap: number;
}

export function metrics(size: FontSize): FontMetrics {
  return FONT_DATA[size];
}

const cache = new Map<string, Glyph | null>();

function glyph(size: FontSize, ch: string): Glyph | null {
  const key = size + ch;
  const hit = cache.get(key);
  if (hit !== undefined) return hit;
  const raw = (FONT_DATA[size].glyphs as Record<string, string>)[ch];
  let g: Glyph | null = null;
  if (raw !== undefined) {
    const [w, rows] = raw.split(":");
    g = {
      width: Number(w),
      rows: rows ? rows.split(".").map((r) => (r ? parseInt(r, 16) : 0)) : [],
    };
  }
  cache.set(key, g);
  return g;
}

/** Fold spacing and compatibility characters the fonts don't carry. */
export function normalize(text: string): string {
  return text
    .normalize("NFC")
    .replace(/[\u00a0\u2000-\u200a\u202f]/g, " ")
    .replace(/[\u200b-\u200d\ufe0f]/g, "")
    .replace(/\r\n?/g, "\n");
}

/** Whether every character can be shown on the board. */
export function canSet(text: string, size: FontSize = "small"): boolean {
  for (const ch of normalize(text)) {
    if (ch !== "\n" && !glyph(size, ch)) return false;
  }
  return true;
}

export function textWidth(text: string, size: FontSize): number {
  const { gap } = FONT_DATA[size];
  let w = 0;
  for (const ch of text) w += (glyph(size, ch)?.width ?? 0) + gap;
  return Math.max(0, w - gap);
}

/**
 * Break text into lines at most `max` discs wide. A single word wider than the
 * board is broken between letters: nothing is ever cut off.
 */
export function wrap(text: string, size: FontSize, max: number): string[] {
  const lines: string[] = [];
  for (const para of normalize(text).split("\n")) {
    let line = "";
    for (let word of para.split(" ")) {
      const joined = line === "" ? word : `${line} ${word}`;
      if (textWidth(joined, size) <= max) {
        line = joined;
        continue;
      }
      if (line !== "") lines.push(line);
      while (textWidth(word, size) > max) {
        const chars = [...word];
        let n = 1;
        while (n < chars.length && textWidth(chars.slice(0, n + 1).join(""), size) <= max) n++;
        if (n >= chars.length) break;
        lines.push(chars.slice(0, n).join(""));
        word = chars.slice(n).join("");
      }
      line = word;
    }
    lines.push(line);
  }
  return lines;
}

/** Draw one line with the top of its capitals at row `y`. */
export function drawText(
  put: (x: number, y: number) => void,
  text: string,
  size: FontSize,
  x: number,
  y: number,
): void {
  const f = FONT_DATA[size];
  const top = y - (f.up - f.cap);
  let cx = x;
  for (const ch of text) {
    const g = glyph(size, ch);
    if (!g) continue;
    g.rows.forEach((bits, r) => {
      for (let i = 0; bits >> i; i++) if ((bits >> i) & 1) put(cx + i, top + r);
    });
    cx += g.width + f.gap;
  }
}
