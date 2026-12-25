import { describe, expect, it } from "vitest";
import type { Prompt } from "../PromptPanel";
import { IDLE, type ScreenState } from "../flipdot/screen";
import { renderClatter } from "../flipdot/sound";
import { composeFlaps, flapTitle, flapWord } from "./compose";
import { canFlap, flapPath, MAX_RUN, toFlaps, wrapFlaps } from "./drum";
import { fall, Flaps, Page, RUN_MS } from "./flaps";
import { fitFlaps } from "./SplitFlapBoard";

const ask = (over: Partial<Prompt> = {}): Prompt => ({
  id: "p", title: "How focused were you today?", body_md: "", input: { kind: "scale" }, ...over,
});
/** A 1440 × 900 display. */
const COLS = 34;
const ROWS = 12;
const compose = (p: Prompt, s: Partial<ScreenState> = {}) => composeFlaps(p, { ...IDLE, ...s }, COLS, ROWS);

describe("drum", () => {
  it("prints capitals, and refuses what has no flap", () => {
    expect(toFlaps("Schöne Grüße… “ja”")).toBe('SCHÖNE GRÜSSE... "JA"');
    expect(canFlap("Что дальше? Ελλάδα — ça va")).toBe(true);
    expect(canFlap("今日は")).toBe(false);
    expect(canFlap("ok 🙂")).toBe(false);
  });

  it("turns one way through the letters before the target", () => {
    expect(flapPath("A", "D")).toEqual(["B", "C", "D"]);
    expect(flapPath(" ", "Z")).toEqual(["T", "U", "V", "W", "X", "Y", "Z"]);
    expect(flapPath("А", "Г")).toEqual(["Б", "В", "Г"]);
    expect(flapPath("D", "É").slice(-2)).toEqual(["E", "É"]);
    expect(flapPath("X", "X")).toEqual([]);
  });

  it("never runs longer than the limit, and always arrives", () => {
    const all = [..." AZÄЯЖΩ09.→"];
    for (const a of all) for (const b of all) {
      if (a === b) continue;
      const p = flapPath(a, b);
      expect(p[p.length - 1]).toBe(b);
      expect(p.length).toBeLessThanOrEqual(MAX_RUN);
      expect(p).not.toContain(a);
    }
  });

  it("wraps without losing a letter", () => {
    const lines = wrapFlaps("Donaudampfschifffahrtsgesellschaft und mehr", 12);
    expect(lines.join("").replace(/ /g, "")).toBe("DONAUDAMPFSCHIFFFAHRTSGESELLSCHAFTUNDMEHR");
    for (const l of lines) expect(l.length).toBeLessThanOrEqual(12);
  });
});

describe("flaps", () => {
  it("falls once, bounces lightly and stays down", () => {
    for (const last of [true, false]) {
      expect(fall(0, last)).toBe(0);
      expect(fall(1, last)).toBe(1);
      for (let t = 0; t <= 1; t += 0.02) expect(fall(t, last)).toBeLessThanOrEqual(1);
    }
    for (let t = 0.52; t <= 1; t += 0.02) expect(fall(t, true)).toBeGreaterThan(0.9);
  });

  it("moves only modules that change and rests within the promised time", () => {
    const seen: string[] = [];
    const slot = (c: string) => (seen.includes(c) ? seen.indexOf(c) : seen.push(c) - 1);
    const f = new Flaps(3, 1, slot);
    const a = new Page(3, 1);
    a.print(0, 0, "AB");
    f.write(a, 0, "instant");
    const b = new Page(3, 1);
    b.print(0, 0, "AZ!");
    expect(f.write(b, 0, "lines", new Float32Array([50])).length).toBeGreaterThan(2);
    for (let t = 0; t < 50 + RUN_MS; t += 16) {
      f.step(t);
      expect(f.cells[2]).toBe(1); // the A never moves
    }
    expect(f.step(50 + RUN_MS)).toBe(false);
    expect([...f.cells].filter((_, i) => i % 4 === 1).map((s) => seen[s])).toEqual(["A", "Z", "!"]);
  });
});

