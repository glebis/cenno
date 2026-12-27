import { beforeEach, describe, expect, it } from "vitest";
import type { Prompt } from "../PromptPanel";
import { ACCENT, Bitmap, Board } from "./board";
import { canSet, FONT_SIZES, textWidth, wrap } from "./font";
import { fitBoard } from "./FlipBoard";
import { stashHandover, takeHandover } from "./handover";
import { flipProgress, LINE_MS, lineDelays, SETTLE_MS } from "./motion";
import { boardKind, composeQuestion, composeTitle, IDLE, type ScreenState } from "./screen";

const ask = (over: Partial<Prompt> = {}): Prompt => ({
  id: "p", title: "How focused were you today?", body_md: "", input: { kind: "scale" },
  progress: { step: 1, total: 4 }, ...over,
});
/** A 1440 × 900 display, the smallest common one. */
const COLS = 205;
const ROWS = 115;
const compose = (p: Prompt, s: Partial<ScreenState> = {}) => composeQuestion(p, { ...IDLE, ...s }, COLS, ROWS);

describe("lettering", () => {
  it("covers Latin, Greek and Cyrillic, and says so when it can't", () => {
    expect(canSet("Wie geht’s? Что дальше… Ελλάδα — ёЁ")).toBe(true);
    expect(canSet("今日は")).toBe(false);
    expect(canSet("ok 🙂")).toBe(false);
  });

  it("wraps without losing a character, even in overlong words", () => {
    const text = "Donaudampfschifffahrtsgesellschaft and more words";
    for (const size of FONT_SIZES) {
      const lines = wrap(text, size, 60);
      expect(lines.join("").replace(/ /g, "")).toBe(text.replace(/ /g, ""));
      for (const l of lines) expect(textWidth(l, size)).toBeLessThanOrEqual(60);
    }
  });
});

describe("motion", () => {
  it("starts dark, overshoots nothing and comes to rest", () => {
    for (const c of [0, 0.5, 0.99]) {
      expect(flipProgress(0, c)).toBe(0);
      expect(flipProgress(SETTLE_MS, c)).toBe(1);
      for (let t = 0; t < SETTLE_MS; t += 5) {
        expect(flipProgress(t, c)).toBeGreaterThanOrEqual(0);
        expect(flipProgress(t, c)).toBeLessThanOrEqual(1);
      }
    }
  });

  it("turns only the discs that differ, then stops", () => {
    const board = new Board(4, 1);
    const a = new Bitmap(4, 1);
    a.set(0, 0);
    a.set(1, 0);
    board.write(a, 0, "instant");
    board.step(0);
    const b = new Bitmap(4, 1);
    b.set(1, 0);
    b.set(2, 0);
    board.write(b, 0, "direct");
    let moved1 = false;
    let t = 0;
    while (board.step(t) && t < 5000) {
      if (board.angle[1] !== 1) moved1 = true;
      t += 8;
    }
    expect(t).toBeLessThan(5000);
    expect(moved1).toBe(false);
    expect([...board.angle].map((x) => Math.abs(Math.round(x)) % 2)).toEqual([0, 1, 1, 0]);
  });
});

describe("line by line", () => {
  it("writes the question, rests, then the answers, top to bottom", () => {
    const d = lineDelays(60, [5, 20], [35, 50]);
    expect(d[0]).toBe(0); // rows above belong to the first line
    expect(d[19]).toBe(d[5]);
    expect(d[20]).toBeGreaterThan(d[19]);
    expect(d[35] - d[20]).toBeGreaterThan(d[20] - d[5]);
    expect(d[59]).toBe(d[50]);
  });

  it("is written within a second, however full the board", () => {
    const starts = Array.from({ length: 14 }, (_, i) => i * 5);
    const d = lineDelays(80, starts.slice(0, 4), starts.slice(4));
    expect(Math.max(...d) + LINE_MS).toBeLessThan(1000);
  });

  it("never delays part of a question's answers before the question", () => {
    const s = compose(ask())!;
    const first = Math.min(...s.zones.map((z) => z.y));
    expect(s.rowDelay[0]).toBe(0);
    for (const z of s.zones) {
      expect(s.rowDelay[z.y]).toBe(s.rowDelay[z.y + z.h - 1]); // a box is never cut in two
      expect(s.rowDelay[z.y]).toBeGreaterThan(s.rowDelay[first - 8]);
    }
  });

  it("changes colour while the dark face shows, and ends on the painted one", () => {
    const board = new Board(1, 1);
    const pic = (accent: boolean) => {
      const p = new Bitmap(1, 1);
      if (accent) p.accented(() => p.set(0, 0));
      else p.set(0, 0);
      return p;
    };
    board.write(pic(false), 0, "instant");
    board.write(pic(true), 0, "direct");
    let was = board.ink[0];
    let changes = 0;
    for (let t = 0; board.step(t); t += 1) {
      if (board.ink[0] !== was) {
        changes++;
        expect(Math.abs(board.angle[0] - 2)).toBeLessThan(0.1);
      }
      was = board.ink[0];
    }
    expect(changes).toBe(1);
    expect([board.angle[0], board.ink[0]]).toEqual([1, ACCENT]);
  });
});

