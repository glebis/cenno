import { describe, expect, it } from "vitest";
import { neighbour, type Box } from "./arrows";
import { acrossLines, breakLines, firstShown, lineAt } from "./typing";

const width = (s: string) => s.length;
const lines = (text: string, max: number) => breakLines(text, (s) => s.length <= max);
const shown = (text: string, max: number) => lines(text, max).map((l) => text.slice(l.start, l.end));

describe("breaking an answer into lines", () => {
  it("breaks at spaces and never loses a character", () => {
    for (const text of ["one two three", "a  b   c ", "Donaudampfschifffahrt ja", "x\n\ny z", "👍👍👍👍", ""]) {
      const parts = lines(text, 5);
      expect(parts.map((l, i) => text.slice(l.start, parts[i + 1]?.start ?? l.end)).join("")).toBe(text);
      for (const l of parts) expect(text.slice(l.start, l.end).trimEnd().length).toBeLessThanOrEqual(5);
    }
  });

  it("keeps the cursor in view and moves it between lines", () => {
    const text = "one two three four";
    const l = lines(text, 5);
    expect(shown(text, 5)).toEqual(["one ", "two ", "three ", "four"]);
    expect(lineAt(l, 4)).toBe(1);
    expect(firstShown(l, text.length, 2)).toBe(2);
    expect(firstShown(l, 0, 2)).toBe(0);
    expect(acrossLines(text, l, 5, 1, width)).toBe(9); // t|wo -> t|hree
    expect(acrossLines(text, l, 5, -1, width)).toBe(1);
    expect(acrossLines(text, l, 1, -1, width)).toBeNull();
    expect(acrossLines(text, l, text.length, 1, width)).toBeNull();
    // Coming down onto a shorter, softly broken line stays on that line.
    expect(lineAt(l, acrossLines(text, l, 13, -1, width)!)).toBe(1);
  });
});

describe("arrow keys", () => {
  const box = (left: number, top: number, w = 10): Box => ({ left, top, right: left + w, bottom: top + 10 });
  // 1 2 3 above one wide button
  const boxes = [box(0, 0), box(20, 0), box(40, 0), box(0, 30, 50)];
  it("goes to the neighbour on that side, and stops at the ends", () => {
    expect(neighbour("ArrowRight", 0, boxes)).toBe(1);
    expect(neighbour("ArrowLeft", 2, boxes)).toBe(1);
    expect(neighbour("ArrowDown", 1, boxes)).toBe(3);
    expect(neighbour("ArrowUp", 3, boxes)).toBe(0);
    expect(neighbour("ArrowLeft", 0, boxes)).toBe(0);
    expect(neighbour("ArrowDown", 3, boxes)).toBe(3);
  });
  it("falls back on reading order when nothing is on that side", () => {
    expect(neighbour("ArrowRight", 2, boxes)).toBe(3);
    const column = [box(0, 0), box(0, 20), box(0, 40)];
    expect(neighbour("ArrowRight", 0, column)).toBe(1);
    expect(neighbour("ArrowLeft", 2, column)).toBe(1);
  });
});