describe("departure-board layout", () => {
  it("gives every answer its own numbered row", () => {
    const s = compose(ask({ title: "What pulled you away?", input: { kind: "choice" }, choices: ["Messages", "Meetings"] }))!;
    const lines = Array.from({ length: ROWS }, (_, y) => s.picture.line(y).trim()).filter(Boolean);
    expect(lines).toEqual(["WHAT PULLED YOU AWAY?", "1 MESSAGES", "2 MEETINGS", "→ IN MY OWN WORDS"]);
    expect(s.zones.map((z) => z.value ?? z.id)).toEqual(["Messages", "Meetings", "write"]);
  });

  it("uses more columns before giving up", () => {
    const choices = Array.from({ length: 14 }, (_, i) => `Item ${i}`);
    const s = compose(ask({ input: { kind: "choice" }, choices }))!;
    expect(new Set(s.zones.map((z) => z.x)).size).toBeGreaterThan(1);
    const cells = new Set<string>();
    for (const z of s.zones) for (let x = z.x; x < z.x + z.w; x++) {
      expect(x).toBeLessThan(COLS);
      expect(z.y).toBeLessThan(ROWS);
      expect(cells.has(`${x},${z.y}`)).toBe(false);
      cells.add(`${x},${z.y}`);
    }
  });

  it("offers the whole scale and turns the pressed answer yellow", () => {
    const s = compose(ask(), { pressed: "v5" })!;
    expect(s.zones.map((z) => z.value ?? z.id)).toEqual(["1", "2", "3", "4", "5", "6", "7", "write"]);
    expect(s.picture.chars.filter((_, i) => s.picture.ink[i])).toEqual(["5"]);
  });

  it("shows the end of a long answer and writes the question first", () => {
    const s = compose(ask({ input: { kind: "text" } }), { writing: true, draft: `${"word ".repeat(90)}end` })!;
    expect(s.picture.chars.join("")).toContain("END_");
    expect(s.picture.chars[s.caret!.y * COLS + s.caret!.x]).toBe("_");
    expect(compose(ask())!.caret).toBeUndefined();
    const send = s.zones.find((z) => z.id === "send")!;
    expect(send.y).toBeLessThan(ROWS);
    expect(s.rowDelay[send.y]).toBeGreaterThan(s.rowDelay[1]);
  });

  it("shows the cursor inside the text and what is selected", () => {
    const type = (from: number, to: number) =>
      compose(ask({ input: { kind: "text" } }), { writing: true, draft: "Straße zu", selection: { from, to } })!;
    const yellow = (s: ReturnType<typeof type>) => s.picture.chars.filter((_, i) => s.picture.ink[i]).join("");
    expect(yellow(type(7, 7))).toBe("Z"); // one letter further on the board: ß is SS
    expect(yellow(type(0, 6))).toBe("STRASSE");
    expect(yellow(type(9, 9))).toBe("");
    expect(type(7, 7).acrossLines!(7, 1)).toBeNull();
  });

  it("steps aside instead of cutting text, and never spells out a credential", () => {
    expect(compose(ask({ title: "why ".repeat(200) }))).toBeNull();
    expect(compose(ask({ title: "今日は？" }))).toBeNull();
    expect(compose(ask({ input: { kind: "choice" }, choices: ["x".repeat(60)] }))).toBeNull();
    expect(compose(ask({ input: { kind: "secret" } }))).toBeNull();
    expect(flapTitle("why ".repeat(80), 22, 4)).toBeNull();
    expect(flapTitle("How focused were you today?", 22, 4)!.rows).toBe(2);
    expect(flapWord("noted.", COLS, ROWS).chars.join("").trim()).toBe("NOTED.");
  });

  it("fits common displays with whole-pixel modules", () => {
    for (const [w, h, dpr] of [[1440, 808, 2], [1024, 548, 1], [3440, 1348, 1]]) {
      const f = fitFlaps(w, h, Math.max(34, Math.ceil((12 * 1.5 * w) / h)), dpr);
      expect(f.rows).toBeGreaterThanOrEqual(11);
      expect(f.cols * f.pitch).toBeLessThanOrEqual(w + 1e-6);
      expect(f.rows * f.pitchY).toBeLessThanOrEqual(h + 1e-6);
    }
  });
});

it("a flap clack stays within range", () => {
  const s = renderClatter([10, 40, 60, 61, 62], 0, 8000, "flap");
  expect(s.some((v) => v !== 0)).toBe(true);
  expect(s.every((v) => Math.abs(v) <= 1)).toBe(true);
});
