/**
 * Board — the state of every disc, and which ones are moving.
 *
 * Holds the target picture and a flip start time per disc. A new picture only
 * pulses the discs that differ, straight from the old picture, exactly like the
 * hardware: there is no blank frame in between, and an unchanged disc never
 * moves.
 */
import { flipProgress, LINE_MS, noise, pulseDelay, SETTLE_MS } from "./motion";

export class Bitmap {
  readonly data: Uint8Array;
  constructor(
    readonly cols: number,
    readonly rows: number,
  ) {
    this.data = new Uint8Array(cols * rows);
  }
  readonly set = (x: number, y: number): void => {
    if (x >= 0 && y >= 0 && x < this.cols && y < this.rows) this.data[y * this.cols + x] = 1;
  };
  readonly clear = (x: number, y: number): void => {
    if (x >= 0 && y >= 0 && x < this.cols && y < this.rows) this.data[y * this.cols + x] = 0;
  };
  get(x: number, y: number): boolean {
    return x >= 0 && y >= 0 && x < this.cols && y < this.rows && this.data[y * this.cols + x] === 1;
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
  /** Current angles in half turns, refreshed by `step`. */
  readonly angle: Float32Array;
  private until = 0;

  constructor(
    readonly cols: number,
    readonly rows: number,
  ) {
    const n = cols * rows;
    this.target = new Uint8Array(n);
    this.from = new Float32Array(n);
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
      this.target[i] = next;
      if (mode === "instant") {
        this.start[i] = -1e9;
        this.angle[i] = next;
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
      this.from[i] = this.angle[i];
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
        this.angle[i] = this.target[i];
        this.start[i] = -1e9;
        continue;
      }
      if (ms <= 0) continue;
      const p = flipProgress(ms, noise(i % cols, (i / cols) | 0, 3));
      this.angle[i] = this.from[i] + (this.target[i] - this.from[i]) * p;
    }
    return now < this.until;
  }
}
