/**
 * Board — the state of every disc, and which ones are moving.
 *
 * Holds the target picture and a flip start time per disc. A new picture only
 * pulses the discs that differ, straight from the old picture, exactly like the
 * hardware: there is no blank frame in between, and an unchanged disc never
 * moves.
 */
import { flipProgress, LINE_MS, noise, pulseDelay, SETTLE_MS } from "./motion";

/** Colour of a disc whose painted face shows; 0 is the dark face. */
export const INK = 1;
export const ACCENT = 2;

export class Bitmap {
  readonly data: Uint8Array;
  private pen = INK;
  constructor(
    readonly cols: number,
    readonly rows: number,
  ) {
    this.data = new Uint8Array(cols * rows);
  }
  readonly set = (x: number, y: number): void => {
    if (x >= 0 && y >= 0 && x < this.cols && y < this.rows) this.data[y * this.cols + x] = this.pen;
  };
  /** Everything `draw` puts on the board is in the accent colour. */
  accented(draw: () => void): void {
    this.pen = ACCENT;
    draw();
    this.pen = INK;
  }
  readonly clear = (x: number, y: number): void => {
    if (x >= 0 && y >= 0 && x < this.cols && y < this.rows) this.data[y * this.cols + x] = 0;
  };
  get(x: number, y: number): boolean {
    return x >= 0 && y >= 0 && x < this.cols && y < this.rows && this.data[y * this.cols + x] !== 0;
  }
  fill(x: number, y: number, w: number, h: number, on = true): void {
    for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) (on ? this.set : this.clear)(i, j);
  }
  /** This picture on a board of `rows` rows, `above` rows down. */
  within(rows: number, above: number): Bitmap {
    const out = new Bitmap(this.cols, rows);
    out.data.set(this.data.subarray(0, (rows - above) * this.cols), above * this.cols);
    return out;
  }
}

export type WriteMode =
  /** Line by line, each written left to right (a new question). */
  | "lines"
  /** Column scan across the whole board (a title, the closing word). */
  | "sweep"
  /** Pulse every changed disc at once (typing, hover, sliders). */
  | "direct"
  /** No motion at all (Reduce Motion, first paint after a resize). */
  | "instant";

export class Board {
  readonly target: Uint8Array;
  /** Where each disc was, in half turns, when its last pulse arrived. */
  private readonly from: Float32Array;
  private readonly start: Float64Array;
  /** Where it is going: 0 or 1, or 3 for a whole turn into another colour. */
  private readonly to: Float32Array;
  /** Current angles in half turns, refreshed by `step`. */
  readonly angle: Float32Array;
  /** Colour on each disc's painted face. */
  readonly ink: Uint8Array;
  private until = 0;

  constructor(
    readonly cols: number,
    readonly rows: number,
  ) {
    const n = cols * rows;
    this.target = new Uint8Array(n);
    this.from = new Float32Array(n);
    this.to = new Float32Array(n);
    this.ink = new Uint8Array(n).fill(INK);
    this.angle = new Float32Array(n);
    this.start = new Float64Array(n).fill(-1e9);
  }

  /**
   * Write a picture; "lines" takes the start delay of every row in `rowDelay`.
   * Returns the pulse times, for the sound of the board.
   */
  write(picture: Bitmap, now: number, mode: WriteMode, rowDelay?: Float32Array): number[] {
    const { cols, rows } = this;
    if (picture.cols !== cols || picture.rows !== rows) throw new Error("picture does not fit the board");
    this.step(now);
    const pulses: number[] = [];
    for (let i = 0; i < this.target.length; i++) {
      const next = picture.data[i];
      if (next === this.target[i]) continue;
      const before = this.target[i];
      this.target[i] = next;
      const face = next === 0 ? 0 : 1;
      if (mode === "instant") {
        this.start[i] = -1e9;
        this.angle[i] = face;
        if (next !== 0) this.ink[i] = next;
        continue;
      }
      const x = i % cols;
      const y = (i / cols) | 0;
      const delay =
        mode === "direct"
          ? noise(x, y, 7) * 26
          : mode === "lines" && rowDelay
            ? rowDelay[y] + (x / cols) * LINE_MS
            : pulseDelay(x, y, cols, rows);
      this.from[i] = this.angle[i] % 2;
      // From one colour to another the disc turns right round, and changes
      // while its dark face shows.
      this.to[i] = before !== 0 && next !== 0 ? 3 : face;
      this.start[i] = now + delay;
      this.until = Math.max(this.until, now + delay + SETTLE_MS);
      pulses.push(now + delay);
    }
    return pulses;
  }

  /** Advance to `now`. Returns whether anything is still moving. */
  step(now: number): boolean {
    const { cols } = this;
    for (let i = 0; i < this.target.length; i++) {
      const s = this.start[i];
      if (s < 0) continue;
      const ms = now - s;
      if (ms >= SETTLE_MS) {
        this.angle[i] = this.to[i] % 2;
        if (this.target[i] !== 0) this.ink[i] = this.target[i];
        this.start[i] = -1e9;
        continue;
      }
      if (ms <= 0) continue;
      const p = flipProgress(ms, noise(i % cols, (i / cols) | 0, 3));
      this.angle[i] = this.from[i] + (this.to[i] - this.from[i]) * p;
      if (this.target[i] !== 0 && (this.to[i] !== 3 || this.angle[i] >= 2)) this.ink[i] = this.target[i];
    }
    return now < this.until;
  }
}
