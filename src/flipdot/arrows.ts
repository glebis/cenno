/** Moving between answers and buttons with the arrow keys. */

export type Arrow = "ArrowUp" | "ArrowDown" | "ArrowLeft" | "ArrowRight";

export interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export function isArrow(key: string): key is Arrow {
  return key === "ArrowUp" || key === "ArrowDown" || key === "ArrowLeft" || key === "ArrowRight";
}

/** Space between two intervals; 0 when they overlap. */
const gap = (a0: number, a1: number, b0: number, b1: number) => Math.max(0, b0 - a1, a0 - b1);

/**
 * Index of the box an arrow leads to from box `from`: the neighbour on that
 * side, or else the next or previous one in reading order. Stops at the ends.
 */
export function neighbour(key: Arrow, from: number, boxes: Box[]): number {
  const forward = key === "ArrowDown" || key === "ArrowRight";
  const sideways = key === "ArrowLeft" || key === "ArrowRight";
  const a = boxes[from];
  let best = -1;
  let least = Infinity;
  boxes.forEach((b, i) => {
    if (i === from) return;
    const overlap = sideways ? gap(a.top, a.bottom, b.top, b.bottom) === 0 : gap(a.top, a.bottom, b.top, b.bottom) > 0;
    const beyond = sideways
      ? (forward ? b.left - a.left : a.left - b.left) > 0
      : (forward ? b.top - a.top : a.top - b.top) > 0;
    if (!overlap || !beyond) return;
    const far = sideways
      ? gap(a.left, a.right, b.left, b.right)
      : 4 * gap(a.top, a.bottom, b.top, b.bottom) + gap(a.left, a.right, b.left, b.right) + Math.abs(a.left - b.left) / 10;
    if (far < least) [best, least] = [i, far];
  });
  if (best >= 0) return best;
  return Math.min(boxes.length - 1, Math.max(0, from + (forward ? 1 : -1)));
}

/** Move the keyboard focus inside `area`. Returns whether it had anywhere to go. */
export function moveFocus(key: Arrow, area: HTMLElement): boolean {
  const all = [...area.querySelectorAll<HTMLButtonElement>("button, textarea, input")].filter((e) => !e.disabled);
  if (all.length === 0) return false;
  const from = all.indexOf(document.activeElement as HTMLButtonElement);
  const to = from < 0 ? 0 : neighbour(key, from, all.map((e) => e.getBoundingClientRect()));
  all[to].focus({ preventScroll: from < 0 });
  return true;
}