describe("question layout", () => {
  it("fits everyday questions and keeps every control on the board, apart", () => {
    const cases: [Prompt, Partial<ScreenState>][] = [
      [ask(), {}],
      [ask({ title: "What pulled you away?", input: { kind: "choice" }, choices: ["Messages", "Meetings", "Tiredness", "Curiosity", "Nothing"] }), {}],
      [ask({ title: "Did you get outside?", input: { kind: "confirm" } }), {}],
      [ask({ title: "Что стоит сделать завтра?", input: { kind: "voice_text" } }), { writing: true, draft: "Дописать письмо. ".repeat(20) }],
    ];
    for (const [p, s] of cases) {
      const screen = compose(p, s);
      expect(screen, p.title).not.toBeNull();
      const z = screen!.zones;
      for (const a of z) {
        expect(a.x >= 0 && a.y >= 0 && a.x + a.w <= COLS && a.y + a.h <= ROWS).toBe(true);
        for (const b of z) {
          if (a !== b) expect(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y).toBe(true);
        }
      }
    }
  });

  it("says where the typing is, on the drawn cursor", () => {
    const writing = (draft: string) => compose(ask({ input: { kind: "text" } }), { writing: true, draft })!;
    const [empty, typed] = [writing(""), writing("Walk")];
    expect(typed.caret!.x).toBeGreaterThan(empty.caret!.x);
    for (const { picture, caret, zones } of [empty, typed]) {
      expect(picture.get(caret!.x, caret!.y)).toBe(true);
      expect(picture.get(caret!.x, caret!.y + caret!.h - 1)).toBe(true);
      expect(caret!.y + caret!.h).toBeLessThan(zones[0].y);
    }
    expect(compose(ask())!.caret).toBeUndefined();
  });

  it("colours what is the user's: typed words and the pressed answer", () => {
    const accent = (s: ReturnType<typeof compose>) => s!.picture.data.reduce((n, v) => n + (v === ACCENT ? 1 : 0), 0);
    expect(accent(compose(ask()))).toBe(0);
    expect(accent(compose(ask(), { pressed: "v3" }))).toBeGreaterThan(50);
    const typing = (draft: string) => compose(ask({ input: { kind: "text" } }), { writing: true, draft });
    expect(accent(typing("Walk"))).toBeGreaterThan(accent(typing("")));
  });

  it("lights the selected letters", () => {
    const lit = (from: number, to: number) =>
      compose(ask({ input: { kind: "text" } }), { writing: true, draft: "Walk", selection: { from, to } })!
        .picture.data.reduce((n, v) => n + (v ? 1 : 0), 0);
    expect(lit(0, 4)).toBeGreaterThan(lit(0, 2));
    expect(lit(0, 2)).toBeGreaterThan(lit(4, 4));
  });

  it("offers every answer plus one's own words", () => {
    expect(compose(ask())!.zones.map((z) => z.value ?? z.id)).toEqual(["1", "2", "3", "4", "5", "6", "7", "write"]);
    expect(compose(ask({ input: { kind: "confirm" } }))!.zones.map((z) => z.value ?? z.id)).toEqual(["yes", "no", "write"]);
  });

  it("steps aside instead of cutting text, and never spells out a credential", () => {
    expect(compose(ask({ title: "why ".repeat(200) }))).toBeNull();
    expect(compose(ask({ title: "今日は？" }))).toBeNull();
    expect(boardKind(ask({ input: { kind: "secret" } }))).toBeNull();
    expect(boardKind(ask({ a2ui: [] }))).toBeNull();
    expect(composeTitle("why ".repeat(80), 126, 62)).toBeNull();
    expect(composeTitle("How focused were you today?", 126, 62)).not.toBeNull();
  });

  it("fills a display with whole-pixel discs", () => {
    for (const [w, h, dpr] of [[1440, 808, 2], [1024, 548, 1], [3440, 1348, 1]]) {
      const f = fitBoard(w, h, 184, dpr);
      expect(Number.isInteger(Math.round(f.pitch * f.ratio * 1e6) / 1e6)).toBe(true);
      expect(f.cols * f.pitch).toBeLessThanOrEqual(w + 1e-6);
      expect(f.rows * f.pitch).toBeLessThanOrEqual(h + 1e-6);
    }
  });
});

describe("handover", () => {
  beforeEach(() => localStorage.clear());
  it("returns typed text once, to the same question only", () => {
    const q = { id: "p_1", title: "A?" };
    stashHandover(q, "half a thought");
    expect(takeHandover(q)).toBe("half a thought");
    expect(takeHandover(q)).toBeNull();
    stashHandover(q, "x");
    expect(takeHandover({ id: "p_1", title: "B?" })).toBeNull();
  });
});
