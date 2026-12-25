/**
 * How one disc moves, and when.
 *
 * Measured on real hardware (see docs/design/FLIPDOT.md): a coil pulse of
 * about a millisecond, a half turn in roughly 60 to 70 ms, then a few uneven
 * bounces against the stop. At 60 frames a second that is four frames, so the
 * board runs the same curve at about half speed to keep the turn visible.
 *
 * Angles are in half turns: 0 = dark face, 1 = painted face.
 */

/** Time for the half turn itself, ms, before per-disc variation. */
export const TURN_MS = 135;
/** Turn plus bounces, ms: after this the disc is at rest. */
export const SETTLE_MS = 430;

/** Stable per-disc randomness in [0, 1). */
export function noise(x: number, y: number, salt = 0): number {
  let h = (x * 374761393 + y * 668265263 + salt * 2147483647) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/**
 * Progress of a flip `ms` after its pulse: accelerates towards the stop (the
 * magnet pulls harder the closer the disc gets), then bounces twice.
 * `character` in [0, 1) makes discs slightly slower or bouncier.
 */
export function flipProgress(ms: number, character = 0.5): number {
  if (ms <= 0) return 0;
  const turn = TURN_MS * (0.86 + 0.28 * character);
  if (ms < turn) {
    const t = ms / turn;
    return t * t * (1.6 - 0.6 * t);
  }
  let t = ms - turn;
  let height = 0.1 + 0.07 * character;
  let span = 105 + 30 * character;
  for (let i = 0; i < 2; i++) {
    if (t < span) {
      const u = t / span;
      return 1 - height * 4 * u * (1 - u);
    }
    t -= span;
    height *= 0.3;
    span *= 0.55;
  }
  return 1;
}

/** Whole-board time for the write to sweep from the first to the last column. */
export function sweepMs(cols: number): number {
  return Math.min(900, 260 + cols * 4.2);
}

/**
 * Delay before the disc at (x, y) gets its pulse. The controller writes column
 * by column and, inside a column, row by row, so the change runs across the
 * board as a slightly slanted front. No randomness here: the front is crisp on
 * real boards, only the discs' own motion varies.
 */
export function pulseDelay(x: number, y: number, cols: number, rows: number): number {
  return (x / Math.max(1, cols)) * sweepMs(cols) + (y / Math.max(1, rows)) * 46;
}

/** Time for the write to run along one line of text. */
export const LINE_MS = 260;
/** Between the starts of two lines. */
const LINE_STEP_MS = 85;
/** Extra rest after the question, before its answers. */
const ANSWER_PAUSE_MS = 170;
/** Many lines share this budget, so a full board is no slower to appear. */
const MAX_STEPS_MS = 430;

/**
 * Start delay for every row when a question is written line by line: the
 * question first, a short rest, then the answers. `question` and `answers`
 * hold the first row of each line. Rows above the first line go with it.
 */
export function lineDelays(rows: number, question: number[], answers: number[]): Float32Array {
  const starts = [...question, ...answers];
  const step = Math.min(LINE_STEP_MS, MAX_STEPS_MS / Math.max(1, starts.length - 1));
  const out = new Float32Array(rows);
  for (let y = 0; y < rows; y++) {
    let line = 0;
    while (line + 1 < starts.length && starts[line + 1] <= y) line++;
    out[y] = line * step + (line >= question.length ? ANSWER_PAUSE_MS : 0);
  }
  return out;
}
