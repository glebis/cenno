/**
 * The state of every module: which flaps are still to fall, and how far the
 * current one is.
 */
import { noise } from "../flipdot/motion";
import type { WriteMode } from "../flipdot/board";
import { flapPath, MAX_RUN } from "./drum";

/** Time per flap while a drum turns, ms. */
const FLAP_MS = 58;
/** The last flap falls on its own weight and settles, ms. */
const LAST_MS = 210;
/** Differences between modules. */
const JITTER_MS = 34;

/** After this, a module that was told to change is at rest. */
export const RUN_MS = (MAX_RUN - 1) * FLAP_MS * 1.08 + LAST_MS + JITTER_MS;

/** What the board says. */
export class Page {
  readonly chars: string[];
  /** 1 = the letter is printed in signal yellow. */
  readonly ink: Uint8Array;
  constructor(
    readonly cols: number,
    readonly rows: number,
  ) {
    this.chars = new Array<string>(cols * rows).fill(" ");
    this.ink = new Uint8Array(cols * rows);
  }
  print(x: number, y: number, text: string, ink = 0): void {
    [...text].forEach((ch, i) => {
      if (x + i < 0 || x + i >= this.cols || y < 0 || y >= this.rows) return;
      this.chars[y * this.cols + x + i] = ch;
      this.ink[y * this.cols + x + i] = ink;
    });
  }
  /** This page on a board of `rows` rows, `above` rows down. */
  within(rows: number, above: number): Page {
    const out = new Page(this.cols, rows);
    for (let i = 0; i < this.chars.length && i + above * this.cols < out.chars.length; i++) {
      out.chars[i + above * this.cols] = this.chars[i];
      out.ink[i + above * this.cols] = this.ink[i];
    }
    return out;
  }
  line(y: number): string {
    return this.chars.slice(y * this.cols, (y + 1) * this.cols).join("").trimEnd();
  }
}

/** How far a flap has fallen, 0 to 1, after the fraction `t` of its time. */
export function fall(t: number, last: boolean): number {
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  // Pushed off by the drum, then faster and faster.
  if (!last) return t * (0.45 + 0.55 * t);
  const land = 0.52;
  if (t < land) return (t / land) * (0.35 + 0.65 * (t / land));
  const u = (t - land) / (1 - land);
  return 1 - 0.075 * Math.sin(Math.PI * u) * (1 - u);
}

interface Turn {
  start: number;
  step: number;
  path: string[];
  ink: number;
  from: string;
  fromInk: number;
}

export class Flaps {
  private readonly shown: string[];
  private readonly shownInk: Uint8Array;
  private readonly turns = new Map<number, Turn>();
  /** Per module: letter behind, letter in front, how far it fell, yellow bits. */
  readonly cells: Float32Array;

  constructor(
    readonly cols: number,
    readonly rows: number,
    /** Atlas slot of a letter. */
    private readonly slot: (ch: string) => number,
  ) {
    const n = cols * rows;
    this.shown = new Array<string>(n).fill(" ");
    this.shownInk = new Uint8Array(n);
    this.cells = new Float32Array(n * 4);
    for (let i = 0; i < n; i++) this.put(i, " ", " ", 1, 0, 0);
  }

  private put(i: number, from: string, to: string, phase: number, fromInk: number, toInk: number): void {
    this.cells.set([this.slot(from), this.slot(to), phase, fromInk + 2 * toInk], i * 4);
  }

  /** Print a page. Returns when each flap lands, for the sound of the board. */
  write(page: Page, now: number, mode: WriteMode, rowDelay?: Float32Array): number[] {
    if (page.cols !== this.cols || page.rows !== this.rows) throw new Error("page does not fit the board");
    this.step(now);
    const landings: number[] = [];
    page.chars.forEach((to, i) => {
      const ink = page.ink[i];
      if (this.shown[i] === to && this.shownInk[i] === ink) return;
      const from = this.shown[i];
      const fromInk = this.shownInk[i];
      this.shown[i] = to;
      this.shownInk[i] = ink;
      if (mode === "instant") {
        this.turns.delete(i);
        this.put(i, to, to, 1, ink, ink);
        return;
      }
      const x = i % this.cols;
      const y = (i / this.cols) | 0;
      const path = from === to ? [to] : flapPath(from, to, mode === "direct" ? 2 : MAX_RUN);
      const step = FLAP_MS * (0.94 + 0.14 * noise(x, y, 3));
      const start = now + (mode === "direct" ? 0 : (rowDelay?.[y] ?? 0)) + JITTER_MS * noise(x, y, 9);
      this.turns.set(i, { start, step, path, ink, from, fromInk });
      for (let k = 1; k <= path.length; k++) landings.push(start + k * step);
    });
    return landings;
  }

  /** Advance to `now`. Returns whether anything is still moving. */
  step(now: number): boolean {
    for (const [i, t] of this.turns) {
      const ms = now - t.start;
      if (ms <= 0) continue;
      const final = t.path.length - 1;
      const k = Math.min(final, Math.floor(ms / t.step));
      const last = k === final;
      const part = (ms - k * t.step) / (last ? LAST_MS : t.step);
      const to = t.path[k];
      if (last && part >= 1) {
        this.put(i, to, to, 1, t.ink, t.ink);
        this.turns.delete(i);
        continue;
      }
      this.put(i, k === 0 ? t.from : t.path[k - 1], to, fall(part, last), k === 0 ? t.fromInk : 0, last ? t.ink : 0);
    }
    return this.turns.size > 0;
  }
}
